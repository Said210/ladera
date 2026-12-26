// Everything around a race between friends: opening or joining a party, the waiting room,
// the results and what to say when something goes wrong. The race itself runs in main.ts.
import { Letters } from './letters';
import { LOOKS } from './models';
import { newUuid } from './board';
import { LETTERS, isName } from './scores';
import { qr } from './qr';
import { drawEmote, isDark, type Friends } from './friends';
import {
  CODE_LETTERS, EMOTES, MAX_PLAYERS, Party, isCode, isScreenTab, keepParty, keepRace, keepScreen, markScreenTab,
  openParty, savedParty, savedRace, savedScreen, savedScreenRace,
  type Player, type Race, type Result, type Row, type Screen, type ScreenRace, type Trouble,
} from './party';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
interface Memory { get(key: string): string | null; set(key: string, value: string): void }

type Step = 'choose' | 'tv' | 'name' | 'code' | 'wait' | 'room' | 'results' | 'trouble';

export interface Stage {
  /** Runs inside a tap: the moment to ask for sound and for the tilt sensor. */
  prepare(): void;
  /** One of the screens in here takes over. */
  show(): void;
  race(race: Race, you: number, from: { s: number; finished: boolean } | null): void;
  arrived(id: number, place: number, time: number): void;
  /** The line is back. */
  rejoined(): void;
  /** The race on screen is over, or no longer makes sense. */
  stop(): void;
  leave(): void;
  isRacing(): boolean;
  /** Milliseconds still to enjoy the finish before anything covers it. */
  savouring(): number;
  toast(text: string, ms?: number): void;
  sound(what: 'emote' | 'join'): void;
  /** This page becomes the shared screen of that party, and shows its waiting room. */
  screen(code: string): void;
  screenRace(race: Race, from: ScreenRace | null): void;
  /** This phone becomes a controller. No race: it is on already, and this phone comes back to it. */
  pad(race: Race | null): void;
  /** Somebody came or went, or the line changed. */
  room(players: Player[]): void;
  steer(id: number, steer: number, taps: number): void;
  tell(n: number, v: number): void;
  signal(id: number | null, data: string): void;
  /** A taunt on the shared screen. */
  say(id: number, emote: number): void;
}

/** Big enough to be the shared screen, and not a phone on its side. */
const isWide = () => window.innerWidth >= 900 && window.innerHeight >= 500;

const TROUBLE: Record<Trouble, [title: string, text: string, canRetry: boolean]> = {
  unknown: ['No encontramos esa fiesta', 'Revisa el código, o pide que te manden otro.', false],
  full: ['La fiesta está llena', `Caben ${MAX_PLAYERS}. Espera a que alguien salga.`, true],
  offline: ['No hay conexión', 'Revisa tu internet e intenta otra vez.', true],
  busy: ['Muchos intentos seguidos', 'Espera un minuto e intenta otra vez.', true],
  elsewhere: ['Sigues en otra pestaña', 'Esta fiesta se abrió en otra ventana de tu teléfono.', false],
  name: ['Esas letras no se pueden usar', 'Prueba con otras.', true],
  screen: ['Esa fiesta ya tiene pantalla', 'Abre otra fiesta en esta.', false],
  ended: ['La fiesta ya terminó', 'Se cierra cuando todos se van un rato. Puedes crear otra.', false],
};

export const showTime = (ms: number) => {
  const tenths = Math.floor(ms / 100), minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1);
  return minutes ? `${minutes}:${seconds.padStart(4, '0')}` : `${seconds} s`;
};

const listOf = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);

export class Lobby {
  readonly party: Party;
  private step: Step = 'name';
  private name: Letters;
  private codeLetters: Letters;
  /** The party of the link that brought the player here. */
  private invited: string | null = null;
  private lastCode: string | null = null;
  private isBusy = false;
  private ticket = 0;
  private wasHost = false;
  private known = new Set<number>();
  private results: Result[] = [];
  private race: { race: Race; at: number } | null = null;
  private tray = 0;
  /** Typing the code that is on the TV. */
  private isForTv = false;
  private screen: Screen | null = null;
  /** How the race of the shared screen ended, until the server knows. */
  private ending: { round: number; rows: Row[] } | null = null;
  private curtain = 0; // timer: the results are in, but wait for the finish to be seen

