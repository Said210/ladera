import './style.css';
import { Color } from 'three';
import { Kind, PRACTICE, STEP, isLine, Sim, TRICKS, Trick, centerSlope, centerX, cruiseSpeed, groundY, setCourse, type Ent } from './sim';
import { View } from './view';
import { PALETTES } from './palette';
import { Input, hasTouch, tiltPossible, type Control } from './input';
import { Sound } from './audio';
import { Board } from './board';
import { Records } from './records';
import { Wardrobe } from './clothes';
import { Shop } from './shop';
import { offerInstall } from './install';
import { LOOKS } from './models';
import { Doing, Friends, ON_BOARD, parking, startX } from './friends';
import { Lobby, showTime } from './lobby';
import type { Position, Race } from './party';
import { AGAIN, ENOUGH, FIRST, TOGETHER, TUNE } from './lift';
import { Guide } from './guide';
import { Pace } from './pace';
import { Tv } from './tv';
import { Pad } from './pad';

/** Seconds after a crash before a tap counts as "again": taps for tricks are still coming in. */
const SKIP_AFTER = 0.85;
/** In a race a crash costs this long on the snow, and this long to get up. */
const TUMBLE_TIME = 1.15, RISE_TIME = 0.6;

/** Seconds from a tap that cuts the arrival short until the skier is where the run says. */
const HURRY = 0.26;
/** Runs that end before this many metres, and how many in a row before the way is shown, and for how far. */
const SHORT = 220, SHORT_RUNS = 2, SHOWN_FOR = 260;
/** In a race: two falls within this long, and how long the way is shown then. */
const FALLS_APART = 14, HELP_TIME = 12;

/** lift is the arrival on a chair before a run. party, count, rise and done only happen with friends, tv on a shared screen and pad on the phones around it. */
type State = 'home' | 'lift' | 'run' | 'paused' | 'crash' | 'over' | 'broken' | 'party' | 'count' | 'rise' | 'done' | 'tv' | 'pad';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const store = {
  get(key: string) { try { return localStorage.getItem(`ladera:${key}`); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(`ladera:${key}`, value); } catch { /* private mode */ } },
};
const number = new Intl.NumberFormat('es-MX');
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)];

function boot() {
  let view: View;
  try {
    view = new View($<HTMLCanvasElement>('game'));
  } catch (error) {
    console.error(error);
    $('broken').hidden = false;
    document.body.dataset.state = 'broken';
    return;
  }
  run(view);
}

