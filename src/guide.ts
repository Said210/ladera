// Shows how to play while playing: a faint finger that drags from side to side, a phone that
// tilts or some keys, with a few words. It never stops the run nor takes a touch.
import type { Control } from './input';

export type Move = 'turn' | 'jump';

const SWEEP = 1.9; // seconds from one side to the other and back

export class Guide {
  private box = document.getElementById('guide')!;
  private words = this.box.querySelector('p')!;
  isOn = false;
  private t = 0;

  /** What to do it with. */
  set by(what: Control | 'keys') { if (this.box.dataset.by !== what) this.box.dataset.by = what; }

  show(move: Move, text: string, dt: number) {
    if (!this.isOn || this.box.dataset.move !== move) {
      this.isOn = true;
      this.t = 0;
      this.box.dataset.move = move;
      this.box.classList.add('on');
    }
    if (this.words.textContent !== text) this.words.textContent = text;
    this.t += dt;
    // Rests for a moment on each side, as a thumb does.
    const wave = Math.sin((this.t / SWEEP) * 2 * Math.PI), lean = Math.sign(wave) * Math.abs(wave) ** 0.6;
    this.box.style.setProperty('--w', lean.toFixed(3));
    const side = String(Math.sign(Math.round(lean * 1.4)));
    if (this.box.dataset.side !== side) this.box.dataset.side = side;
  }

  hide() {
    if (!this.isOn) return;
    this.isOn = false;
    this.box.classList.remove('on');
  }
}