  constructor(private memory: Memory, private stage: Stage, private friends: Friends) {
    const saved = memory.get('name');
    this.name = new Letters($('party-slots'), $('party-keys'), LETTERS, [...(isName(saved) ? saved : 'AAAA')], () => !this.isBusy);
    this.codeLetters = new Letters($('code-slots'), $('code-keys'), CODE_LETTERS, ['', '', '', ''], () => !this.isBusy);
    this.codeLetters.onChange = () => this.drawCode();
    this.party = new Party({
      room: () => this.onRoom(),
      race: (race) => this.onRace(race),
      position: (id, p) => friends.hear(id, p),
      emote: (id, emote) => this.say(id, emote),
      finish: (id, place, time) => {
        friends.arrived(id);
        stage.arrived(id, place, time);
      },
      over: (round, results) => {
        if (this.party.isScreen && this.ending?.round === round) { this.ending = null; return; } // it is already up there
        this.onOver(results);
      },
      refused: (why) => { $('room-note').textContent = why === 'alone' ? 'Hace falta al menos otra persona.' : 'La tele no está conectada.'; },
      steer: (id, steer, taps) => stage.steer(id, steer, taps),
      tell: (n, v) => stage.tell(n, v),
      signal: (id, data) => stage.signal(id, data),
      line: (isUp) => {
        document.body.classList.toggle('cut', !isUp);
        stage.room(this.party.players);
        if (isUp) { stage.rejoined(); return; }
        $('cut').textContent = stage.isRacing() ? (this.party.kind === 'tv' ? 'Sin internet. La carrera sigue' : 'Sin conexión. Sigue bajando') : 'Sin conexión. Volviendo a entrar…';
      },
      trouble: (what) => this.onTrouble(what),
    });

    const click = (id: string, run: () => void) => $(id).addEventListener('click', (e) => {
      (e.currentTarget as HTMLElement).blur();
      run();
    });
    click('friends', () => this.open());
    click('party-create', () => { if (this.invited) this.enter(this.invited); else void this.create(); });
    click('choose-tv', () => {
      if (isWide()) { void this.openScreen(); return; }
      this.isForTv = true;
      this.go('code');
    });
    click('choose-phones', () => this.go('name'));
    click('tv-start', () => this.start());
    click('party-join', () => { this.remember(); this.go('code'); });
    click('code-join', () => this.tryCode());
    click('code-back', () => this.go(this.isForTv ? 'choose' : 'name'));
    for (const id of ['choose-back', 'tv-leave', 'party-back', 'wait-back', 'room-leave', 'results-leave', 'trouble-back']) click(id, () => this.leave());
    click('room-share', () => void this.share());
    click('room-code', () => void this.share());
    click('room-start', () => this.start());
    click('results-again', () => this.start());
    click('results-room', () => {
      if (this.party.isScreen) stage.screen(this.party.code!);
      else this.friends.end();
      this.go(this.party.isScreen ? 'tv' : 'room');
      stage.room(this.party.players);
    });
    click('trouble-retry', () => {
      const code = this.lastCode;
      if (code) this.enter(code);
      else this.go('name');
    });
    // Any tap in here counts for what a phone only allows after one.
    $('party').addEventListener('click', () => { if (this.party.code) stage.prepare(); });

    for (let e = 0; e < EMOTES; e++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', ['Risa', 'Lengua', 'Sueño', 'Caracol', 'Llanto', 'Fuerza', 'Gallina', 'Adiós'][e]);
      button.append(drawEmote(e));
      button.addEventListener('click', () => { button.blur(); this.taunt(e); });
      $('tray').append(button);
    }
    click('taunt', () => this.openTray(!this.isTrayOpen));
    window.addEventListener('hashchange', () => { if (!stage.isRacing()) this.readLink(); });
  }

  /** On the way in: a link to a party, or one that was left by accident. */
  readLink() {
    const screen = savedScreen();
    if (isScreenTab() && screen) { this.enterScreen(screen); return; } // the shared screen was reloaded
    const code = location.hash.slice(1).toUpperCase();
    if (!/^[A-Z]{4}$/.test(code) || code === this.party.code) return;
    if (!isCode(code)) { this.onTrouble('unknown'); return; }
    if (savedParty() === code && isName(this.memory.get('name'))) { this.enter(code); return; } // the page was reloaded
    this.invited = code;
    this.go('name');
  }

  open() {
    this.invited = null;
    this.isForTv = false;
    this.go('choose');
  }

