// Serves the game, its shared top scores and the parties.
// Scores live in one Durable Object as plain values: there is no SQL to inject into.
import { DurableObject } from 'cloudflare:workers'
import { Party, isPartyCode, isPartyKind, newPartyCode } from './party.js'
import { checkEntry, isPlausible, isUuid, readJson } from './rules.js'

const KEPT = 100 // a few spares, in case a row has to be removed
const SHOWN = 5
const RUN_LIFETIME = 60 * 60 * 1000
const LIMITS = { runs: 40, scores: 12, parties: 10, joins: 120 } // per address, per minute

// The player id is what lets a device replace its own row, so it never leaves the server.
const shown = (table) => table.slice(0, SHOWN).map(({ name, score, distance }) => ({ name, score, distance }))

export { Party }

const reply = (status, body) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })
const refuse = (status, error) => reply(status, { error })

export class Scores extends DurableObject {
  #hits = new Map() // in memory only, so addresses are never stored

  #isFlooding(kind, address) {
    const minute = Math.floor(Date.now() / 60_000)
    if (this.#hits.get('minute') !== minute) {
      this.#hits.clear()
      this.#hits.set('minute', minute)
    }
    const key = `${kind} ${address}`
    const count = (this.#hits.get(key) ?? 0) + 1
    this.#hits.set(key, count)
    return count > LIMITS[kind]
  }

  async #table() {
    const table = (await this.ctx.storage.get('table')) ?? []
    // The first version allowed repeats: keep only the best row under each name.
    return table.filter((entry, i) => !table.slice(0, i).some((above) => above.name === entry.name))
  }

  isOverLimit(kind, address) {
    return this.#isFlooding(kind, address)
  }

  async top() {
    return { status: 200, body: { scores: shown(await this.#table()) } }
  }

  /** The server notes when a run starts, so a score can be checked against the clock. */
  async startRun(address) {
    if (this.#isFlooding('runs', address)) return { status: 429, body: { error: 'too_many' } }
    const run = crypto.randomUUID()
    await this.ctx.storage.put(`run:${run}`, Date.now())
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + RUN_LIFETIME)
    return { status: 201, body: { run } }
  }

  async submit(address, { run, player, name, score, distance }) {
    if (this.#isFlooding('scores', address)) return { status: 429, body: { error: 'too_many' } }
    const startedAt = await this.ctx.storage.get(`run:${run}`)
    if (!startedAt) return { status: 409, body: { error: 'unknown_run' } }
    await this.ctx.storage.delete(`run:${run}`) // each run counts once
    const seconds = (Date.now() - startedAt) / 1000
    if (!isPlausible({ score, distance, seconds })) return { status: 422, body: { error: 'implausible' } }

    // One row per player and per name, and only when it beats both and reaches the visible table.
    const table = await this.#table()
    const isTheirs = (entry) => entry.player === player || entry.name === name
    const others = table.filter((entry) => !isTheirs(entry))
    const above = others.findIndex((entry) => entry.score < score)
    const index = above === -1 ? others.length : above
    if (table.some((entry) => isTheirs(entry) && entry.score >= score) || index >= SHOWN) {
      return { status: 200, body: { rank: null, scores: shown(table) } }
    }
    others.splice(index, 0, { player, name, score, distance })
    await this.ctx.storage.put('table', others.slice(0, KEPT))
    return { status: 201, body: { rank: index + 1, scores: shown(others) } }
  }

  async alarm() {
    const expired = Date.now() - RUN_LIFETIME
    const runs = await this.ctx.storage.list({ prefix: 'run:', limit: 1000 })
    const old = [...runs].filter(([, startedAt]) => startedAt <= expired).map(([key]) => key)
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128))
    if (runs.size > 0) await this.ctx.storage.setAlarm(Date.now() + RUN_LIFETIME / 4)
  }
}

const openParty = async (env, kind) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newPartyCode()
    if (await env.PARTIES.get(env.PARTIES.idFromName(code)).open(code, kind)) return reply(201, { code, kind })
  }
  return refuse(503, 'try_again')
}

const joinParty = (request, env, code) => {
  if (!isPartyCode(code)) return refuse(404, 'unknown_party')
  if (request.headers.get('Upgrade') !== 'websocket') return refuse(426, 'websocket')
  return env.PARTIES.get(env.PARTIES.idFromName(code)).fetch(request)
}

const handleApi = async (request, env, url) => {
  const scores = env.SCORES.get(env.SCORES.idFromName('ladera'))
  const send = ({ status, body }) => reply(status, body)
  const route = `${request.method} ${url.pathname}`
  if (route === 'GET /api/scores') return send(await scores.top())
  const isJoining = request.method === 'GET' && url.pathname.startsWith('/api/parties/')
  if (request.method !== 'POST' && !isJoining) return refuse(405, 'method')
  if (request.headers.get('Origin') !== url.origin) return refuse(403, 'origin')

  const address = request.headers.get('CF-Connecting-IP') ?? 'local'
  if (isJoining) {
    if (await scores.isOverLimit('joins', address)) return refuse(429, 'too_many')
    return joinParty(request, env, url.pathname.slice('/api/parties/'.length))
  }
  if (route === 'POST /api/parties') {
    if (await scores.isOverLimit('parties', address)) return refuse(429, 'too_many')
    const kind = url.searchParams.get('kind') ?? 'phones'
    if (!isPartyKind(kind)) return refuse(400, 'invalid_kind')
    return openParty(env, kind)
  }
  if (route === 'POST /api/runs') return send(await scores.startRun(address))
  if (route !== 'POST /api/scores') return refuse(404, 'not_found')

  const body = await readJson(request)
  if (!body) return refuse(400, 'invalid_json')
  const { entry, error } = checkEntry(body)
  if (error) return refuse(400, error)
  if (!isUuid(body.run)) return refuse(400, 'invalid_run')
  if (!isUuid(body.player)) return refuse(400, 'invalid_player')
  return send(await scores.submit(address, { ...entry, run: body.run, player: body.player }))
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    try {
      return await handleApi(request, env, url)
    } catch (error) {
      console.error(error)
      return refuse(500, 'server')
    }
  },
}
