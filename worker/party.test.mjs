// Plays several parties at once against a local copy of the server (about 45 s).
//   npx wrangler dev --port 8796 --persist-to "$(mktemp -d)"
//   node worker/party.test.mjs http://127.0.0.1:8796
const base = process.argv[2] ?? 'http://127.0.0.1:8796'
let failed = 0
const check = (name, passed, detail) => {
  console.log(passed ? 'pass' : 'FAIL', name, passed ? '' : JSON.stringify(detail) ?? '')
  if (!passed) failed++
}
// Short waits are only for messages to arrive: generous, so a busy computer does not fail them.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms < 1000 ? ms * 3 : ms))
const open = async (origin = base, kind = '') => {
  const response = await fetch(`${base}/api/parties${kind && `?kind=${kind}`}`, { method: 'POST', headers: { Origin: origin } })
  return { status: response.status, ...(await response.json()) }
}

class Phone {
  constructor(code, name, { key = crypto.randomUUID(), origin = base, screen } = {}) {
    Object.assign(this, { name, key, screen, got: [], closed: null })
    this.socket = new WebSocket(`${base.replace('http', 'ws')}/api/parties/${code}`, { headers: { Origin: origin } })
    this.socket.onmessage = ({ data }) => this.got.push(data === 'pong' ? { t: 'pong' } : JSON.parse(data))
    this.ready = new Promise((resolve) => {
      this.socket.onopen = () => resolve(true)
      this.beat = setInterval(() => this.socket.readyState === 1 && !this.isQuiet && this.say('ping'), 4000)
      this.socket.onerror = () => resolve(false)
      this.socket.onclose = ({ code: why }) => { this.closed = why; resolve(false) }
    })
  }
  async join() {
    const isOpen = await this.ready
    if (isOpen) this.say({ t: 'hello', name: this.name, key: this.key, screen: this.screen })
    await wait(150)
    return isOpen
  }
  say(message) { this.socket.send(typeof message === 'string' ? message : JSON.stringify(message)) }
  all(t) { return this.got.filter((message) => message.t === t) }
  last(t) { return this.all(t).at(-1) }
}
const crowd = async (...names) => {
  const { code } = await open()
  const phones = []
  for (const name of names) {
    phones.push(new Phone(code, name))
    await phones.at(-1).join()
  }
  return { code, phones }
}
const pose = (s, change = {}) => ({ t: 'pos', p: Object.assign([s, 1.5, 0, 0.2, 14, 0, 0], change) })

const lobby = async () => {
  const { code, phones: [ana, beto] } = await crowd('ANAA', 'BETO')
  check('code shape', /^[B-DF-HJ-NP-TV-XZ]{4}$/.test(code), code)
  check('both see the room', ana.last('room').players.map((p) => p.name).join() === 'ANAA,BETO', ana.last('room'))
  check('first one hosts', beto.last('room').host === ana.last('room').you && beto.last('room').you === 1)
  check('keys stay private', !JSON.stringify(beto.got).includes(ana.key))
  ana.say('ping'); await wait(100)
  check('heartbeat', ana.all('pong').length === 1)

  ana.say({ t: 'emote', e: 3 }); ana.say({ t: 'emote', e: 4 }); await wait(150)
  check('emote arrives once per gap', beto.all('emote').length === 1 && beto.last('emote').e === 3, beto.all('emote'))
  check('own emote is not echoed', ana.all('emote').length === 0)
  await wait(500)
  for (const e of [-1, 8, 1.5, '<img>', null]) ana.say({ t: 'emote', e })
  ana.say('{'); ana.say('null'); ana.say('[]'); ana.say({ t: '__proto__' }); await wait(150)
  check('bad emotes and junk ignored', beto.all('emote').length === 1 && ana.closed === null)

  beto.say({ t: 'start' }); await wait(150)
  check('only the host starts', !ana.last('race'))
  const mallory = new Phone(code, '<b>A'); await mallory.join()
  check('bad name refused', mallory.last('error')?.error === 'invalid_name' && ana.last('room').players.length === 2)

  ana.socket.close(); await wait(200)
  check('host passes on', beto.last('room').host === beto.last('room').you && beto.last('room').players.length === 1)
  beto.say({ t: 'start' }); await wait(150)
  check('nobody races alone', beto.last('error')?.error === 'alone' && !beto.last('race'))
  const back = new Phone(code, 'ANAA', { key: ana.key }); await back.join()
  check('owner returns as host', beto.last('room').host === back.last('room').you, beto.last('room'))

  beto.say('x'.repeat(400)); await wait(200)
  check('big message closes', beto.closed === 1009, beto.closed)
  for (let i = 0; i < 60; i++) back.say({ t: 'emote', e: 1 })
  await wait(300)
  check('flood closes', back.closed === 1008, back.closed)
}