  leave() {
    this.ticket++;
    this.dropCurtain();
    this.isBusy = false;
    this.party.leave();
    keepParty(null);
    keepRace(null);
    this.forgetScreen();
    this.race = null;
    this.invited = this.lastCode = null;
    this.isForTv = false;
    this.known.clear();
    this.wasHost = false;
    this.openTray(false);
    document.body.classList.remove('cut', 'in-party', 'tv');
    delete document.body.dataset.party;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    this.stage.leave();
  }

  /** Picking letters, where the arrows move between them. */
  get isTyping() { return document.body.dataset.state === 'party' && (this.step === 'name' || this.step === 'code'); }

  /** Physical keyboard. Returns true when the key was used. */
  key(e: KeyboardEvent): boolean {
    if (this.party.code && !this.party.isScreen && /^[1-8]$/.test(e.key)) { this.taunt(Number(e.key) - 1); return true; }
    if (this.stage.isRacing()) return false;
    const onButton = document.activeElement instanceof HTMLButtonElement;
    if (e.key === 'Escape') {
      if (this.step === 'code') this.go(this.isForTv ? 'choose' : 'name');
      else if (this.step === 'choose' || this.step === 'name' || this.step === 'trouble') this.leave();
      return true;
    }
    if (e.key === 'Enter' && !onButton) {
      const main = { choose: '', tv: 'tv-start', name: 'party-create', code: 'code-join', wait: '', room: 'room-start', results: 'results-again', trouble: 'trouble-back' }[this.step];
      if (main) $<HTMLButtonElement>(main).click();
      return true;
    }
    if (this.step === 'name') return this.name.key(e);
    if (this.step === 'code') return this.codeLetters.key(e);
    return e.code === 'Space' && !onButton;
  }

  /** The race on this phone, so that it can go on after losing the page. */
  keep(s: number, finished: boolean) {
    const { race, party } = this;
    if (!race || !party.code) return;
    const now = performance.now();
    if (!finished && now - race.at < 500) return;
    race.at = now;
    keepRace({ code: party.code, race: race.race, you: party.you, s, finished });
  }

  // --- Steps -----------------------------------------------------------------

  private go(step: Step) {
    this.step = step;
    document.body.dataset.party = step;
    if (step === 'name') {
      const { invited } = this;
      $('party-title').textContent = invited ? (this.isForTv ? `Fiesta ${invited}` : `Te invitaron a ${invited}`) : 'Con amigos';
      $('party-create').textContent = invited ? 'Entrar' : 'Crear fiesta';
      $('party-join').hidden = invited !== null;
      this.note('');
    } else if (step === 'code') {
      this.note('');
      $('code-title').textContent = this.isForTv ? 'En la tele' : 'Código de la fiesta';
      $('code-how').textContent = this.isForTv ? `Abre ${location.host} en la tele o en la compu conectada a ella, elige “En la tele” y escribe aquí el código` : '';
      this.drawCode();
    }
    else if (step === 'results') this.drawResults();
    this.drawRoom();
    this.stage.show();
  }

  private note(text: string) {
    $('party-note').textContent = text;
    $('code-note').textContent = text;
  }

  private remember() { this.memory.set('name', this.name.value); }

  private setBusy(isBusy: boolean) {
    this.isBusy = isBusy;
    for (const id of ['party-create', 'party-join']) $<HTMLButtonElement>(id).disabled = isBusy;
    if (isBusy) this.note('Conectando…');
  }

  private async create() {
    if (this.isBusy) return;
    this.stage.prepare();
    this.remember();
    this.lastCode = null;
    this.setBusy(true);
    const ticket = ++this.ticket, code = await openParty();
    if (ticket !== this.ticket) return; // gone back meanwhile
    this.setBusy(false);
    if (isCode(code)) this.enter(code);
    else this.onTrouble(code as Trouble);
  }

  private tryCode() {
    const { value } = this.codeLetters;
    if (!isCode(value)) return;
    if (this.isForTv) { this.invited = value; this.go('name'); } else this.enter(value);
  }

  // --- The shared screen -------------------------------------------------------

  private async openScreen() {
    if (this.isBusy) return;
    this.stage.prepare();
    const saved = savedScreen();
    if (saved) { this.enterScreen(saved); return; } // the phones may still be in there
    this.isBusy = true;
    this.go('wait');
    const ticket = ++this.ticket, code = await openParty('tv');
    if (ticket !== this.ticket) return;
    this.isBusy = false;
    if (isCode(code)) this.enterScreen({ code, key: newUuid(), at: Date.now() });
    else this.onTrouble(code as Trouble);
  }

  private enterScreen(screen: Screen) {
    this.screen = screen;
    this.lastCode = null;
    this.known.clear();
    this.party.joinAsScreen(screen.code, screen.key);
    this.go('wait');
  }

