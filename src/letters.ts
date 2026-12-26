import { LETTERS } from './scores';

/** Four letters picked one by one, with their own keys: no system keyboard over the game. */
export class Letters {
  /** Shows what is there but takes no input. */
  locked = false;
  onChange: (() => void) | null = null;
  private cursor = 0;
  private slots: HTMLButtonElement[] = [];

  /** An empty string is a slot still to be filled. */
  constructor(slots: HTMLElement, keys: HTMLElement, private alphabet: string, private letters: string[], private isReady = () => true) {
    const button = (text: string, onClick: () => void) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = text;
      el.addEventListener('click', onClick);
      return el;
    };
    this.slots = letters.map((_, i) => button('', () => { if (this.isReady()) this.moveTo(i); }));
    slots.append(...this.slots);
    // Letters that cannot be used stay in sight, so every key is where the thumb expects it.
    keys.append(...[...LETTERS].map((letter) => {
      const key = button(letter, () => this.type(letter));
      key.disabled = !alphabet.includes(letter);
      return key;
    }));
    this.draw();
  }

  get value() { return this.letters.join(''); }
  set value(text: string) {
    this.letters = this.letters.map((_, i) => text[i] ?? '');
    this.moveTo(0);
  }

  moveTo(slot: number) {
    this.cursor = Math.max(0, Math.min(this.letters.length - 1, slot));
    this.draw();
  }

  /** Physical keyboard. Returns true when the key was used. */
  key(e: KeyboardEvent): boolean {
    const letter = e.key.toLocaleUpperCase('es-MX');
    if (letter.length === 1 && this.alphabet.includes(letter)) this.type(letter);
    else if (e.key === 'Backspace' || e.key === 'ArrowLeft') this.moveTo(this.cursor - 1);
    else if (e.key === 'ArrowRight') this.moveTo(this.cursor + 1);
    else return false;
    return true;
  }

  private type(letter: string) {
    if (this.locked || !this.isReady()) return;
    this.letters[this.cursor] = letter;
    this.moveTo(this.cursor + 1);
    this.onChange?.();
  }

  draw() {
    this.slots.forEach((slot, i) => {
      slot.textContent = this.letters[i];
      slot.setAttribute('aria-label', `Letra ${i + 1}: ${this.letters[i] || 'falta'}`);
      slot.setAttribute('aria-pressed', String(i === this.cursor && !this.locked));
    });
  }
}
