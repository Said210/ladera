// A party: up to eight friends racing down the same slope, one Durable Object per code.
// Two kinds. In "phones" each phone runs its own skier: this relays positions and keeps the
// start, the finish and the host. In "tv" one shared screen runs the whole race and the
// phones are only controllers: this carries their steering there and the news back.
import { DurableObject } from 'cloudflare:workers'
import { isName, isUuid } from './rules.js'

export const RACE_LENGTH = 1000 // metres
const MAX_PLAYERS = 8
const MIN_PLAYERS = 2
const COUNTDOWN = 4000
const LAST_CALL = 30_000 // for the rest, once somebody has finished
const LONGEST_RACE = 4 * 60_000
const FASTEST = 45 // m/s, no honest finish is quicker
const EMPTY_FOR = 15 * 60_000 // time to come back from sharing the link
const SWEEP = 10_000 // how often to look for phones that went quiet
const SILENCE = 20_000 // they send a ping every 4 s
const EMOTES = 8
const EMOTE_GAP = 500
const MAX_MESSAGE = 256
const MAX_SIGNAL = 6000 // the two sides of a direct connection introduce themselves at length
const MAX_FROM_SCREEN = 2000
const MAX_PER_SECOND = { phones: 30, tv: 75 }
const KINDS = ['phones', 'tv']
const NEWS = 16 // kinds of news a screen can send to a phone

// No vowels, so a code never spells a word.
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'
const CODE = new RegExp(`^[${CODE_LETTERS}]{4}$`)

export const isPartyKind = (value) => KINDS.includes(value)
export const isPartyCode = (value) => CODE.test(value)
export const newPartyCode = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => CODE_LETTERS[n % CODE_LETTERS.length]).join('')

// What a skier reports ten times a second, in order, with the range allowed for each.
const POSE = [
  [0, RACE_LENGTH + 500], // s, metres down the slope
  [-100, 100], // x
  [-100, 100], // height above the snow
  [-7, 7], // heading
  [0, 100], // speed
  [0, 20], // state: which trick, crash or plain skiing
  [0, 1], // how far through that state
]
const isPose = (pose) =>
  Array.isArray(pose) &&
  pose.length === POSE.length &&
  pose.every((value, i) => Number.isFinite(value) && value >= POSE[i][0] && value <= POSE[i][1])

/** What a controller reports: how far it steers, and how many taps it has made so far. */
const isSteering = (value) =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isFinite(value[0]) &&
  Math.abs(value[0]) <= 1 &&
  Number.isInteger(value[1]) &&
  value[1] >= 0 &&
  value[1] <= 1e6

export class Party extends DurableObject {
  #room = null
  #traffic = new WeakMap() // socket -> { second, count, emoteAt }

  constructor(ctx, env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    ctx.blockConcurrencyWhile(async () => {
      this.#room = (await ctx.storage.get('room')) ?? null
      // Distances travel with each socket, because a quiet party is put to sleep and loses its memory.
      for (const { key, distance = 0 } of this.#people()) {
        const racer = this.#room?.racers.find((one) => one.key === key)
        if (racer) racer.distance = Math.max(racer.distance, distance)
      }
    })
  }

  /** Returns false when the code is already taken. */
  async open(code, kind) {
    if (this.#room) return false
    this.#room = { code, kind, screenKey: null, owner: null, phase: 'lobby', round: 0, racers: [], missed: null }
    await this.#wakeAt(Date.now() + EMPTY_FOR)
    return true
  }

  async fetch() {
    if (!this.#room) return Response.json({ error: 'unknown_party' }, { status: 404 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ seen: Date.now() })
    return new Response(null, { status: 101, webSocket: client })
  }

  // --- People ----------------------------------------------------------------

  /** Everybody who has said hello, in order of arrival. */
  #people(except) {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket !== except && socket.readyState === WebSocket.OPEN)
      .map((socket) => ({ socket, ...socket.deserializeAttachment() }))
      .filter((person) => person.key && !person.isScreen)
      .sort((a, b) => a.since - b.since)
  }

  /** The shared screen of a "tv" party, as a list of one or none. */
  #screens(except) {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket !== except && socket.readyState === WebSocket.OPEN)
      .filter((socket) => socket.deserializeAttachment()?.isScreen)
      .map((socket) => ({ socket, id: null }))
  }