  private forgetScreen() {
    if (!this.screen) return;
    this.screen = this.ending = null;
    keepScreen(null);
    markScreenTab(false);
  }

  /** What changed in the party that this screen shows. */
  private onScreenRoom() {
    const { party, stage, screen } = this;
    if (!screen || !party.code) return;
    document.body.classList.add('tv');
    keepScreen({ ...screen, at: Date.now() });
    markScreenTab(true);
    const isFirst = this.step === 'wait' && !stage.isRacing();
    if (party.phase === 'race' && this.ending?.round === party.round) party.end(this.ending.rows); // it did not get there
    if (isFirst) {
      const saved = party.phase === 'race' ? savedScreenRace(party.code, party.round) : null;
      stage.screen(party.code);
      if (saved) {
        delete document.body.dataset.party;
        this.race = { race: saved.race, at: 0 };
        stage.screenRace(saved.race, saved);
        stage.room(party.players);
        return;
      }
      if (party.phase === 'race') party.end([]); // nobody knows how it was going
    }
    const news = party.players.filter((p) => !this.known.has(p.id));
    if (news.length && this.known.size + (isFirst ? 0 : 1) > 0) {
      stage.sound('join');
      if (stage.isRacing()) for (const p of news) if (!this.race?.race.racers.some((r) => r.id === p.id)) stage.toast(`${p.name} entra en la que sigue`);
    }
    this.known = new Set(party.players.map((p) => p.id));
    if (isFirst) this.go('tv');
    else this.drawRoom();
    stage.room(party.players);
  }

  /** The race on this screen is over. The server passes it on to the phones. */
  screenOver(rows: Row[]) {
    const { party } = this, racers = this.race?.race.racers ?? [];
    this.ending = { round: party.round, rows };
    party.end(rows);
    this.onOver(rows.map(([id, time, distance], i) => ({ place: i + 1, id, name: racers.find((r) => r.id === id)?.name ?? '', time, distance })));
  }

  private drawTv() {
    const { party } = this, count = party.players.length;
    $('tv-code').textContent = party.code;
    const address = `${location.host}${location.pathname}`.replace(/\/$/, '');
    $('tv-address').textContent = address;
    const link = `${location.origin}${location.pathname}#${party.code}`, box = $('tv-qr');
    if (box.dataset.link !== link) {
      box.dataset.link = link;
      box.replaceChildren();
      const rows = qr(link);
      if (rows) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        svg.setAttribute('viewBox', `0 0 ${rows.length} ${rows.length}`);
        svg.setAttribute('shape-rendering', 'crispEdges');
        path.setAttribute('d', rows.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')).join('')).join(''));
        path.setAttribute('fill', '#16324a');
        svg.append(path);
        box.append(svg);
      }
    }
    const start = $<HTMLButtonElement>('tv-start'), wasOff = start.disabled;
    start.disabled = !count || party.phase === 'race';
    if (wasOff && !start.disabled && !(document.activeElement instanceof HTMLButtonElement)) start.focus();
    $('tv-note').textContent = !count ? `Caben ${MAX_PLAYERS}. Conforme entren, salen aquí`
      : count < MAX_PLAYERS ? `${count === 1 ? 'Ya hay 1 persona' : `Ya son ${count}`}. Empiecen cuando estén todos` : 'Ya están los ocho';
  }

  /** The phone comes back to a race that is going on up there. */
  backToPad() {
    if (this.stage.isRacing() || this.party.kind !== 'tv' || this.party.phase !== 'race') return;
    delete document.body.dataset.party;
    this.stage.pad(null);
  }

  private enter(code: string) {
    if (this.stage.isRacing()) return;
    if (this.step === 'name' && document.body.dataset.party) this.remember();
    this.stage.prepare();
    this.lastCode = code;
    this.known.clear();
    this.wasHost = false;
    const name = this.memory.get('name');
    this.party.join(code, isName(name) ? name : this.name.value);
    this.go('wait');
  }

  private start() {
    this.stage.prepare();
    this.party.start();
  }

  private drawCode() {
    $<HTMLButtonElement>('code-join').disabled = !isCode(this.codeLetters.value);
  }

  // --- What happens in the party ---------------------------------------------