const doors = async () => {
  check('unknown party', !(await new Phone('ZZZZ', 'ANAA').join()))
  check('bad code', !(await new Phone("'OR1", 'ANAA').join()))
  check('other site cannot open', (await open('https://evil.example')).status === 403)
  const { code, phones } = await crowd('AAAA', 'BBBB', 'CCCC', 'DDDD', 'EEEE', 'FFFF', 'GGGG', 'HHHH')
  check('other site cannot join', !(await new Phone(code, 'EVIL', { origin: 'https://evil.example' }).join()))
  check('eight fit, all different', new Set(phones[0].last('room').players.map((p) => p.id)).size === 8)
  const ninth = new Phone(code, 'IIII'); await ninth.join(); await wait(100)
  check('ninth is turned away', ninth.last('error')?.error === 'full' && ninth.closed === 4001, ninth.closed)
  phones[3].socket.close(); await wait(150)
  const late = new Phone(code, 'JJJJ'); await late.join()
  check('free place is reused', late.last('room').you === 3, late.last('room'))
  for (const phone of phones) phone.socket.close()
}

const race = async () => {
  const { code, phones: [ana, beto, caro, dani] } = await crowd('ANAA', 'BETO', 'CARO', 'DANI')
  ana.say({ t: 'start' }); await wait(200)
  const begins = Date.now()
  const start = ana.last('race')
  check('same slope for all', start.racers.length === 4 && start.seed === caro.last('race').seed && start.length === 1000, start)
  ana.say({ t: 'start' }); await wait(100)
  check('cannot restart midway', ana.all('race').length === 1)
  const late = new Phone(code, 'EVAA'); await late.join()
  check('latecomer waits', late.last('room').phase === 'race' && !late.last('race'))

  ana.say(pose(120)); beto.say(pose(300)); caro.say(pose(200)); await wait(150)
  check('positions reach the others', beto.last('pos').id !== undefined && beto.all('pos').length === 2 && ana.all('pos').length === 2)
  const before = ana.all('pos').length
  for (const p of [pose(-5), pose(9e9), pose(1, { 1: 'x' }), { t: 'pos', p: [1] }, { t: 'pos', p: 'hola' }, pose(1, { 3: null })]) beto.say(p)
  late.say(pose(50)); await wait(150)
  check('bad positions dropped', ana.all('pos').length === before, ana.all('pos'))
  beto.say({ t: 'finish' }); await wait(150)
  check('impossible finish ignored', !ana.last('finish'))

  dani.socket.close(); await wait(150)
  beto.socket.close(); await wait(150)
  const again = new Phone(code, 'BETO', { key: beto.key }); await again.join()
  check('keeps the place after a cut', again.last('room').you === 1, again.last('room'))

  await wait(27_000 - (Date.now() - begins))
  again.say({ t: 'finish' }); await wait(200)
  check('first place', caro.last('finish')?.id === 1 && caro.last('finish').place === 1, caro.last('finish'))
  again.say({ t: 'finish' }); ana.say({ t: 'finish' }); await wait(200)
  check('second place, no repeats', ana.all('finish').length === 2 && !ana.last('over'))
  caro.socket.close(); await wait(250)
  const { results } = ana.last('over') ?? {}
  const lost = new Phone(code, 'CARO', { key: caro.key }); await lost.join()
  check('missed results wait', lost.last('over')?.results.length === 4 && lost.got[0].t === 'over', lost.got)
  lost.socket.close(); await wait(150)
  const twice = new Phone(code, 'CARO', { key: caro.key }); await twice.join()
  check('but only once', !twice.last('over'))
  check('ends when the last one leaves', results?.map((r) => r.name).join() === 'BETO,ANAA,CARO,DANI', results)
  check('distance ranks the rest', results?.[2].distance === 200 && results[2].time === null, results)
  check('back to the lobby', ana.last('room').phase === 'lobby')
  ana.say({ t: 'start' }); await wait(200)
  check('rematch, new slope, latecomer in', late.last('race')?.round === 2 && late.last('race').seed !== start.seed)
}