  /** The person who opened the party, or whoever arrived first while they are away. */
  #host(people) {
    return people.find((person) => person.key === this.#room.owner) ?? people[0]
  }

  #send(people, message) {
    const text = JSON.stringify(message)
    for (const { socket } of people) {
      try {
        socket.send(text)
      } catch {
        // It is closing: its own close event will follow.
      }
    }
  }

  #tellRoom(people = this.#people(), screens = this.#screens()) {
    const { code, kind, phase, round } = this.#room
    const players = people.map(({ id, name }) => ({ id, name }))
    const host = this.#host(people)?.id ?? null
    for (const person of [...people, ...screens]) {
      this.#send([person], { t: 'room', code, kind, phase, round, you: person.id, host, players, screen: screens.length > 0 })
    }
  }

  /** The shared screen comes in. Only the first one, or the same one coming back. */
  async #helloScreen(socket, { key }) {
    if (this.#room.kind !== 'tv' || !isUuid(key) || (this.#room.screenKey ?? key) !== key) {
      this.#send([{ socket }], { t: 'error', error: 'no_screen' })
      return socket.close(4004, 'no_screen')
    }
    const previous = this.#screens(socket)
    socket.serializeAttachment({ key, isScreen: true, seen: Date.now() })
    for (const old of previous) {
      old.socket.serializeAttachment(null)
      old.socket.close(4002, 'replaced')
    }
    this.#room.screenKey = key
    await this.#wakeAt(this.#room.deadline)
    this.#tellRoom()
  }

  async #hello(socket, { name, key, screen }) {
    if (screen === true) return this.#helloScreen(socket, { key })
    if (!isName(name) || !isUuid(key)) return this.#send([{ socket }], { t: 'error', error: 'invalid_name' })
    const everybody = this.#people(socket)
    const previous = everybody.find((person) => person.key === key)
    const people = everybody.filter((person) => person !== previous)
    if (people.length >= MAX_PLAYERS) {
      this.#send([{ socket }], { t: 'error', error: 'full' })
      return socket.close(4001, 'full')
    }
    const racing = this.#room.racers.find((racer) => racer.key === key)
    const taken = new Set([...people, ...this.#room.racers.filter((racer) => racer !== racing)].map(({ id }) => id))
    let id = racing?.id ?? previous?.id ?? 0
    while (taken.has(id)) id++
    const now = Date.now()
    socket.serializeAttachment({ key, id, name, since: previous?.since ?? now, seen: now, distance: racing?.distance })
    if (previous) {
      previous.socket.serializeAttachment(null)
      previous.socket.close(4002, 'replaced')
    }
    this.#room.owner ??= key
    const { missed } = this.#room
    if (this.#room.phase === 'lobby' && missed?.keys.includes(key)) {
      missed.keys = missed.keys.filter((one) => one !== key)
      this.#send([{ socket }], missed.message)
    }
    await this.#wakeAt(this.#room.deadline)
    this.#tellRoom()
  }

  // --- Race ------------------------------------------------------------------

  async #start(person) {
    const people = this.#people()
    const isTv = this.#room.kind === 'tv'
    const screens = this.#screens()
    if (this.#room.phase !== 'lobby' || !(person.isScreen || this.#host(people)?.id === person.id)) return
    if (isTv && screens.length === 0) return this.#send([person], { t: 'error', error: 'no_screen' })
    if (people.length < (isTv ? 1 : MIN_PLAYERS)) return this.#send([person], { t: 'error', error: 'alone' })
    const seed = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
    const startsAt = Date.now() + COUNTDOWN
    Object.assign(this.#room, {
      phase: 'race',
      round: this.#room.round + 1,
      startsAt,
      missed: null,
      racers: people.map(({ key, id, name }) => ({ key, id, name, distance: 0, time: null })),
    })
    await this.#wakeAt(startsAt + LONGEST_RACE)
    this.#tellRoom(people)
    this.#send([...people, ...screens], {
      t: 'race',
      round: this.#room.round,
      seed,
      length: RACE_LENGTH,
      startsIn: COUNTDOWN,
      racers: this.#room.racers.map(({ id, name }) => ({ id, name })),
    })
  }

  #racer(person) {
    return this.#room.phase === 'race' && this.#room.kind === 'phones' ? this.#room.racers.find((racer) => racer.key === person.key) : undefined
  }

  #move(person, pose) {
    const racer = this.#racer(person)
    if (!racer || !isPose(pose)) return
    racer.distance = Math.max(racer.distance, pose[0]) // only ranks those who did not finish
    const { key, id, name, since } = person
    person.socket.serializeAttachment({ key, id, name, since, seen: Date.now(), distance: racer.distance })
    this.#send(this.#people(person.socket), { t: 'pos', id, p: pose })
  }

  async #finish(person) {
    const racer = this.#racer(person)
    const time = Date.now() - this.#room.startsAt
    if (!racer || racer.time !== null || time < (RACE_LENGTH / FASTEST) * 1000) return
    racer.time = time
    racer.distance = RACE_LENGTH
    const place = this.#room.racers.filter((other) => other.time !== null).length
    this.#send(this.#people(), { t: 'finish', id: racer.id, place, time })
    await this.#wakeAt(place === 1 ? Date.now() + LAST_CALL : this.#room.deadline)
    await this.#endIfDone()
  }

  async #endIfDone(people = this.#people()) {
    if (this.#room.phase !== 'race' || this.#room.kind === 'tv') return
    const present = new Set(people.map(({ key }) => key))
    if (!this.#room.racers.some((racer) => racer.time === null && present.has(racer.key))) await this.#end(people)
  }

  async #end(people) {
    const results = this.#rank()
    const message = { t: 'over', round: this.#room.round, results }
    // Whoever lost the line just now gets the results on coming back.
    const present = new Set(people.map(({ key }) => key))
    const keys = this.#room.racers.map(({ key }) => key).filter((key) => !present.has(key))
    Object.assign(this.#room, { phase: 'lobby', racers: [], missed: { keys, message } })
    await this.#wakeAt(Date.now() + EMPTY_FOR)
    this.#send([...people, ...this.#screens()], message)
    this.#tellRoom(people)
  }

  #rank() {
    return [...this.#room.racers]
      .sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || b.distance - a.distance)
      .map(({ id, name, time, distance }, i) => ({ place: i + 1, id, name, time, distance: Math.floor(distance) }))
  }

  // --- A shared screen ---------------------------------------------------------

  /** The screen ran the race, so it says how it ended: [[id, milliseconds or null, metres], ...] */
  async #endFromScreen(rows) {
    if (this.#room.phase !== 'race' || !Array.isArray(rows)) return
    for (const row of rows.slice(0, MAX_PLAYERS)) {
      if (!Array.isArray(row)) return
      const [id, time, distance] = row
      const racer = this.#room.racers.find((one) => one.id === id)
      if (!racer) continue
      racer.time = Number.isInteger(time) && time > 0 && time <= LONGEST_RACE ? time : null
      racer.distance = Number.isFinite(distance) ? Math.min(Math.max(distance, 0), RACE_LENGTH) : 0
    }
    await this.#end(this.#people())
  }

  /** Something a phone should feel or show: it fell, it finished, its place. */
  #tell({ id, n, v = 0 }) {
    if (!Number.isInteger(n) || n < 0 || n >= NEWS || !Number.isFinite(v)) return
    this.#send(this.#people().filter((person) => id === null || person.id === id), { t: 'tell', n, v })
  }

  /** Lets the screen and a phone find each other directly, which is quicker than passing through here. */
  #signal(person, { to, data }) {
    if (typeof data !== 'string') return
    if (person.isScreen) this.#send(this.#people().filter((one) => one.id === to), { t: 'signal', data })
    else this.#send(this.#screens(), { t: 'signal', id: person.id, data })
  }

  /** Returns true when the message was one of a "tv" party. */
  async #hearTv(person, message) {
    if (this.#room.kind !== 'tv') return false
    if (message.t === 'signal') this.#signal(person, message)
    else if (person.isScreen && message.t === 'tell') this.#tell(message)
    else if (person.isScreen && message.t === 'over') await this.#endFromScreen(message.rows)
    else if (!person.isScreen && message.t === 'in' && isSteering(message.v)) {
      this.#send(this.#screens(), { t: 'in', id: person.id, v: message.v })
    } else return false
    return true
  }

  // --- Events ----------------------------------------------------------------

  /** Counts messages, and closes the socket of anybody who floods the party. */
  #isFlooding(socket) {
    const second = Math.floor(Date.now() / 1000)
    const seen = this.#traffic.get(socket)
    const now = seen?.second === second ? seen : { second, count: 0, emoteAt: seen?.emoteAt ?? 0 }
    now.count++
    this.#traffic.set(socket, now)
    return now.count > this.#limit(socket)
  }

  /** A screen speaks for everybody, so it may say more. */
  #limit(socket) {
    const limit = MAX_PER_SECOND[this.#room?.kind] ?? MAX_PER_SECOND.phones
    return socket.deserializeAttachment()?.isScreen ? limit * 2 : limit
  }

  /** Only introductions, and the results of a screen, are long. */
  #isTooBig(socket, text) {
    if (typeof text !== 'string') return true
    if (text.length <= MAX_MESSAGE) return false
    if (this.#room?.kind !== 'tv') return true
    if (text.startsWith('{"t":"signal"')) return text.length > MAX_SIGNAL
    return !socket.deserializeAttachment()?.isScreen || text.length > MAX_FROM_SCREEN
  }

  async webSocketMessage(socket, text) {
    if (this.#isFlooding(socket)) return socket.close(1008, 'too_many')
    if (this.#isTooBig(socket, text)) return socket.close(1009, 'too_big')
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    if (!this.#room || !message || typeof message !== 'object') return
    if (message.t === 'hello') return this.#hello(socket, message)

    const person = { socket, ...socket.deserializeAttachment() }
    if (!person.key) return
    if (await this.#hearTv(person, message)) return
    if (message.t === 'pos') return this.#move(person, message.p)
    if (message.t === 'finish') return this.#finish(person)
    if (message.t === 'start') return this.#start(person)
    if (message.t === 'emote' && !person.isScreen) return this.#emote(person, message.e)
  }

  #emote(person, emote) {
    if (!Number.isInteger(emote) || emote < 0 || emote >= EMOTES) return
    const traffic = this.#traffic.get(person.socket)
    if (Date.now() - traffic.emoteAt < EMOTE_GAP) return
    traffic.emoteAt = Date.now()
    this.#send([...this.#people(person.socket), ...this.#screens()], { t: 'emote', id: person.id, e: emote })
  }

  async #left(socket) {
    const wasIn = socket.deserializeAttachment()?.key
    const screens = this.#screens(socket)
    if (!wasIn || !this.#room) return
    const people = this.#people(socket)
    if (this.#room.phase === 'race') await this.#save() // their distance leaves with the socket
    if (people.length + screens.length === 0) {
      if (this.#room.phase === 'lobby') await this.#wakeAt(Date.now() + EMPTY_FOR)
      return
    }
    this.#tellRoom(people, screens)
    await this.#endIfDone(people)
  }

  async webSocketClose(socket) {
    await this.#left(socket)
  }

  async webSocketError(socket) {
    await this.#left(socket)
  }

  async alarm() {
    if (!this.#room) return
    await this.#dropSilent()
    const people = this.#people()
    if (Date.now() < this.#room.deadline) return this.#wakeAt(this.#room.deadline)
    if (this.#room.phase === 'race') return this.#end(people)
    if (people.length + this.#screens().length > 0) return this.#wakeAt(Date.now() + EMPTY_FOR)
    this.#room = null
    await this.ctx.storage.deleteAll()
  }

  /** A phone without signal never says goodbye, and would keep its place, or the host's. */
  async #dropSilent() {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0
      if (Date.now() - Math.max(pinged, socket.deserializeAttachment()?.seen ?? 0) < SILENCE) continue
      await this.#left(socket)
      socket.serializeAttachment(null) // so its own close event does not count it twice
      socket.close(4003, 'silent')
    }
  }

  /** Saves, and sets the one alarm: the deadline, or the next look for silent phones. */
  async #wakeAt(deadline) {
    this.#room.deadline = deadline
    await this.#save()
    const hasSockets = this.ctx.getWebSockets().length > 0
    await this.ctx.storage.setAlarm(hasSockets ? Math.min(deadline, Date.now() + SWEEP) : deadline)
  }

  #save() {
    return this.ctx.storage.put('room', this.#room)
  }
}