  private onRoom() {
    const { party, stage } = this;
    if (!party.code) return;
    if (party.isScreen) { this.onScreenRoom(); return; }
    this.lastCode = party.code;
    document.body.classList.add('in-party');
    keepParty(party.code);
    if (location.hash !== `#${party.code}`) history.replaceState(null, '', `#${party.code}`);
    this.friends.present(party.players);
    // The faces to choose from wear one's own colours.
    for (const id of ['taunt', 'tray']) {
      $(id).style.setProperty('--c', LOOKS[party.you].coat);
      $(id).style.setProperty('--t', LOOKS[party.you].trim);
    }

    const isNew = party.players.some((p) => p.id !== party.you && !this.known.has(p.id));
    if (isNew && this.known.size && !stage.isRacing()) stage.sound('join');
    this.known = new Set(party.players.map((p) => p.id));
    stage.room(party.players);
    if (party.isHost && !this.wasHost && this.step !== 'wait' && !stage.isRacing()) stage.toast('Ahora tú empiezas la carrera');
    this.wasHost = party.isHost;

    if (this.curtain) return;
    if (stage.isRacing()) {
      if (party.phase === 'race' && (party.kind === 'tv' || party.round === this.race?.race.round)) return;
      // It ended while the line was down, and nobody repeats the results.
      this.race = null;
      stage.stop();
      stage.toast('La carrera ya terminó');
      this.go('room');
    } else if (party.phase === 'race' && this.step === 'wait') {
      // Back after losing the page: down the same piste, from where it was.
      const saved = savedRace(party.code, party.round, party.you);
      if (saved) {
        this.race = { race: saved.race, at: 0 };
        stage.race(saved.race, party.you, saved);
        return;
      }
    }
    if (this.step === 'wait') this.go('room');
    else this.drawRoom();
  }

  private onRace(race: Race) {
    this.dropCurtain();
    this.race = { race, at: 0 };
    this.openTray(false);
    delete document.body.dataset.party;
    if (this.party.isScreen) { this.ending = null; this.stage.screenRace(race, null); return; }
    if (this.party.kind === 'tv') { this.stage.pad(race); return; }
    this.keep(0, false);
    this.stage.race(race, this.party.you, null);
  }

  private onOver(results: Result[]) {
    this.results = results;
    this.race = null;
    keepRace(null);
    this.dropCurtain();
    this.curtain = window.setTimeout(() => {
      this.curtain = 0;
      this.openTray(false);
      this.stage.stop();
      this.go('results');
    }, this.stage.savouring());
  }

  private dropCurtain() {
    clearTimeout(this.curtain);
    this.curtain = 0;
  }

  private onTrouble(what: Trouble) {
    const wasScreen = this.screen !== null;
    this.forgetScreen();
    // An old party of this screen that is gone: a new one, without bothering anybody.
    if (wasScreen && this.step === 'wait' && what === 'unknown') { void this.openScreen(); return; }
    const [title, text, canRetry] = TROUBLE[what];
    this.dropCurtain();
    this.setBusy(false);
    this.race = null;
    this.invited = null;
    keepRace(null);
    keepParty(null);
    document.body.classList.remove('cut', 'in-party');
    this.openTray(false);
    this.stage.room([]);
    if (this.stage.isRacing()) this.stage.stop();
    $('trouble-title').textContent = title;
    $('trouble-text').textContent = text;
    $('trouble-retry').hidden = !canRetry;
    this.go('trouble');
  }