const silence = async () => {
  const { phones: [ana, beto, caro] } = await crowd('ANAA', 'BETO', 'CARO')
  ana.isQuiet = true
  await wait(34_000)
  check('a silent host is dropped', ana.closed === 4003 && beto.last('room').players.length === 2, ana.closed)
  check('and the next one can start', beto.last('room').host === beto.last('room').you)
  check('those who ping stay', beto.closed === null && caro.closed === null)
}

const tv = async () => {
  check('unknown kind refused', (await open(base, 'radio')).status === 400)
  const { code } = await open(base, 'tv')
  const screen = new Phone(code, undefined, { screen: true }); await screen.join()
  check('screen comes in without a name', screen.last('room')?.you === null && screen.last('room').players.length === 0, screen.got)
  screen.say({ t: 'start' }); await wait(100)
  check('no race without players', screen.last('error')?.error === 'alone')
  const ana = new Phone(code, 'ANAA'), beto = new Phone(code, 'BETO')
  await ana.join(); await beto.join()
  check('phones know there is a screen', ana.last('room').screen === true && ana.last('room').kind === 'tv')
  check('screen is not a player', screen.last('room').players.map((p) => p.name).join() === 'ANAA,BETO')
  const other = new Phone(code, undefined, { screen: true }); await other.join()
  check('only one screen', other.closed === 4004, other.closed)

  ana.say({ t: 'in', v: [-0.5, 3] }); await wait(100)
  check('steering reaches the screen only', screen.last('in')?.v.join() === '-0.5,3' && screen.last('in').id === 0 && !beto.last('in'))
  for (const v of [[2, 1], ['x', 1], [0], [0, -1], [0, 1.5], null]) ana.say({ t: 'in', v })
  ana.say({ t: 'tell', id: 1, n: 1 }); ana.say({ t: 'over', rows: [] }); ana.say(pose(100)); await wait(100)
  check('bad steering and forged news dropped', screen.all('in').length === 1 && !beto.last('tell') && !beto.last('pos'))
  screen.say({ t: 'tell', id: 1, n: 2, v: 1 }); await wait(100)
  check('news reaches one phone', beto.last('tell')?.n === 2 && !ana.last('tell'))
  screen.say({ t: 'tell', id: null, n: 3 }); await wait(100)
  check('or all of them', beto.last('tell').n === 3 && ana.last('tell')?.n === 3)
  ana.say({ t: 'signal', data: 'a'.repeat(3000) }); screen.say({ t: 'signal', to: 1, data: 'hola' }); await wait(150)
  check('introductions go through', screen.last('signal')?.data.length === 3000 && beto.last('signal')?.data === 'hola' && !ana.last('signal'))
  ana.say({ t: 'emote', e: 2 }); await wait(100)
  check('taunts reach screen and phones', screen.last('emote')?.id === 0 && beto.last('emote')?.e === 2)

  ana.say({ t: 'start' }); await wait(150)
  check('first player can start', screen.last('race')?.seed === beto.last('race')?.seed && screen.last('race').racers.length === 2, screen.last('race'))
  ana.socket.close(); await wait(150)
  check('race survives a phone leaving', screen.last('room').phase === 'race')
  const back = new Phone(code, 'ANAA', { key: ana.key }); await back.join()
  check('controller gets its place back', back.last('room').you === 0)
  for (let i = 0; i < 55; i++) back.say({ t: 'in', v: [i / 100, i] })
  await wait(200)
  check('fast steering is fine', back.closed === null && screen.last('in').v[1] === 54)
  const again = new Phone(code, undefined, { screen: true, key: screen.key }); await again.join()
  check('the same screen can come back', again.last('room')?.phase === 'race' && screen.closed === 4002)
  beto.socket.close(); await wait(150)
  again.say({ t: 'over', rows: [[0, 61000, 1000], [1, null, 640.7], [7, 5, 5]] }); await wait(150)
  const { results } = back.last('over') ?? {}
  check('results from the screen', results?.length === 2 && results[0].time === 61000 && results[1].distance === 640 && results[1].time === null, results)
  const late = new Phone(code, 'BETO', { key: beto.key }); await late.join()
  check('missed results wait here too', late.last('over')?.results.length === 2)
  again.say({ t: 'start' }); await wait(150)
  check('screen can start the next one', late.last('race')?.round === 2)
  again.socket.close(); await wait(150)
  check('phones learn the screen left', late.last('room').screen === false)

  const phones = await open()
  const intruder = new Phone(phones.code, undefined, { screen: true }); await intruder.join()
  check('no screens in a phones party', intruder.closed === 4004)
}

await Promise.all([tv(), lobby(), doors(), race(), silence()])
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
