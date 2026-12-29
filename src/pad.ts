// The phone as a controller for the shared screen. It shows no slope: only whose it is, its
// place and how the race stands, big enough to see without looking. The steering comes from
// the same Input as the game, and leaves the phone the moment something moves.
import { LOOKS } from './models';
import { isDark } from './friends';
import type { Input } from './input';
import { PhoneLink } from './link';
import { News, ON_SKIS, ON_SNOWBOARD, type Party, type Race } from './party';

const GAP = 28; // ms between two messages through the server, which takes 75 a second
const DIRECT_GAP = 7;
const BEAT = 250; // the last value again now and then, in case one was lost
const DIRECT_BEAT = 90;
const SCREEN_LOST = 1500; // ms before saying that the screen went away

const $ = (id: string) => document.getElementById(id)!;
const isIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && v >= lo && v <= hi;

export interface PadHooks {
  time(ms: number): string;
  buzz(pattern: number[]): void;
  /** The race is on: the way the phone is held now is straight ahead. */
  go(): void;
  /** The screen talks as if this phone were in the race: it is, and it lost its page. */
  back(): void;
}

export class Pad {
  readonly link: PhoneLink;
  /** In a race, or watching how it ends. */
  isOn = false;
  hasArrived = false;
  private hasBoard = false;
  // Goes on from where it was, more or less, if the page is loaded again.
  private taps = Math.floor(Date.now() / 1000) % 900_000;
  private lastTick = 0;
  private sentAt = 0;
  private directAt = 0;
  private sent = '';
  private sentDirect = '';
  private race: Race | null = null;
  private counted = 9;
  private needsHelp = false;
  private isGoing = false;
  private lostAt = 0;
  private hurt = 0;
  private fellAt = -1e9;

  constructor(private input: Input, private party: Party, private on: PadHooks) {
    this.link = new PhoneLink((data) => party.signal(null, data), (n, v) => this.hear(n, v));
    input.onChange = () => { if (this.isOn) this.tick(); };
    // Without frames, as in the waiting room of a slow phone, the line still has to be kept.
    setInterval(() => {
      if (!this.isOpen) return;
      this.link.check();
      if (!this.isOn) this.link.steer(0, this.taps); // keeps the short way warm
    }, 200);
  }

  /** On a snowboard: the screen is what shows it. */
  set isOnBoard(isOn: boolean) {
    this.hasBoard = isOn;
    this.tellGear();
  }

  private tellGear() {
    if (this.isOpen && this.party.hasScreen && this.party.isOpen) this.party.signal(null, this.hasBoard ? ON_SNOWBOARD : ON_SKIS);
  }

  private get isOpen() { return this.party.code !== null && this.party.kind === 'tv' && !this.party.isScreen; }

  /** After every change in the party. */
  update() {
    if (!this.isOpen) { this.link.close(); return; }
    this.link.want(this.party.hasScreen && this.party.isOpen);
    this.tellGear(); // again every time: the screen may have been opened just now
    if (this.isOn) this.paint();
  }

  /** race: null when coming back halfway, with the screen to say how it stands. */
  begin(race: Race | null) {
    this.isOn = true;
    this.input.tiltSpeed = 32; // the way to the screen already takes its time
    this.race = race;
    this.hasArrived = this.isGoing = false;
    this.counted = 9;
    this.sent = this.sentDirect = '';
    this.lostAt = 0;
    const pad = $('pad'), { you } = this.party;
    pad.style.setProperty('--c', LOOKS[you].coat);
    document.body.style.setProperty('--coat', LOOKS[you].coat); // for the status bar of an iPhone
    pad.style.setProperty('--d', LOOKS[you].dark);
    pad.style.setProperty('--t', LOOKS[you].trim);
    pad.classList.toggle('dark', isDark(you));
    pad.classList.remove('hurt', 'paused', 'alone');
    $('pad-place').classList.remove('nth');
    $('pad-name').textContent = this.party.players.find((p) => p.id === you)?.name ?? '';
    $('pad-place').textContent = '';
    $('pad-way').style.transform = 'scaleX(0)';
    this.fellAt = -1e9;
    this.say(race ? `Mira la tele. ${this.how}` : '');
    if (!race) this.start();
    this.paint();
  }

  end() {
    this.isOn = false;
    this.input.tiltSpeed = 18;
    this.race = null;
    clearTimeout(this.hurt);
  }