  private person(tag: string, id: number, name: string) {
    const el = document.createElement(tag);
    el.dataset.id = String(id);
    el.style.setProperty('--c', LOOKS[id].coat);
    el.style.setProperty('--t', LOOKS[id].trim);
    el.classList.toggle('dark', isDark(id));
    const label = document.createElement('b');
    label.textContent = name;
    const face = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    face.setAttribute('viewBox', '0 0 64 64');
    face.setAttribute('aria-hidden', 'true');
    face.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'use')).setAttribute('href', '#face');
    el.append(face, label);
    return el;
  }

  private drawRoom() {
    const { party } = this;
    if (this.step === 'tv') { this.drawTv(); return; }
    if (this.step !== 'room' && this.step !== 'results') return;
    const isTv = party.kind === 'tv', isOn = party.phase === 'race';
    const others = party.players.length > (isTv ? 0 : 1) && (!isTv || party.hasScreen);
    const host = party.players.find((p) => p.id === party.host)?.name ?? '';
    if (this.step === 'room') {
      $('room-code').textContent = party.code ?? '';
      $('room-list').replaceChildren(...party.players.map(({ id, name }) => {
        const li = this.person('li', id, name);
        if (id === party.you) li.appendChild(document.createElement('small')).textContent = 'tú';
        return li;
      }));
    }
    const note = isTv && !party.isScreen && !party.hasScreen ? 'La tele se desconectó. En cuanto vuelva, siguen aquí.'
      : isTv && !isOn && others ? (party.isScreen ? '' : party.isHost ? 'Tu celular es el control. Tú o la tele empiezan la carrera.' : `Tu celular es el control. ${host} o la tele empiezan la carrera.`)
      : isOn ? 'Hay una carrera en curso. Entras en la que sigue.'
      : !others ? (this.step === 'room' ? 'Manda el código: hacen falta al menos dos.' : 'Ya no queda nadie más.')
      : party.isHost ? '' : `${host} empieza la carrera.`;
    $('room-note').textContent = $('results-note').textContent = note;
    const canStart = party.isHost && !isOn;
    for (const id of ['room-start', 'results-again']) {
      $(id).hidden = !canStart;
      $<HTMLButtonElement>(id).disabled = !others;
    }
  }

  private drawResults() {
    const { results, party } = this;
    const mine = results.find((r) => r.id === party.you);
    $('results-title').textContent = party.isScreen ? (results[0]?.time != null ? `¡Ganó ${results[0].name}!` : 'Nadie llegó a la meta') : !mine ? 'Resultados' : mine.place === 1 ? '¡Ganaste!' : `Quedaste en ${mine.place}.º lugar`;
    const mark = (r: Result) => (r.time === null ? `${r.distance} m` : showTime(r.time));
    // Second, first and third, as they stand on it.
    const top = [results[1], results[0], results[2]].filter(Boolean);
    $('podium').replaceChildren(...top.map((r) => {
      const el = this.person('div', r.id, r.name);
      el.className += ` p${r.place}`;
      el.appendChild(document.createElement('span')).textContent = mark(r);
      el.appendChild(document.createElement('i')).textContent = String(r.place);
      return el;
    }));
    $('results-list').replaceChildren(...results.slice(3).map((r) => {
      const li = this.person('li', r.id, r.name);
      li.prepend(Object.assign(document.createElement('i'), { textContent: String(r.place) }));
      li.appendChild(document.createElement('span')).textContent = mark(r);
      return li;
    }));
  }

  /** Text for whoever has arrived and waits for the rest. */
  waitingFor() {
    const names = this.friends.pending;
    return names.length ? `${names.length > 1 ? 'Faltan' : 'Falta'} ${listOf(names.slice(0, 3))}${names.length > 3 ? '…' : ''}` : '';
  }

  // --- Taunts ----------------------------------------------------------------

  private get isTrayOpen() { return document.body.classList.contains('taunting'); }

  openTray(open: boolean) {
    clearTimeout(this.tray);
    document.body.classList.toggle('taunting', open);
    $('taunt').setAttribute('aria-expanded', String(open));
    if (open) this.tray = window.setTimeout(() => this.openTray(false), 5000);
  }

  private taunt(emote: number) {
    if (!this.party.emote(emote)) return;
    this.openTray(false);
    this.say(this.party.you, emote);
  }

  private say(id: number, emote: number) {
    if (this.party.isScreen && this.step !== 'results' && this.party.players.some((p) => p.id === id)) {
      this.stage.sound('emote');
      this.stage.say(id, emote);
      return;
    }
    if (this.party.kind === 'tv' && this.stage.isRacing() && !this.party.isScreen) return; // it is up on the screen
    this.stage.sound('emote');
    if (this.stage.isRacing()) { this.friends.say(id, emote); return; }
    const row = document.querySelector<HTMLElement>(this.step === 'results' ? `#results [data-id="${id}"]` : `#room-list [data-id="${id}"]`);
    if (!row) return;
    row.querySelector('.bubble')?.remove();
    const el = document.createElement('div');
    el.className = 'bubble';
    el.append(drawEmote(emote));
    row.append(el);
    setTimeout(() => el.remove(), 2600);
  }

  // --- Sharing ---------------------------------------------------------------

  private async share() {
    const { code } = this.party;
    if (!code) return;
    const url = `${location.origin}${location.pathname}#${code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Ladera', text: `Te reto a una carrera de esquí. El código es ${code}`, url });
        return;
      } catch (error) {
        if ((error as DOMException)?.name === 'AbortError') return; // changed their mind
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      this.stage.toast('Enlace copiado. Mándalo a tus amigos');
    } catch {
      this.stage.toast(`Manda este código: ${code}`, 5000);
    }
  }
}