function run(view: View) {
  const input = new Input($('surface'));
  const records = new Records(store);
  const board = new Board(store, records);
  const wardrobe = new Wardrobe(store);
  view.skier.wear(wardrobe.look());
  const sound = new Sound(store.get('mute') === '1');
  const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');
  view.reducedMotion = calmMotion.matches;
  calmMotion.addEventListener?.('change', () => { view.reducedMotion = calmMotion.matches; });

  let state: State = 'home';
  let best = Number(store.get('best')) || 0;
  let farthest = Math.max(0, Math.floor(Number(store.get('distance')))) || 0;
  let isPastBest = false;
  let stateTime = 0;
  let pace = 1; // time scale: eases in after a pause, slows down on a crash
  let asking = 0;
  let wakeLock: { release(): Promise<void> } | null = null;
  /** The race with friends going on, if any. */
  let race: { info: Race; you: number; nextMove: number; counted: number; isConfirmed: boolean; place: number; isArriving: boolean } | null = null;
  /** What was going on when it was paused. */
  let pausedAt: 'run' | 'lift' = 'run';
  /** Which sounds of the arrival have been heard. */
  let hasHummed = false, hasCheered = false;
  /** How far the skier still is from where the run has it, after cutting the arrival short. */
  let loose: { x: number; s: number; alt: number; sit: number; face: number; t: number } | null = null;
  const fall = { x: 0, s: 0, code: 0 };

  // Learning to play
  const guide = new Guide();
  /** Has been down before, so there is no need to begin with the easy trees. */
  let isExpert = store.get('practised') === '1' || best >= 300 || farthest >= 300;
  let wantsPractice = false;
  let shortRuns = 0;
  let isHelped = false; // the way is shown in this run
  let helpUntil = 0, fellAt = -1e9; // the same in a race, in seconds of this page
  let isFirstRace = !isExpert && store.get('raced') !== '1';
  let hasJumped = false;
  let runGems = 0;

  const setState = (next: State) => {
    state = next;
    stateTime = 0;
    if (next !== 'run' && next !== 'lift') puck.style.opacity = '0';
    document.body.dataset.state = next;
  };

  // --- Interface -------------------------------------------------------------

  const scoreEl = $('score'), distanceEl = $('distance'), comboEl = $('combo'), comboN = $('combo-n'), comboBar = $('combo-bar'), gemsEl = $('run-gems');
  const toastEl = $('toast'), stageEl = $('stage'), puck = $('puck'), knob = puck.firstElementChild as HTMLElement;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!;
  /** A paused picture is only drawn again when something about it may have changed. */
  let showUntil = 0;
  let isBlank = true; // another size leaves the canvas empty until something is drawn
  const showPicture = () => { showUntil = performance.now() + 900; };
  document.addEventListener('click', showPicture);
  let shownScore = -1, shownDistance = -1, shownCombo = -1, shownGems = 0, shownStage = 0, shownInk = '', shownTop = '';
  let toastTimer = 0;

  const toast = (text: string, ms = 2600) => {
    toastEl.textContent = text;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('on'), ms);
  };

  const showCount = (text: string, isGo: boolean) => {
    $('count').textContent = text;
    $('count').animate([{ transform: 'scale(1.5)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.25 }, { transform: 'scale(1)', opacity: 1, offset: 0.7 }, { transform: 'scale(.9)', opacity: 0 }], { duration: isGo ? 700 : 950, fill: 'forwards' });
  };

  const pops = Array.from({ length: 6 }, () => $('pops').appendChild(document.createElement('span')));
  let popNext = 0, popAt = -1e9, popRow = 0;
  const at = { x: 0, y: 0 };
  const pop = (text: string, big = false) => {
    if (race) text = text.replace(/ \+[\d,]+$/, ''); // no points in a race
    const el = pops[popNext++ % pops.length];
    const g = view.skier.group.position;
    view.toScreen(g.x, g.y + 3.1, g.z, at);
    el.textContent = text;
    el.className = big ? (text.length > 24 ? 'big long' : 'big') : '';
    // Messages that arrive together stack instead of covering each other.
    const now = performance.now();
    popRow = now - popAt < 450 ? popRow + 1 : 0;
    popAt = now;
    at.y -= popRow * 27;
    const half = el.offsetWidth / 2;
    const x = Math.max(half + 8, Math.min(window.innerWidth - half - 8, at.x));
    const from = `translate(${x}px, ${at.y}px) translate(-50%, -50%)`;
    el.animate(
      [
        { transform: `${from} scale(.7)`, opacity: 0 },
        { transform: `${from} translateY(-8px) scale(1)`, opacity: 1, offset: 0.16 },
        { transform: `${from} translateY(-26px)`, opacity: 1, offset: 0.7 },
        { transform: `${from} translateY(-40px)`, opacity: 0 },
      ],
      { duration: 950, easing: 'ease-out' },
    );
  };

  // Only an iPhone or iPad has this, and it is true in the installed game.
  document.body.classList.toggle('under-bar', (navigator as { standalone?: boolean }).standalone === true);

  const canTilt = tiltPossible();
  document.body.classList.toggle('no-tilt', !canTilt);
  const saved = store.get('control');
  let wanted: Control = !canTilt ? 'touch' : saved === 'touch' ? 'touch' : 'tilt';

  const showControl = () => {
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-control]')) {
      b.setAttribute('aria-pressed', String(b.dataset.control === wanted));
    }
    $('how').textContent = !hasTouch() ? '← → para girar, espacio para trucos'
      : wanted === 'tilt' ? 'Inclina para girar, toca para hacer trucos' : 'Desliza para girar, toca para hacer trucos';
  };
  const setControl = (next: Control, save = true) => {
    wanted = next;
    if (next === 'touch') input.control = 'touch';
    if (save) store.set('control', next);
    showControl();
  };

  /** What to go down on. The other screens of a party get to know it too. */
  let isOnBoard = store.get('gear') === 'board';
  const showGear = () => {
    view.isOnBoard = isOnBoard;
    pad.isOnBoard = isOnBoard;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-gear]')) {
      b.setAttribute('aria-pressed', String((b.dataset.gear === 'board') === isOnBoard));
    }
  };

  let isSnowing = store.get('snow') !== '0';
  const showSnow = () => {
    view.setSnow(isSnowing);
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-snow]')) {
      b.setAttribute('aria-pressed', String((b.dataset.snow === 'on') === isSnowing));
    }
  };

  const openSettings = (open: boolean) => {
    if (open && state !== 'home' && state !== 'paused' && state !== 'party') return;
    document.body.classList.toggle('settings', open);
  };
  const isInSettings = () => document.body.classList.contains('settings');

  const showBest = () => { $('home-best').textContent = best ? `Tu récord: ${number.format(best)}` : ''; };
  const showMute = () => {
    $('mute').setAttribute('aria-pressed', String(sound.muted));
    $('mute').setAttribute('aria-label', sound.muted ? 'Activar sonido' : 'Silenciar');
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-sound]')) {
      b.setAttribute('aria-pressed', String((b.dataset.sound === 'off') === sound.muted));
    }
  };

  // --- Game events -----------------------------------------------------------

  const sim = new Sim({
    spawn: (e) => view.spawn(e),
    despawn: (e) => view.despawn(e),
    event(name, e, value) {
      switch (name) {
        case 'near':
          view.graze(e!, 1);
          sound.near(sim.combo);
          pop(`${pick(['¡Por poco!', '¡Cerquita!', '¡Casi!', '¡Rozando!'])} +${value}`);
          break;
        case 'over':
          sound.near(sim.combo);
          pop(`¡Por encima! +${value}`);
          break;
        case 'gem':
          view.despawn(e!);
          view.sparkle(e!);
          sound.gem(sim.gemRun);
          runGems++;
          wardrobe.earn(1);
          break;
        case 'smash':
          view.despawn(e!);
          view.smash(e!, sim.speed, sim.heading);
          sound.burst();
          pop(`${pick(['¡Puf!', '¡A volar!', '¡Adiós, muñeco!', '¡Pura nieve!'])} +${value}`);
          break;
        case 'launch':
          sound.launch();
          break;
        case 'grind':
          view.skier.land(false);
          view.cheer(0.7);
          sound.clank(e!.kind === Kind.Rail);
          if (!view.reducedMotion) navigator.vibrate?.(12);
          break;
        case 'grindEnd':
          if (sim.slid > 2) pop(`${pick(e!.kind === Kind.Rail ? ['¡Riel!', '¡Qué deslizada!', '¡Sacando chispas!'] : ['¡Sobre la cerca!', '¡Qué deslizada!', '¡Puro equilibrio!'])} ${Math.round(sim.slid)} m +${value}`, sim.slid > 14);
          break;
        case 'hop': {
          const g = view.skier.group.position;
          view.burst(sim.x, g.y, sim.s, 9, 2.4, sim.speed * 0.5);
          sound.hop();
          break;
        }
        case 'trick':
          sound.trick(value === Trick.Tornado ? 2 : value === Trick.Grab || value === Trick.Eagle ? 0 : 1, value === Trick.Back || value === Trick.Front, sim.trickLen);
          break;
        case 'wobble':
          view.skier.land();
          view.burst(sim.x, view.skier.group.position.y, sim.s, 18, 3.2, sim.speed * 0.4);
          view.jolt(0.3);
          sound.wobble();
          pop(pick(['¡Ay, el aterrizaje!', '¡Te faltó aire!', '¡Uy, qué feo!']));
          break;
        case 'land': {
          const g = view.skier.group.position, { landed, big } = sim;
          view.skier.land(big);
          if (landed.length) view.cheer(big ? 1 : 0.7);
          view.burst(sim.x, g.y, sim.s, big ? 18 : 9, big ? 3.6 : 2.4, sim.speed * 0.4);
          if (big) view.jolt(landed.length ? 0.5 : 0.35);
          if (sim.landing === 'deep') {
            view.burst(sim.x, g.y, sim.s, 30, 4.2, sim.speed * 0.7);
            sound.land();
            pop(value ? `Nieve profunda… +${value}` : 'Nieve profunda…');
            break;
          }
          const place = sim.landing === 'zone' ? '¡En la zona! ' : '';
          if (landed.length) sound.stomp(big ? landed.length + 1 : 0);
          else sound.land();
          if (!landed.length) {
            if (big) pop(`${place || '¡Buen salto! '}+${value}`, true);
            break;
          }
          if (value < 4) { pop('Ya muy visto…'); break; }
          const names = landed.map((id) => TRICKS[id].name).join(' + ');
          pop(`${place}${names} +${value}`, big);
          break;
        }
        case 'crash':
          crash(e!);
          break;
        case 'comboEnd':
          break;
      }
    },
  });

  const pose = { x: 0, s: 0, alt: 0, heading: 0, turnRate: 0, speed: 0, vy: 0, grounded: true, steer: 0, prep: 0, wobble: 0, trick: Trick.None as Trick, trickP: 0, trickDir: 1, grind: false, sit: 0, face: 0, tip: 0, size: 1 };

  function crash(e: Ent) {
    view.bigAir = false;
    view.hit = e;
    const low = e.kind === Kind.Log || isLine(e.kind);
    pose.x = sim.x; pose.s = sim.s; pose.alt = sim.alt; pose.heading = sim.heading; pose.speed = sim.speed;
    const away = Math.sign(sim.x - e.x) || 1;
    view.skier.crash(pose, low, away);
    fall.code = Doing.Crash + (low ? 2 : 0) + (away > 0 ? 1 : 0);
    const y = view.skier.group.position.y;
    view.burst(sim.x, y, sim.s, 46, 5.2);
    view.graze(e, 2.6);
    view.jolt(1);
    view.setShot('crash');
    sound.crash();
    if (!view.reducedMotion) navigator.vibrate?.(45);
    if (race) {
      const now = performance.now() / 1000;
      if (now - fellAt < FALLS_APART) helpUntil = now + HELP_TIME;
      fellAt = now;
    }
    setState('crash');
  }

  view.skier.onThud = (strength) => {
    const g = view.skier.group.position;
    if (strength > 0.3) view.burst(g.x, g.y, g.z, 14, 2.6);
    sound.thud(strength);
  };

  function finish() {
    const score = sim.score, metres = Math.floor(sim.s), previous = best;
    const beaten = score > best;
    shortRuns = sim.s < SHORT ? shortRuns + 1 : 0;
    const record = beaten && score >= 100; // the first few tumbles are not a feat
    const wasFull = records.isFull, place = records.add(score, metres);
    wardrobe.save();
    shop.drawPurse();
    if (beaten) {
      best = score;
      store.set('best', String(best));
    }
    if (metres > farthest) {
      farthest = metres;
      store.set('distance', String(farthest));
    }
    if (record) sound.record();
    toastEl.classList.remove('on');
    $('over-title').textContent = record ? '¡Nuevo récord!' : wasFull && place ? `Tu ${place}.ª mejor bajada` : sim.s < 150 ? 'Apenas calentabas' : sim.s < 600 ? 'Buena bajada' : '¡Qué bajada!';
    $('over-title').classList.toggle('record', record);
    $('over-score').textContent = number.format(score);
    $('over-distance').textContent = `${number.format(metres)} m`;
    $('over-combo').textContent = sim.bestCombo ? `×${sim.bestCombo}` : '0';
    $('over-best').textContent = number.format(best);
    $('over-gems').textContent = `+${number.format(runGems)}`;
    showBest();
    letSleep();
    view.setShot('over');
    setState('over');
    void board.endRun(score, metres, previous);
  }

  // --- Flow ------------------------------------------------------------------

  const newCourse = () => {
    sim.goal = 0;
    view.setGoal(0);
    // Too close to the start it would only be clutter.
    view.setBest(farthest >= 60 ? farthest : 0);
    isPastBest = farthest < 60;
    const seed = (Math.random() * 2 ** 31) | 0;
    setCourse(seed);
    view.lift.begin(FIRST, [0]); // whoever is about to play waits on a chair
    view.reset();
    sim.isPractice = wantsPractice || !isExpert;
    sim.reset(seed);
    loose = null;
    hasJumped = false;
  };

  /** Back to the first screen, with another piste waiting. */
  const goHome = () => {
    board.forgetRun();
    newCourse();
    showBest();
    setState('home');
    view.setShot('home');
  };

  const leaveResults = () => {
    if (state === 'over' && stateTime > 0.6) goHome(); // before, the tap was meant for a trick
  };
  /** Out of a paused run. What was done so far counts, as if it had ended there. */
  const leaveRun = () => {
    if (state !== 'paused') return;
    sound.start();
    view.bigAir = false;
    view.rush = 0;
    wantsPractice = false;
    if (pausedAt === 'run' && !sim.isPractising) {
      const known = shortRuns, deserved = board.qualifies(sim.score, best);
      Object.assign(pose, { alt: 0, speed: 0, turnRate: 0, wobble: 0, prep: 0, trick: Trick.None, grind: false, grounded: true });
      finish();
      shortRuns = known; // leaving is not falling
      if (deserved) return; // stays for the name: the results have their own way out
    }
    wardrobe.save();
    shop.drawPurse();
    goHome();
  };

  const shop = new Shop(wardrobe, {
    wear: (look) => view.skier.wear(look),
    portrait: (kind, look) => view.portrait(kind, look),
    bought() {
      sound.start(); // it may be the first thing that is tapped
      sound.near(6);
    },
  });
  /** The clothes are tried on standing at the start, seen from close up. */
  const openShop = () => {
    leaveResults();
    if (state !== 'home') return;
    view.lift.isPutAway = true;
    view.setShot('dress');
    shop.open();
  };
  const closeShop = () => {
    if (!shop.isOpen) return;
    shop.close();
    view.lift.isPutAway = false;
    view.setShot('home');
  };

  /** Called straight from a tap so iOS accepts the permission request. */
  function start() {
    sound.start();
    const token = ++asking;
    if (wanted === 'tilt' && input.control !== 'tilt') {
      void input.enableTilt().then((result) => {
        if (token !== asking) return; // a second tap already moved on
        if (result === 'ok') input.control = 'tilt';
        else {
          setControl('touch');
          toast(result === 'denied' ? 'Sin permiso para el sensor: usa el dedo' : 'Tu teléfono no tiene sensor: usa el dedo');
        }
        go();
      });
      // If the dialog never answers, the next tap plays with the finger.
      wanted = 'touch';
      return;
    }
    go();
  }

  function go() {
    const fresh = state !== 'home';
    if (state === 'run' || state === 'lift') return;
    if (input.control === 'tilt') wanted = 'tilt';
    showControl();
    if (fresh) newCourse();
    isHelped = shortRuns >= SHORT_RUNS;
    if (isHelped) shortRuns = 0;
    input.begin();
    board.beginRun();
    runGems = 0;
    shownStage = 0;
    pace = 1;
    acc = 0;
    void keepAwake();
    if (view.reducedMotion) {
      view.setShot('run', fresh);
      sound.go();
      setState('run');
      return;
    }
    // Trying again has to be quick: only the drop from the chair.
    view.lift.begin(fresh ? AGAIN : FIRST, [0]);
    view.setShot(fresh ? 'run' : 'lift', fresh);
    hasHummed = fresh;
    hasCheered = false;
    setState('lift');
  }

  /** The skis touch the snow, or the player could not wait: from here on it is a run like any other. */
  function touchDown(isEarly: boolean) {
    if (!hasCheered) sound.go();
    hasCheered = true;
    if (isEarly) {
      const { x, s, alt, sit, face } = pose;
      loose = { x: x - sim.x, s: s - sim.s, alt, sit, face, t: 0 };
    } else land(sim.x, sim.s);
    acc = 0;
    pace = 1;
    view.lift.isHeld = false;
    view.setShot('run');
    setState('run');
  }

  let isInAir = false;
  /** On a chair, or on the way down from one. Whoever starts is already there on the first screens. */
  const isOnLift = () => (shop.isOpen ? false : state === 'count' ? race!.isArriving : state === 'lift' || (state === 'paused' && pausedAt === 'lift')
    || (!view.reducedMotion && (state === 'home' || (state === 'party' && !friends.isOn))));

  /** A puff of snow and a bend of the knees. */
  const land = (x: number, s: number) => {
    view.skier.land();
    view.burst(x, groundY(x, s), s, 20, 3.2, 2.5);
    sound.land();
  };

  function pause() {
    if ((state !== 'run' && state !== 'lift') || race) return; // the others would not wait
    pausedAt = state;
    input.release();
    setState('paused');
    showPicture();
    letSleep();
    sound.suspend();
  }

  function resume() {
    if (state !== 'paused') return;
    sound.start();
    const back = () => {
      input.begin();
      pace = 0;
      setState(pausedAt);
      void keepAwake();
    };
    if (wanted === 'tilt' && input.control !== 'tilt') {
      void input.enableTilt().then((result) => {
        if (result === 'ok') input.control = 'tilt';
        else { setControl('touch'); toast('Sin sensor: usa el dedo'); }
        if (state === 'paused') back();
      });
      return;
    }
    back();
  }

  // --- With friends ----------------------------------------------------------

  const friends = new Friends(view);

  // On a shared screen
  let detail = 0; // steps down taken by a device that cannot keep up
  const tv = new Tv(view, sound, {
    tell: (id, n, v) => lobby.party.tell(id, n, v),
    signal: (to, data) => lobby.party.signal(to, data),
    count(text, isGo) {
      isGo ? sound.go() : sound.tick(false);
      showCount(text, isGo);
    },
    over: (rows) => lobby.screenOver(rows),
    toast: (text) => toast(text),
    detail(level) {
      detail = level;
      view.easeSnow(detail); // the snow goes first
      view.setThin(detail >= 2);
      resize();
    },
  });

  let hasAsked = false;
  /** This phone only steers a skier on the shared screen. */
  const isController = () => lobby.party.kind === 'tv' && !lobby.party.isScreen;
  const lobby = new Lobby(store, {
    prepare() {
      if (!isController()) sound.start();
      if (lobby.party.isScreen || !hasTouch()) return;
      if (wanted !== 'tilt' || input.control === 'tilt' || hasAsked) return;
      hasAsked = true;
      void input.enableTilt().then((result) => {
        if (result === 'ok') { if (wanted === 'tilt') input.control = 'tilt'; }
        else setControl('touch', false);
      });
    },
    show() {
      closeShop(); // a link to a party was opened
      if (state !== 'party') {
        setState('party');
        if (!tv.isOn) view.setShot(friends.isOn ? 'over' : 'home');
      }
    },
    race: startRace,
    arrived(id, place, time) {
      if (!race) return;
      if (id !== race.you) {
        if (state !== 'done') toast(`${friends.nameOf(id)} llegó en ${place}.º lugar`);
        return;
      }
      race.isConfirmed = true;
      race.place = place;
      $('done-title').textContent = place === 1 ? '¡Llegaste primero!' : `¡Llegaste en ${place}.º lugar!`;
      $('done-time').textContent = showTime(time);
    },
    screen(code) {
      document.body.classList.add('tv');
      if (!tv.isOn) sim.clear();
      tv.open(code);
      sound.lead(true);
      sound.start();
      resize();
      view.setShot('home', true);
      void keepAwake();
    },
    screenRace(info, from) {
      document.body.classList.remove('settings', 'leaving');
      tv.begin(info, from);
      $('count').textContent = '';
      document.body.classList.add('racing');
      setState('tv');
      tv.resize();
      if (!sound.isReady && !sound.muted) toast('Haz clic o presiona OK para oír el sonido', 4500);
      void keepAwake();
    },
    pad(info) {
      document.body.classList.remove('settings', 'leaving');
      document.body.classList.add('racing');
      input.release();
      setState('pad');
      pad.begin(info);
      void keepAwake();
    },
    room(players) {
      tv.present(players);
      pad.update();
      if (isController()) sound.suspend(); // the TV does the talking
      if (lobby.party.kind === 'tv') void keepAwake(); // nobody touches it while waiting for the rest
    },
    steer: (id, steer, taps) => tv.steer(id, steer, taps),
    tell: (n, v) => pad.hear(n, v),
    signal(id, data) { id === null ? pad.link.hear(data) : tv.hear(id, data); },
    say: (id, emote) => tv.say(id, emote),
    rejoined() { if (race && state === 'done' && !race.isConfirmed) lobby.party.finish(); },
    stop() {
      if (state === 'tv' || state === 'pad') {
        pad.end();
        tv.pause(false);
        input.release();
        document.body.classList.remove('racing', 'leaving');
        toastEl.classList.remove('on');
        setState('party');
        if (!tv.isOn) letSleep();
        return;
      }
      if (!race) return;
      race = null;
      wardrobe.save();
      shop.drawPurse();
      if (state !== 'done') { // caught halfway: just standing there
        sim.recover(Math.max(0.1, sim.s));
        view.skier.reset();
      }
      acc = 0;
      view.fade.value = 0;
      view.bigAir = false;
      view.rush = 0;
      input.release();
      letSleep();
      clearTimeout(toastTimer);
      toastEl.classList.remove('on');
      document.body.classList.remove('racing', 'leaving');
      shownScore = shownDistance = shownCombo = -1;
      view.setShot('over');
    },
    leave() {
      this.stop();
      friends.end();
      pad.end();
      pad.update();
      if (tv.isOn) {
        tv.close();
        sound.lead(false);
        view.easeSnow(rhythm.quality.snow);
        view.setThin(rhythm.quality.isThin);
        resize();
      }
      letSleep();
      view.skier.wear(wardrobe.look());
      openSettings(false);
      goHome();
    },
    isRacing: () => race !== null || state === 'tv' || state === 'pad',
    savouring: () => (state === 'pad' ? 1600 : state === 'tv' ? 1200 : state === 'done' ? Math.max(0, 2.4 - stateTime) * 1000 : 0),
    toast,
    sound(what) { what === 'emote' ? sound.taunt() : sound.join(); },
  }, friends);
  const pad = new Pad(input, lobby.party, {
    time: showTime,
    buzz(pattern) { if (!view.reducedMotion && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(pattern); },
    go: () => input.begin(true),
    back: () => lobby.backToPad(),
  });

  function startRace(info: Race, you: number, from: { s: number; finished: boolean } | null) {
    document.body.classList.remove('settings', 'leaving');
    runGems = 0;
    race = { info, you, nextMove: 0, counted: 9, isConfirmed: false, place: 0, isArriving: false };
    // Whoever comes in late, or comes back, is already at the start line.
    race.isArriving = !from && !view.reducedMotion && info.startsAt - Date.now() > ENOUGH * 1000;
    isPastBest = true;
    sim.goal = info.length;
    view.setGoal(info.length);
    view.setBest(0);
    setCourse(info.seed);
    view.lift.begin(TOGETHER, race.isArriving ? info.racers.map(({ id }) => startX(info.racers, id)) : []);
    view.reset(); // no trees where they come down
    sim.isPractice = false;
    sim.reset(info.seed);
    helpUntil = 0;
    fellAt = -1e9;
    view.skier.wear(LOOKS[you]);
    friends.begin(info.racers, you, info.length);
    if (from && from.s > 1) sim.skipTo(Math.min(from.s, info.length + 1));
    else sim.x = sim.px = startX(info.racers, you);
    loose = null;
    friends.isArriving = race.isArriving;
    if (race.isArriving) sound.lift();
    acc = 0;
    pace = 1;
    slow = 1;
    shownStage = 0;
    shownScore = shownDistance = shownCombo = -1;
    clearTimeout(toastTimer);
    toastEl.classList.remove('on');
    document.body.classList.add('racing');
    $('count').textContent = '';
    $('done-title').textContent = '¡Llegaste!';
    $('done-time').textContent = '';
    view.setShot(race.isArriving ? 'lift' : 'run', true);
    input.begin();
    setState('count');
    friends.resize();
    void keepAwake();
    if (from?.finished) arrive();
    // Before moving, for the others to see right away what this one comes on.
    if (!from) lobby.party.move([0, rounded(sim.x), 0, 0, 0, Doing.Ride, isOnBoard ? ON_BOARD : 0]);
  }

  /** Over the line: brakes and waits for the rest. */
  function arrive() {
    if (!race) return;
    lobby.party.finish();
    lobby.keep(sim.s, true);
    lobby.openTray(false);
    sim.brake(race.info.length + parking(race.you).s);
    document.body.classList.remove('leaving');
    input.release();
    view.bigAir = false;
    view.cheer(1);
    sound.record();
    clearTimeout(toastTimer);
    toastEl.classList.remove('on');
    setState('done');
  }

  /** Steers to a place of its own beside the others, and stops across the slope. */
  const steerHome = () => {
    if (!race) return 0;
    const { off, s } = parking(race.you), goal = race.info.length + s;
    if (sim.speed < 5) return off > 0 ? -1 : 1;
    const x = centerX(goal) + off, left = Math.max(6, goal - sim.s);
    return clamp(Math.atan((x - sim.x) / left * 1.5) / 0.86, -1, 1);
  };

  /** Up again after a crash, sliding over to where nothing is in the way. */
  function rise() {
    const { x, z } = view.skier.group.position;
    fall.x = x;
    fall.s = z;
    sim.recover(clamp(z, sim.s, Math.min(sim.s + 8, race ? race.info.length - 2 : Infinity)));
    view.hit = null;
    view.skier.reset();
    view.setShot('run');
    acc = 0;
    setState('rise');
  }

  const rounded = (v: number, places = 100) => Math.round(v * places) / places;
  /** Tells the others, ten times a second. */
  function tellFriends(now: number) {
    if (!race || state === 'count' || now < race.nextMove) return;
    // Even steps, whatever the frame rate. Standing still at the finish needs little.
    const every = state === 'done' && sim.speed < 0.5 ? 900 : 100;
    race.nextMove = now - race.nextMove > every ? now + every : race.nextMove + every;
    let doing: number = Doing.Ride, progress = isOnBoard ? ON_BOARD : 0;
    if (state === 'crash') { doing = fall.code; progress = Math.min(1, stateTime / TUMBLE_TIME); }
    else if (state === 'rise') { doing = Doing.Up; progress = Math.min(1, stateTime / RISE_TIME); }
    else if (pose.trick >= 0) { doing = Doing.Trick + pose.trick + (pose.trickDir < 0 ? 6 : 0); progress = Math.min(1, pose.trickP); }
    else if (!pose.grounded) doing = Doing.Air;
    else if (state === 'done') doing = Doing.Done;
    else if (pose.grind) progress = isOnBoard ? 1 - ON_BOARD : 1; // riding, but on a rail
    else if (pose.wobble > 0) { doing = Doing.Wobble; progress = pose.wobble; }
    const p: Position = [
      rounded(clamp(pose.s, 0, 1499)), rounded(pose.x), rounded(clamp(pose.alt, -99, 99)), rounded(pose.heading, 1000),
      rounded(state === 'crash' ? 0 : pose.speed), doing, rounded(progress),
    ];
    lobby.party.move(p);
    lobby.keep(Math.max(0, sim.s), state === 'done');
  }

  const askToLeave = (open: boolean) => {
    if (open && !race && state !== 'tv' && state !== 'pad') return;
    document.body.classList.toggle('leaving', open);
    $('leaving-text').textContent = tv.isOn ? 'La carrera está en pausa.' : 'La carrera sigue mientras lo piensas.';
    if (tv.isOn) {
      tv.pause(open);
      if (open) $('stay').focus();
    }
    if (open) input.release();
  };

  async function keepAwake() {
    // Tilting never touches the screen, so without this the phone would dim mid-run.
    try { wakeLock = wakeLock ?? await (navigator as any).wakeLock?.request('screen') ?? null; } catch { wakeLock = null; }
  }

  function letSleep() {
    void wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  input.onTiltSilent = () => {
    setControl('touch', false);
    toast('El sensor no responde: usa el dedo');
  };
  input.onFinger = (x, y, steer) => {
    const show = x >= 0 && (state === 'run' || (state === 'lift' && !race));
    puck.style.opacity = show ? '1' : '0';
    if (!show) return;
    puck.style.transform = `translate(${x}px, ${y}px)`;
    knob.style.transform = `translateX(${steer * 32}px)`;
  };

  const doTrick = () => {
    if (state === 'pad') { pad.tap(); return; }
    if (state === 'lift') { touchDown(true); return; } // and that is all this tap does
    if (state !== 'run') return;
    sim.tap(input.steer);
    if (sim.s > PRACTICE.jump) hasJumped = true;
    if (!knowsTricks) { knowsTricks = true; store.set('tricks', '1'); }
  };
  input.onTap = doTrick;
  let knowsTricks = store.get('tricks') === '1';

  $('play').addEventListener('click', start);
  $('resume').addEventListener('click', resume);
  $('pause').addEventListener('click', pause);
  $('over').addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.control, [data-keep]')) return;
    // While the player is putting a name in, only the button starts again.
    if (board.isEntering && !target.closest('#again')) return;
    // A tap meant for a trick can land here just after a crash.
    if (stateTime < 0.35) return;
    start();
  });
  // Impatient players can skip the tumble.
  const skipTumble = () => {
    if (race || state !== 'crash' || stateTime < SKIP_AFTER || sim.isPractising) return;
    const deserved = board.qualifies(sim.score, best); // do not throw away a place in the top 5
    finish();
    if (!deserved) start();
  };
  // As the finger leaves: the same touch must not count as a trick in the new run.
  $('surface').addEventListener('pointerup', skipTumble);
  document.addEventListener('click', () => { if (tv.isOn) sound.start(); });
  // The page cannot choose where the sound comes out, so it helps to find out before racing.
  $('tv-sound').addEventListener('click', () => {
    if (sound.muted) $('mute').click();
    sound.test();
    toast('Si no se oye en la tele, elígela como salida de sonido en este aparato', 6500);
  });
  // Keep Space for tricks after clicking these with a mouse.
  for (const id of ['mute', 'pause', 'resume', 'pause-home', 'over-home']) $(id).addEventListener('click', (e) => (e.currentTarget as HTMLElement).blur());
  for (const [id, open] of [['exit', true], ['stay', false]] as const) {
    $(id).addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); askToLeave(open); });
  }
  $('quit').addEventListener('click', () => lobby.leave());
  for (const id of ['home-shop', 'over-shop']) $(id).addEventListener('click', openShop);
  $('shop-close').addEventListener('click', closeShop);
  $('over-home').addEventListener('click', leaveResults);
  $('pause-home').addEventListener('click', leaveRun);
  offerInstall($('install'), $('install-go'), $('install-how'));
  $('gear').addEventListener('click', () => openSettings(true));
  $('settings-close').addEventListener('click', () => openSettings(false));
  $('practise').addEventListener('click', () => {
    openSettings(false);
    wantsPractice = true;
    newCourse();
    start();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-gear]')) {
    b.addEventListener('click', () => {
      isOnBoard = b.dataset.gear === 'board';
      store.set('gear', isOnBoard ? 'board' : 'skis');
      showGear();
      b.blur(); // Space is for starting
    });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-snow]')) {
    b.addEventListener('click', () => {
      isSnowing = b.dataset.snow === 'on';
      store.set('snow', isSnowing ? '1' : '0');
      showSnow();
    });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-sound]')) {
    b.addEventListener('click', () => { if ((b.dataset.sound === 'off') !== sound.muted) $('mute').click(); });
  }
  $('mute').addEventListener('click', () => {
    sound.setMuted(!sound.muted);
    store.set('mute', sound.muted ? '1' : '0');
    sound.start();
    showMute();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-control]')) {
    b.addEventListener('click', () => {
      asking++;
      setControl(b.dataset.control as Control);
    });
  }

  /** The remote of a TV has arrows and OK: the arrows go from one button to the next. */
  const roam = (e: KeyboardEvent) => {
    const way = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.code || e.key];
    const isBack = e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 461 || e.keyCode === 10009;
    if (isBack && (state !== 'home' || shop.isOpen)) {
      if (shop.isOpen) closeShop();
      else if (isInSettings()) openSettings(false);
      else if (state === 'party') $(tv.isOn ? 'tv-leave' : 'choose-back').click();
      else askToLeave(!document.body.classList.contains('leaving'));
      return true;
    }
    if (!way || e.repeat || lobby.isTyping || (state !== 'home' && state !== 'party' && !document.body.classList.contains('leaving'))) return false;
    const inside = document.body.classList.contains('leaving') ? '#leaving button' : isInSettings() ? '#settings button' : shop.isOpen ? '#shop button' : board.isOpen ? '#board button' : 'button';
    const all = [...document.querySelectorAll<HTMLButtonElement>(inside)].filter((b) => {
      const sheet = b.closest('.sheet'); // one that is fading out still looks visible
      return !b.disabled && b.offsetParent && getComputedStyle(b).visibility === 'visible' &&
        (!sheet || (state === 'home' && !isInSettings() && !shop.isOpen ? sheet.id === 'home' : getComputedStyle(sheet).pointerEvents === 'auto'));
    });
    if (!all.length) return false;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[at < 0 ? Math.max(0, all.findIndex((b) => b.classList.contains('go') || b.classList.contains('card'))) : (at + way + all.length) % all.length].focus();
    return true;
  };

  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (isInSettings()) {
      if (roam(e)) { e.preventDefault(); return; }
      if (e.code === 'Escape' || e.code === 'KeyP') openSettings(false);
      else if (e.code === 'KeyM') $('mute').click();
      return;
    }
    if (shop.isOpen) {
      if (roam(e)) e.preventDefault();
      else if (e.code === 'Escape') closeShop();
      else if (e.code === 'KeyM') $('mute').click();
      return;
    }
    if (state === 'party' || state === 'tv' || state === 'pad' || race) {
      if (tv.isOn) sound.start(); // after a reload nothing sounds until somebody presses something
      if (roam(e)) { e.preventDefault(); return; }
      if (lobby.key(e)) { e.preventDefault(); return; }
      if ((race || state === 'tv' || state === 'pad') && (e.code === 'KeyP' || e.code === 'Escape')) { askToLeave(!document.body.classList.contains('leaving')); return; }
    } else if (state !== 'run' && (board.key(e) || (state === 'home' && !hasTouch() && roam(e)))) { e.preventDefault(); return; }
    if (state === 'lift' && !['KeyM', 'KeyP', 'Escape'].includes(e.code) && !e.key.startsWith('Shift')) {
      if (e.code === 'Space' || e.code === 'Enter') e.preventDefault();
      touchDown(true);
      return;
    }
    if (state === 'run' && ['Space', 'ArrowUp', 'KeyW'].includes(e.code)) {
      e.preventDefault();
      doTrick();
    } else if (e.code === 'KeyM') $('mute').click();
    else if (e.code === 'KeyP' || e.code === 'Escape') state === 'run' || state === 'lift' ? pause() : resume();
    else if (e.code === 'Space' || e.code === 'Enter') {
      if (document.activeElement instanceof HTMLButtonElement && document.activeElement.offsetParent && state !== 'crash') return;
      e.preventDefault();
      if (state === 'home' || state === 'over') start();
      else if (state === 'crash') skipTumble();
      else if (state === 'paused') resume();
    }
  });

  document.addEventListener('visibilitychange', () => {
    showPicture();
    toHold = 8; // the phone may be saving energy now
    if (document.hidden) {
      wardrobe.save(); // the page may never come back
      pause();
      if (race || state === 'pad') input.release();
      tv.pause(true);
      sound.suspend();
      wakeLock = null; // the browser drops it by itself
    } else if (state !== 'paused') {
      if (!isController()) sound.resumeIfStarted();
      if (!document.body.classList.contains('leaving')) tv.pause(false);
      if (state === 'pad') input.begin();
      if (tv.isOn || state === 'pad') void keepAwake();
      if (race) {
        if (state === 'run') input.begin(); // probably held differently now
        void keepAwake();
      }
    }
  });

  // Nothing on this page scrolls, zooms or opens a context menu.
  document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  for (const name of ['gesturestart', 'contextmenu', 'dblclick', 'selectstart']) {
    document.addEventListener(name, (e) => e.preventDefault());
  }

  // --- Frame loop ------------------------------------------------------------

  const rhythm = new Pace(({ snow, isThin }) => {
    view.easeSnow(snow);
    view.setThin(isThin);
    resize();
  });
  const resize = () => {
    isBlank = true;
    // The page itself, and not the window: installed on an iPhone they have not always been the same height.
    const { clientWidth: w, clientHeight: h } = document.body;
    // A TV gets about as many pixels as Full HD has, and fewer if it is slow.
    const most = tv.isOn ? Math.sqrt((2.2e6 * [1, 0.62, 0.62, 0.42, 0.42, 0.28][detail]) / (w * h)) : Infinity;
    view.resize(w, h, Math.min(window.devicePixelRatio || 1, rhythm.quality.ratio, most));
    friends.resize();
    tv.resize();
  };
  window.addEventListener('resize', resize);

  let last = performance.now();
  let acc = 0;
  let slow = 1; // a touch of slow motion for tricks in big air
  let toHold = 0, drawn = 0; // pictures left out to watch the screen go by itself, and those already shown
  let nextHud = 0;

  const tint = new Color(), white = new Color(1, 1, 1);
  const hud = (now: number) => {
    // Ten times a second is as fast as a number can be read, and writing on the page is not free.
    const isDue = now >= nextHud;
    if (isDue) nextHud = now + 95;
    if (isDue && race) {
      const place = race.place || friends.placeOf(sim.s);
      if (place !== shownScore) scoreEl.textContent = `${(shownScore = place)}.º`;
    } else if (isDue && state !== 'party' && sim.score !== shownScore) scoreEl.textContent = number.format((shownScore = sim.score));
    const metres = Math.floor(race ? Math.min(sim.s, race.info.length) : sim.s);
    if (isDue && metres !== shownDistance && state !== 'party') distanceEl.textContent = `${(shownDistance = metres)} m`;
    if (runGems !== shownGems) {
      shownGems = runGems;
      gemsEl.hidden = !runGems;
      gemsEl.lastElementChild!.textContent = String(runGems);
    }
    if (sim.combo !== shownCombo) {
      shownCombo = sim.combo;
      comboEl.classList.toggle('on', sim.combo > 1 && !race);
      if (sim.combo > 1) comboN.textContent = `×${sim.multiplier}`;
    }
    if (sim.combo > 1) comboBar.style.transform = `scaleX(${sim.comboLeft.toFixed(2)})`;
    if (view.stage !== shownStage && state === 'run') {
      shownStage = view.stage;
      stageEl.textContent = PALETTES[view.stage % PALETTES.length].name;
      stageEl.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], 2600);
    }
    if (isDue) tintAll();
  };

  /** The interface takes its colours from the hour of the day. */
  const tintAll = () => {
    const ink = `#${view.palette.ink.getHexString()}`;
    if (ink !== shownInk) {
      shownInk = ink;
      const root = document.documentElement.style;
      root.setProperty('--ink', ink);
      root.setProperty('--halo', `#${view.palette.mist.getHexString()}99`);
      // Panels keep a light background in every palette, tinted by the snow.
      root.setProperty('--snow', `#${tint.copy(view.palette.snowLit).lerp(white, 0.7).getHexString()}f2`);
    }
    const top = `#${view.topColor(tint).getHexString()}`;
    if (top !== shownTop) {
      shownTop = top;
      themeColor.content = top;
      document.documentElement.style.setProperty('--lid', top);
    }
  };

  /** Shows what to do next to whoever is learning, or has just fallen twice in a row. */
  const teach = (dt: number) => {
    const isGoing = state === 'run' || state === 'rise';
    const turn = `${input.control === 'tilt' ? 'Inclina' : hasTouch() ? 'Desliza' : 'Usa las teclas'} para girar`;
    const jump = hasTouch() ? 'Toca para saltar' : 'Espacio para saltar';
    guide.by = input.control === 'tilt' ? 'tilt' : hasTouch() ? 'touch' : 'keys';
    const isShown = isGoing && (race ? performance.now() / 1000 < helpUntil : isHelped && sim.s < SHOWN_FOR && !sim.isPractising);
    view.way = isShown || (isGoing && sim.isPractising && sim.s < PRACTICE.jump) ? (s) => sim.safeX(s) : null;
    if (isShown) guide.show('turn', 'Sigue las flechas', dt);
    else if (race) {
      if (isFirstRace && (state === 'count' || (isGoing && sim.time < 2.5))) guide.show('turn', turn, dt);
      else if (isFirstRace && isGoing && sim.time < 5) guide.show('jump', jump, dt);
      else guide.hide();
      if (isFirstRace && sim.time > 5) { isFirstRace = false; store.set('raced', '1'); }
    } else if (sim.isPractising && (isGoing || state === 'lift' || state === 'crash')) {
      if (sim.s < PRACTICE.jump) guide.show('turn', turn, dt);
      else if (!hasJumped) guide.show('jump', jump, dt);
      else guide.hide();
    } else guide.hide();
    if (state === 'run' && sim.isPractice && !sim.isPractising) {
      sim.isPractice = wantsPractice = false;
      isExpert = true;
      store.set('practised', '1');
      view.cheer(1);
      sound.near(4);
      pop('¡Listo, a bajar!', true);
    }
  };

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const passed = now - last, real = rhythm.even(passed);
    last = now;
    stateTime += real;

    if (state === 'pad') {
      pad.tick();
      pad.draw();
      return;
    }
    if (tv.isOn) {
      tv.tick(real);
      tintAll();
      return;
    }

    // Nothing moves on a paused picture, so it is not drawn again: that saves battery, and shows
    // how fast the screen goes. At the start that takes a tenth of a second.
    if (++drawn === 20) toHold = 8;
    if (state !== 'home') toHold = 0;
    if (!isBlank && (toHold > 0 || (state === 'paused' && now > showUntil))) {
      toHold--;
      rhythm.rest(passed);
      if (!isBlank) return;
    }
    isBlank = false;
    if (state === 'run') rhythm.work(passed);
    else rhythm.forget();

    if (state === 'lift') {
      input.update(real); // what is held or tilted now counts from the first moment
      const { lift } = view;
      lift.t += real;
      if (!hasHummed && (sound.isReady || lift.t > 0.6)) { hasHummed = true; sound.lift(); }
      if (!hasCheered && lift.t >= lift.touch - TUNE) { hasCheered = true; sound.go(); }
      if (lift.t > 1.15) view.setShot('run');
      if (lift.t >= lift.touch) touchDown(false);
    }

    let dt = real;
    if (state === 'run') {
      input.update(real);
      pace = Math.min(1, pace + real / 0.55);
      view.bigAir = sim.big && !sim.grounded && sim.trick >= 0;
      // Not in a race: it would cost time.
      slow += ((view.bigAir && !view.reducedMotion && !race ? 0.8 : 1) - slow) * (1 - Math.exp(-9 * real));
      dt = real * pace * slow;
      if (sim.trick === Trick.Tornado) view.glitter();
      view.rush = sim.rush;
      if (!isPastBest && sim.s > farthest) {
        isPastBest = true;
        view.cheer(1);
        pop('¡Más lejos que nunca!', true);
      }
      // One hint, on the first run only, once the player has settled in.
      if (!knowsTricks && !sim.isPractice && !guide.isOn && sim.time > 3.6 && !toastEl.classList.contains('on')) {
        knowsTricks = true;
        store.set('tricks', '1');
        toast(hasTouch() ? 'Toca la pantalla para hacer un truco' : 'Espacio para hacer un truco');
      }
      acc += dt;
      while (acc >= STEP && !sim.crashed) {
        sim.step(input.steer);
        acc -= STEP;
      }
      if (race) {
        view.fade.value = sim.shield > 0 && Math.sin(now * 0.03) > 0 ? 0.6 : 0;
        if (state === 'run' && sim.s >= race.info.length) arrive();
      }
    } else if (state === 'paused') {
      dt = 0;
    } else if (state === 'crash') {
      if (!view.reducedMotion && stateTime < 0.32) dt = real * 0.28;
      if (stateTime > TUMBLE_TIME) race || sim.isPractising ? rise() : finish();
    } else if (state === 'count' && race) {
      const left = (race.info.startsAt - Date.now()) / 1000, count = Math.ceil(left);
      if (count < race.counted) {
        race.counted = count;
        const isGo = count <= 0;
        const text = isGo ? '¡Ya!' : count <= 3 ? String(count) : '';
        if (text && left > -1) {
          isGo ? sound.go() : sound.tick(false);
          showCount(text, isGo);
        } else $('count').textContent = '';
      }
      view.lift.t = view.lift.touch - left;
      if (left < 1.1) view.setShot('run');
      if (left <= 0) {
        // The run goes on from the very moment and speed at which they cross the line.
        if (race.isArriving && isInAir) land(sim.x, 0);
        view.lift.isHeld = isInAir = false;
        acc = Math.min(0.1, -left);
        input.begin(true);
        setState('run');
      }
    } else if (state === 'rise') {
      input.update(real);
      view.fade.value = Math.sin(now * 0.03) > 0 ? 0.6 : 0;
      if (stateTime > RISE_TIME) setState('run');
    } else if (state === 'done' && race) {
      view.rush = 0;
      acc += dt;
      while (acc >= STEP) {
        sim.step(steerHome());
        acc -= STEP;
      }
      if (sim.speed < 3) view.setShot('over');
      const waiting = lobby.waitingFor();
      if ($('done-wait').textContent !== waiting) $('done-wait').textContent = waiting;
    }

    if (state !== 'crash' && state !== 'over') {
      const t = sim.crashed ? 1 : Math.min(1, acc / STEP);
      pose.x = sim.px + (sim.x - sim.px) * t;
      pose.s = sim.ps + (sim.s - sim.ps) * t;
      pose.alt = sim.palt + (sim.alt - sim.palt) * t;
      pose.heading = sim.pheading + (sim.heading - sim.pheading) * t;
      pose.turnRate = sim.turnRate;
      pose.speed = state === 'home' || state === 'party' || state === 'count' ? 0 : sim.speed;
      pose.vy = sim.vy;
      pose.grounded = sim.grounded;
      pose.steer = input.steer;
      pose.prep = sim.prep;
      pose.wobble = sim.wobble;
      pose.trick = sim.trick;
      pose.trickP = sim.trick >= 0 ? Math.max(0, sim.trickT - STEP * (1 - t)) / sim.trickLen : 0;
      pose.trickDir = sim.trickDir;
      pose.grind = sim.riding !== null;
      pose.sit = pose.face = pose.tip = 0;
      pose.size = 1;
    }
    if (shop.isOpen) {
      // Turns from side to side, facing whoever is watching.
      pose.face = Math.atan2(view.viewDir.x, view.viewDir.z) + (view.reducedMotion ? 0.3 : Math.sin(stateTime * 0.9) * 0.85);
    }
    if (loose) {
      const t = Math.min(1, (loose.t += dt) / HURRY), left = (1 - t) * (1 - t);
      pose.x += loose.x * left;
      pose.s += loose.s * left;
      pose.alt += loose.alt * (1 - t * t);
      pose.sit = loose.sit * Math.max(0, 1 - 2.5 * t);
      pose.face = loose.face * left;
      pose.grounded = false;
      if (t === 1) {
        loose = null;
        pose.grounded = sim.grounded;
        land(pose.x, pose.s);
      }
    } else if (isOnLift()) {
      view.lift.carry(race ? race.info.racers.findIndex(({ id }) => id === race!.you) : 0, pose);
      if (race && isInAir && pose.grounded) land(pose.x, pose.s);
      isInAir = !pose.grounded;
    }
    if (state === 'rise') {
      const t = Math.min(1, stateTime / RISE_TIME), ease = t * t * (3 - 2 * t);
      pose.x = fall.x + (sim.x - fall.x) * ease;
      pose.s = fall.s + (sim.s - fall.s) * ease;
      pose.heading = sim.heading * ease;
      pose.speed = 3 + 4 * ease;
    }
    teach(real);
    if (friends.isOn) {
      friends.update(dt, pose);
      tellFriends(now);
    }
    if (pose.grind && dt > 0 && sim.riding && state === 'run') view.scrape(pose, groundY(pose.x, pose.s) + pose.alt, sim.riding.kind === Kind.Rail, dt);
    view.render(dt, real, pose, sim.inPowder, sim.s);
    if (friends.isOn) friends.place(pose);
    hud(now);
    const riding = state === 'run' || (state === 'done' && sim.speed > 1);
    sound.ride(
      riding ? Math.min(1, sim.speed / 23) : 0.15,
      riding ? Math.min(1, Math.abs(sim.turnRate) * 0.2 + Math.abs(sim.heading) * 0.6 + (sim.inPowder ? 0.5 : 0)) : 0,
      !riding || (sim.grounded && !sim.riding), !riding,
      state === 'run' && sim.riding ? (sim.riding.kind === Kind.Rail ? 'metal' : 'wood') : '',
    );
  };

  resize();
  newCourse();
  view.setShot('home', true);
  showControl();
  showBest();
  showMute();
  showSnow();
  showGear();
  lobby.readLink();
  if (import.meta.env.DEV) {
    (window as any).__ladera = { tv, pad, friends, lobby, sim, view, input, sound, cruiseSpeed, centerX, centerSlope, get state() { return state; }, get wanted() { return wanted; } };
  }
  requestAnimationFrame(frame);
  view.warmUp();
}

boot();

// Keeps a copy to play without internet. After loading, so as not to compete with the game itself.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('No copy for playing offline', error));
  });
}
