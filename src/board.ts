import { Letters } from './letters';
import { LETTERS, TOP, isName, isUuid, loadTop, openRun, saveScore, type Row } from './scores';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const number = new Intl.NumberFormat('es-MX');

interface Memory { get(key: string): string | null; set(key: string, value: string): void }

export function newUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const hex = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

/** The shared top 5: the table, and the four-letter name after a run that enters it. */
export class Board {
  /** null until the server has answered properly at least once. */
  private top: Row[] | null = null;
  private loadedAt = -1e9;
  private run: Promise<string | null> = Promise.resolve(null);
  private ticket = 0; // changes with every run, so late answers are ignored
  private entry: { run: string; score: number; distance: number } | null = null;
  private letters: Letters;
  /** Tells this device apart from others. Random, and only ever sent when saving a score. */
  private player: string;
  private saving = false;
  private openedAt = 0;

  constructor(private memory: Memory) {
    const saved = memory.get('name');
    this.letters = new Letters($('slots'), $('keys'), LETTERS, [...(isName(saved) ? saved : 'AAAA')], () => this.ready);
    const known = memory.get('player');
    this.player = isUuid(known) ? known : newUuid();
    if (this.player !== known) memory.set('player', this.player); // lasts this visit only if storage is blocked
    $('save').addEventListener('click', () => void this.save());
    $('top').addEventListener('click', () => this.show());
    $('board-close').addEventListener('click', () => this.hide());
    void this.refresh();
  }

  get isOpen() { return document.body.classList.contains('board'); }
  get isEntering() { return this.entry !== null; }
  /** Ignores taps that were still meant for the game. */
  private get ready() { return this.entry !== null && !this.saving && performance.now() - this.openedAt > 350; }

  /** Worth a name only if it beats this device's own best and enters the table, when the table is known. */
  qualifies(score: number, previousBest: number) {
    return this.top !== null && score > previousBest && (this.top.length < TOP || score > this.top[TOP - 1].score);
  }

  beginRun() {
    this.ticket++;
    this.closeEntry();
    this.run = openRun();
    if (performance.now() - this.loadedAt > 60_000) void this.refresh();
  }

  /** After a crash: offers the name entry when it applies, whenever the run id is in. */
  async endRun(score: number, distance: number, previousBest: number) {
    const ticket = this.ticket;
    if (!this.qualifies(score, previousBest)) return;
    const run = await this.run;
    if (!run || ticket !== this.ticket) return;
    this.entry = { run, score, distance };
    const known = this.memory.get('name'); // it may have changed in a party
    if (isName(known)) this.letters.value = known;
    this.letters.moveTo(0);
    this.saving = false;
    this.openedAt = performance.now();
    this.say('Entraste al top 5. Pon tus letras');
    $('save').hidden = false;
    document.body.classList.add('entering');
    this.draw();
  }

  /** Physical keyboard while entering a name. Returns true when the key was used. */
  key(e: KeyboardEvent): boolean {
    if (this.isOpen) {
      if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') { this.hide(); return true; }
      return false;
    }
    if (!this.entry) return false;
    if (this.letters.key(e)) return true;
    if (e.key === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) void this.save();
    else if (e.key === 'Escape') this.closeEntry();
    else return e.code === 'Space'; // Space was for tricks a moment ago: do not skip the entry
    return true;
  }

  private async save() {
    if (!this.ready || !this.entry) return;
    const { entry, ticket } = this;
    const name = this.letters.value;
    // The table keeps the best row per name, and a run can only be sent once: ask before spending it.
    if (this.isTaken(name, entry.score, this.top ?? [])) {
      this.say('Esas letras ya tienen más puntos. Prueba otras');
      return;
    }
    this.memory.set('name', name);
    this.saving = true;
    this.say('Guardando…');
    this.draw();
    const result = await saveScore(entry.run, this.player, { name, score: entry.score, distance: entry.distance });
    if (result.ok) this.setTop(result.rows);
    if (ticket !== this.ticket) return; // already skiing again
    this.saving = false;
    if (result.ok) {
      this.closeEntry();
      const mine = result.rank !== null && result.rank <= result.rows.length ? result.rank - 1 : -1;
      $('saved-title').textContent = result.rank !== null ? `Quedaste en el lugar ${result.rank}`
        : this.isTaken(name, entry.score, result.rows) ? 'No se guardó: esas letras ya tienen más puntos. La próxima prueba otras'
        : 'Esta vez no entró al top 5';
      this.fill($('saved-list'), result.rows, mine);
      document.body.classList.add('saved');
      return;
    }
    if (result.reason === 'name') this.say('Prueba con otras letras');
    else if (result.reason === 'retry') this.say('No se pudo guardar. Intenta otra vez');
    else {
      this.say('Esta bajada no se pudo guardar');
      $('save').hidden = true;
    }
    this.draw();
  }

  private isTaken(name: string, score: number, rows: Row[]) {
    return rows.some((row) => row.name === name && row.score >= score);
  }

  private closeEntry() {
    this.entry = null;
    this.saving = false;
    document.body.classList.remove('entering', 'saved');
  }

  private say(text: string) { $('entry-title').textContent = text; }

  private draw() {
    this.letters.locked = this.saving;
    this.letters.draw();
    $<HTMLButtonElement>('save').disabled = this.saving;
  }

  // --- Table -----------------------------------------------------------------

  private async refresh() {
    const rows = await loadTop();
    if (rows) this.setTop(rows);
  }

  private setTop(rows: Row[]) {
    this.top = rows;
    this.loadedAt = performance.now();
    document.body.classList.add('has-top');
    if (this.isOpen) this.fill($('board-list'), rows, -1);
  }

  private show() {
    if (!this.top) return;
    this.fill($('board-list'), this.top, -1);
    document.body.classList.add('board');
    void this.refresh();
  }

  hide() { document.body.classList.remove('board'); }

  private fill(list: HTMLElement, rows: Row[], mine: number) {
    list.replaceChildren(...rows.map((row, i) => {
      const li = document.createElement('li');
      if (i === mine) li.className = 'mine';
      for (const text of [String(i + 1), row.name, number.format(row.score)]) {
        li.appendChild(document.createElement('span')).textContent = text;
      }
      return li;
    }));
    if (!rows.length) list.appendChild(document.createElement('li')).textContent = 'Todavía no hay nadie. Estrena la tabla';
  }
}