  tap() {
    this.taps++;
    this.tick();
    const mark = $('pad-tap');
    mark.getAnimations().forEach((a) => a.cancel());
    mark.animate([{ transform: 'scale(.5)', opacity: 0.55 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 380, easing: 'ease-out' });
  }

  private say(text: string) { if ($('pad-note').textContent !== text) $('pad-note').textContent = text; }

  private get how() { return `${this.input.control === 'tilt' ? 'Inclina' : 'Desliza'} para girar, toca para saltar`; }

  /** A few words for a while. */
  private hint(text: string, ms: number) {
    this.say(text);
    setTimeout(() => { if ($('pad-note').textContent === text) this.say(''); }, ms);
  }

  private start() {
    this.isGoing = true;
    this.on.go();
  }

  /** Every frame, and as soon as a finger or the phone itself moves. */
  tick() {
    const { input, party, link } = this, now = performance.now();
    input.update(Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000)));
    this.lastTick = now;
    if (!this.isOn) return;
    const steer = this.hasArrived ? 0 : Math.round(input.steer * 100) / 100, value = `${steer},${this.taps}`;
    let isDirect = link.isDirect;
    const age = now - this.directAt, isTap = !this.sentDirect.endsWith(`,${this.taps}`);
    if (isTap || (value !== this.sentDirect ? age > DIRECT_GAP : age > DIRECT_BEAT)) {
      this.directAt = now;
      this.sentDirect = value;
      isDirect = link.steer(steer, this.taps);
    }
    // The long way too, until the short one proves that it works.
    if (isDirect) return;
    const wait = now - this.sentAt, isNewTap = !this.sent.endsWith(`,${this.taps}`);
    if (isNewTap || (value !== this.sent ? wait > GAP : wait > BEAT)) {
      this.sentAt = now;
      this.sent = value;
      party.steer(steer, this.taps);
    }
  }

  /** What only has to look right, once per frame. */
  draw() {
    const { race, party } = this, now = performance.now();
    $('pad-knob').style.transform = `translateX(${(this.input.steer * 50).toFixed(1)}%)`;
    if (race && !this.isGoing) {
      const left = (race.startsAt - Date.now()) / 1000, count = Math.ceil(left);
      if (count < this.counted) {
        this.counted = count;
        $('pad-place').textContent = count <= 0 ? '' : count <= 3 ? String(count) : '';
        if (count > 0 && count <= 3) this.on.buzz([20]);
      }
      if (left <= 0) {
        this.on.buzz([60]);
        this.say('');
        this.start();
      }
    }
    if (party.hasScreen || this.link.isDirect) this.lostAt = 0;
    else this.lostAt ||= now;
    $('pad').classList.toggle('alone', this.lostAt > 0 && now - this.lostAt > SCREEN_LOST);
  }

  private paint() {
    $('pad-trouble').textContent = 'Se fue la tele. En cuanto vuelva, sigues donde ibas';
  }

  /** News from the screen. */
  hear(n: number, v: number) {
    if (!this.isOpen || !Number.isInteger(n) || !Number.isFinite(v)) return;
    if (!this.isOn) {
      if (n === News.Place || n === News.Way) this.on.back();
      if (!this.isOn) return;
    }
    const pad = $('pad');
    if (n === News.Fell) {
      pad.classList.add('hurt');
      this.say('¡Caíste!');
      const now = performance.now(), isAgain = now - this.fellAt < 14_000;
      this.fellAt = now;
      this.needsHelp = isAgain;
      this.on.buzz([70, 40, 110]);
      clearTimeout(this.hurt);
      this.hurt = window.setTimeout(() => this.heal(), 2600); // should the other message be lost
    } else if (n === News.Up) {
      this.heal();
      if (this.needsHelp) this.hint(this.how, 4000);
      this.needsHelp = false;
    } else if (n === News.Land) this.on.buzz([Math.round(12 + 26 * Math.min(1, Math.max(0, v)))]);
    else if (n === News.Back) {
      this.heal();
      this.say('¡De vuelta al grupo!');
      this.on.buzz([30, 40, 30]);
      setTimeout(() => { if ($('pad-note').textContent === '¡De vuelta al grupo!') this.say(''); }, 1500);
    } else if (n === News.Place && isIn(v, 1, 8)) {
      if (this.isGoing) $('pad-place').textContent = String(v);
      $('pad-place').classList.toggle('nth', this.isGoing);
    } else if (n === News.Way && isIn(v, 0, 1000)) $('pad-way').style.transform = `scaleX(${v / 1000})`;
    else if (n === News.Finish && isIn(v, 1, 3.6e6)) {
      if (!this.hasArrived) this.on.buzz([40, 60, 40, 60, 140]);
      this.hasArrived = true;
      this.heal();
      $('pad-way').style.transform = 'scaleX(1)';
      this.say(`¡Llegaste! ${this.on.time(v)}`);
    } else if (n === News.Pause) {
      pad.classList.toggle('paused', v === 1);
      this.say(v === 1 ? 'Pausa en la tele' : '');
    } else if (n === News.Count) {
      this.say('Sigue la carrera');
      setTimeout(() => { if ($('pad-note').textContent === 'Sigue la carrera') this.say(''); }, 3000);
    }
  }

  private heal() {
    clearTimeout(this.hurt);
    $('pad').classList.remove('hurt');
    if ($('pad-note').textContent === '¡Caíste!') this.say('');
  }
}
