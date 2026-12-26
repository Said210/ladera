// Attacks a local copy of the scores server. Run it against an empty table:
//   npx wrangler dev --port 8796 --persist-to "$(mktemp -d)"
//   node worker/test.mjs http://127.0.0.1:8796 [input|ranking]
// Each part needs its own server, because of the limit per minute.
const [base = 'http://127.0.0.1:8796', part = 'input'] = process.argv.slice(2)
let failed = 0
const check = (name, passed, detail = '') => {
  console.log(passed ? 'pass' : 'FAIL', name, passed ? '' : detail)
  if (!passed) failed++
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const post = async (path, body, headers = {}) => {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}
const startRun = async () => (await post('/api/runs')).body.run
const table = async () => (await (await fetch(`${base}/api/scores`)).json()).scores
const summary = async () => (await table()).map((row) => row.name + row.score).join()
const players = Array.from({ length: 8 }, () => crypto.randomUUID())
const play = async (player, name, score) => {
  const run = await startRun()
  await wait(100)
  return post('/api/scores', { run, player: players[player], name, score, distance: 50 })
}

const input = async () => {
  check('empty table', (await table()).length === 0)
  const valid = { run: crypto.randomUUID(), player: players[0], name: 'ABCD', score: 10, distance: 10 }
  const bad = [
    ['sql in name', { name: "'; DROP TABLE scores;--" }, 'invalid_name'],
    ['four characters of sql', { name: "' OR" }, 'invalid_name'],
    ['html', { name: '<b>A' }, 'invalid_name'],
    ['lowercase', { name: 'abcd' }, 'invalid_name'],
    ['three letters', { name: 'ABC' }, 'invalid_name'],
    ['newline', { name: 'ABCD\n' }, 'invalid_name'],
    ['emoji', { name: '😀😀' }, 'invalid_name'],
    ['name as array', { name: ['ABCD'] }, 'invalid_name'],
    ['rude word', { name: 'PUTO' }, 'invalid_name'],
    ['score as text', { score: '10' }, 'invalid_score'],
    ['fraction', { score: 1.5 }, 'invalid_score'],
    ['negative', { score: -1 }, 'invalid_score'],
    ['zero', { score: 0 }, 'invalid_score'],
    ['huge', { score: 1e300 }, 'invalid_score'],
    ['no distance', { distance: null }, 'invalid_distance'],
    ['sql in run', { run: "' OR 1=1--" }, 'invalid_run'],
    ['prototype as run', { run: '__proto__' }, 'invalid_run'],
    ['no player', { player: undefined }, 'invalid_player'],
    ['sql in player', { player: "' OR 1=1--" }, 'invalid_player'],
    ['player as object', { player: {} }, 'invalid_player'],
    ['big body', { extra: 'a'.repeat(5000) }, 'invalid_json'],
  ]
  for (const [name, change, error] of bad) {
    const { status, body } = await post('/api/scores', { ...valid, ...change })
    check(`rejects ${name}`, status === 400 && body.error === error, JSON.stringify(body))
  }
  for (const text of ['[]', '{', 'null', '""']) {
    check(`rejects body ${text}`, (await post('/api/scores', text)).body?.error === 'invalid_json')
  }
  check('unknown run', (await post('/api/scores', valid)).status === 409)
  check('other site', (await post('/api/scores', valid, { Origin: 'https://evil.example' })).status === 403)
  check('wrong type', (await post('/api/scores', valid, { 'Content-Type': 'text/plain' })).status === 400)
  check('unknown path', (await post('/api/other', {})).status === 404)
  const deletion = await fetch(`${base}/api/scores`, { method: 'DELETE', headers: { Origin: base } })
  check('DELETE refused', deletion.status === 405)

  const run = await startRun()
  check('impossible score', (await post('/api/scores', { ...valid, run, score: 900000 })).status === 422)
  check('rejected run is spent', (await post('/api/scores', { ...valid, run })).status === 409)
  const used = await startRun()
  check('saves', (await post('/api/scores', { ...valid, run: used, admin: true })).status === 201)
  check('a run counts once', (await post('/api/scores', { ...valid, run: used, score: 20 })).status === 409)
  let last
  for (let i = 0; i < 45; i++) last = await post('/api/runs')
  check('flood limited', last.status === 429)
  check('table intact', (await summary()) === 'ABCD10', await summary())
}

const ranking = async () => {
  await play(0, 'DIEG', 80)
  check('higher goes first', (await play(1, 'NIÑO', 200)).body.rank === 1 && (await summary()) === 'NIÑO200,DIEG80')
  const lower = await play(0, 'DIEG', 70)
  check('worse than own best', lower.status === 200 && lower.body.rank === null && (await summary()) === 'NIÑO200,DIEG80')
  check('equal to own best', (await play(0, 'DIEG', 80)).status === 200 && (await summary()) === 'NIÑO200,DIEG80')
  check('new best is saved', (await play(0, 'SAID', 310)).status === 201)
  check('it replaces their row, even with a new name', (await summary()) === 'SAID310,NIÑO200', await summary())
  const taken = await play(2, 'SAID', 150)
  check('a name keeps only its best', taken.body.rank === null && (await summary()) === 'SAID310,NIÑO200', await summary())
  await play(2, 'NIÑO', 210)
  check('a name can be beaten from another device', (await summary()) === 'SAID310,NIÑO210', await summary())
  await play(1, 'BBBB', 150)
  await play(3, 'CCCC', 140)
  await play(4, 'DDDD', 130)
  const sixth = await play(5, 'EEEE', 120)
  check('sixth is not saved', sixth.status === 200 && sixth.body.rank === null && sixth.body.scores.length === 5)
  const fifth = await play(5, 'EEEE', 135)
  check('fifth is saved', fifth.status === 201 && fifth.body.rank === 5, JSON.stringify(fifth))
  check('final table', (await summary()) === 'SAID310,NIÑO210,BBBB150,CCCC140,EEEE135', await summary())
  check('player ids stay private', !players.some((id) => JSON.stringify(fifth.body).includes(id)))
}

await { input, ranking }[part]()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
