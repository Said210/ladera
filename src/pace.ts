// How smoothly a phone keeps up. It learns how often the screen shows a new picture, spaces the
// movement evenly over that, and gives up detail only when pictures really arrive late.
//
// An iPhone saving energy shows 30 pictures a second whatever the game does. Taking that for
// a phone that cannot keep up would cost detail and gain nothing.

export interface Quality { snow: number; ratio: number; isThin: boolean }
/** What goes at each step: snow in the air, sharpness, and in the end part of the forest. */
const STEPS: Quality[] = [
  { snow: 0, ratio: 2, isThin: false },
  { snow: 1, ratio: 1.7, isThin: false },
  { snow: 1, ratio: 1.45, isThin: false },
  { snow: 2, ratio: 1.45, isThin: true },
  { snow: 2, ratio: 1.2, isThin: true },
  { snow: 2, ratio: 1, isThin: true },
];
const SAVING = 28; // ms between pictures from which the screen is taking it easy
const WINDOW = 1600; // ms of pictures looked at before deciding anything
const LONGEST = 100; // ms: after more than this the game waits instead of jumping ahead

export class Pace {
  private level = 0;
  /** Milliseconds between two pictures when there is nothing to draw. 0: not known yet. */
  private rhythm = 0;
  private drift = 0;
  private resting: number[] = [];
  private busy: number[] = [];
  private spent = 0;
  private stuck = 0;

  constructor(private apply: (quality: Quality) => void) {}

  get quality() { return STEPS[this.level]; }

  /**
   * Seconds to move on for this picture. Clocks tremble by a few milliseconds that the screen
   * does not have, and at 30 pictures a second that shows. What is rounded off is not lost.
   */
  even(ms: number) {
    const beat = this.rhythm && Math.max(1, Math.round(ms / this.rhythm)) * this.rhythm;
    if (!beat || ms > LONGEST || Math.abs(ms - beat) > this.rhythm * 0.3) {
      this.drift = 0;
      return Math.min(LONGEST, Math.max(0, ms)) / 1000;
    }
    this.drift += ms - beat;
    const back = this.drift * 0.1;
    this.drift -= back;
    return (beat + back) / 1000;
  }

  /** A moment in which nothing was drawn: this is how fast the screen itself goes. */
  rest(ms: number) {
    this.forget();
    this.resting.push(ms);
    if (this.resting.length < 7) return;
    // The first one still pays for the last picture, and one alone may be off.
    const [, rhythm] = this.resting.slice(1).sort((a, b) => a - b);
    this.resting.length = 0;
    this.follow(rhythm);
  }

  /** A picture that was drawn during a run. */
  work(ms: number) {
    this.resting.length = 0;
    if (ms > 250) return; // back from somewhere else
    this.busy.push(ms);
    this.spent += ms;
    if (this.spent < WINDOW) return;
    const { busy } = this, usual = [...busy].sort((a, b) => a - b)[busy.length >> 1];
    const late = busy.filter((it) => it > (this.rhythm || 16.7) * 1.35).length / busy.length;
    const isSteady = busy.filter((it) => Math.abs(it - usual) < usual * 0.12).length > busy.length * 0.9;
    this.forget();
    if (late < 0.2) { this.stuck = 0; return; }
    // Saving energy may start in the middle of a run: late but perfectly regular, and less detail does not help.
    this.stuck = isSteady && usual > SAVING && usual < 36 ? this.stuck + 1 : 0;
    if (this.stuck > 2) this.follow(usual);
    else this.go(this.level + 1);
  }

  forget() { this.busy.length = this.spent = 0; }

  private follow(rhythm: number) {
    const wasSaving = this.rhythm > SAVING, isSaving = rhythm > SAVING, isNew = !this.rhythm || wasSaving !== isSaving;
    this.rhythm = rhythm;
    this.stuck = 0;
    // The chip is slower too when it saves energy, so it starts a step down.
    if (isNew || this.level === 0) this.go(isSaving ? 1 : isNew && wasSaving ? 0 : this.level);
  }

  private go(level: number) {
    const next = Math.min(level, STEPS.length - 1);
    if (next === this.level) return;
    this.level = next;
    this.apply(this.quality);
  }
}
