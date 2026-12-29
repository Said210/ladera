// What gems buy: coats, hats and scarves. They only change how the skier looks, and only when
// skiing alone: with friends the colour of the coat says who is who.
import { LOOKS, SCARF_ROWS, type Fur, type Hat, type Look, type Scarf } from './models';

export type Kind = 'coat' | 'hat' | 'scarf';
export const KINDS: Kind[] = ['coat', 'hat', 'scarf'];

interface Item { id: string; name: string; price: number }
export interface Coat extends Item { coat: string; dark: string; fur?: Fur }
interface HatItem extends Item, Hat {}
interface ScarfItem extends Item, Scarf {}

const [FIRST] = LOOKS;
/** A plain scarf ends in two stripes, and a furry one in a tip of another colour. */
const striped = (color: string, stripe: string) => Array.from({ length: SCARF_ROWS }, (_, i) => (i === SCARF_ROWS - 2 || i === SCARF_ROWS - 4 ? stripe : color));
const tipped = (color: string, tip: string) => Array.from({ length: SCARF_ROWS }, (_, i) => (i > SCARF_ROWS - 4 ? tip : color));
const ringed = (color: string, ring: string) => Array.from({ length: SCARF_ROWS }, (_, i) => (i % 2 && i > 1 ? ring : color));

/** The first of each kind is what everybody starts with. */
export const CLOTHES: { coat: Coat[]; hat: HatItem[]; scarf: ScarfItem[] } = {
  coat: [
    { id: 'sol', name: 'Sol', price: 0, coat: FIRST.coat, dark: FIRST.dark },
    { id: 'cereza', name: 'Cereza', price: 60, coat: '#e23b34', dark: '#b92a2b' },
    { id: 'lago', name: 'Lago', price: 60, coat: '#2f7fe6', dark: '#2264bd' },
    { id: 'menta', name: 'Menta', price: 60, coat: '#3cc9a3', dark: '#27a383' },
    { id: 'chicle', name: 'Chicle', price: 60, coat: '#ff7fb2', dark: '#e65f97' },
    { id: 'oso', name: 'Peluche de oso', price: 180, coat: '#9a6240', dark: '#7d4c31', fur: { belly: '#dba878', ends: '#5f3823' } },
    { id: 'zorro', name: 'Peluche de zorro', price: 200, coat: '#f58238', dark: '#dd6722', fur: { belly: '#fff1e0', ends: '#46302c' } },
    { id: 'panda', name: 'Peluche de panda', price: 220, coat: '#3a3f4c', dark: '#2a2e39', fur: { belly: '#fbf7ef', ends: '#fbf7ef' } },
    { id: 'polar', name: 'Peluche de oso polar', price: 250, coat: '#f6ecda', dark: '#e2d3ba', fur: { belly: '#fffaf0', ends: '#c9b79c' } },
    { id: 'yeti', name: 'Peluche de yeti', price: 280, coat: '#7cc4ec', dark: '#58a6d8', fur: { belly: '#e9f8ff', ends: '#3e7fb4' } },
  ],
  hat: [
    { id: 'fuego', name: 'Fuego', price: 0, color: FIRST.trim, band: '#fff4e2', top: '#fff4e2' },
    { id: 'limon', name: 'Limón', price: 40, color: '#ffd23f', band: '#2b4257', top: '#2b4257' },
    { id: 'bosque', name: 'Bosque', price: 40, color: '#2fa35c', band: '#fff4e2', top: '#ff8a3a' },
    { id: 'mora', name: 'Mora', price: 40, color: '#8b55d9', band: '#5fe0c8', top: '#5fe0c8' },
    { id: 'ushanka', name: 'Ushanka', price: 100, color: '#8a5a40', band: '#ead2ae', top: '#e8432f', ears: 'flaps' },
    { id: 'oso', name: 'Orejas de oso', price: 120, color: '#9a6240', band: '#dba878', top: '#7d4c31', ears: 'bear' },
    { id: 'zorro', name: 'Orejas de zorro', price: 130, color: '#f58238', band: '#fff1e0', top: '#46302c', ears: 'fox' },
    { id: 'panda', name: 'Orejas de panda', price: 140, color: '#fbf7ef', band: '#4b5160', top: '#2a2e39', ears: 'bear' },
    { id: 'polar', name: 'Orejas de oso polar', price: 150, color: '#f6ecda', band: '#efb7a6', top: '#e2d3ba', ears: 'bear' },
    { id: 'yeti', name: 'Cuernos de yeti', price: 170, color: '#7cc4ec', band: '#e9f8ff', top: '#ffe2a6', ears: 'horns' },
  ],
  scarf: [
    { id: 'fuego', name: 'Fuego', price: 0, color: FIRST.trim, rows: striped(FIRST.trim, '#c03726') },
    { id: 'limon', name: 'Limón', price: 40, color: '#ffd23f', rows: striped('#ffd23f', '#2b4257') },
    { id: 'laguna', name: 'Laguna', price: 40, color: '#1fb5c4', rows: striped('#1fb5c4', '#fff4e2') },
    { id: 'uva', name: 'Uva', price: 40, color: '#8b55d9', rows: striped('#8b55d9', '#ff9fc8') },
    { id: 'marino', name: 'Marinero', price: 60, color: '#2b4a78', rows: ringed('#fff4e2', '#2b4a78') },
    { id: 'arcoiris', name: 'Arcoíris', price: 90, color: '#e8432f', rows: ['#e8432f', '#e8432f', '#ff8a3a', '#ffd23f', '#ffd23f', '#3fb96b', '#2f9fe6', '#2f7fe6', '#8b55d9', '#8b55d9'] },
    { id: 'nube', name: 'Nube de peluche', price: 100, color: '#ffc2d8', rows: tipped('#ffc2d8', '#fff1f5'), isFurry: true },
    { id: 'zorro', name: 'Cola de zorro', price: 130, color: '#f58238', rows: tipped('#f58238', '#fff6ea'), isFurry: true },
    { id: 'mapache', name: 'Cola de mapache', price: 150, color: '#8b919e', rows: ringed('#aab0bb', '#343946'), isFurry: true },
    { id: 'yeti', name: 'Cola de yeti', price: 160, color: '#7cc4ec', rows: tipped('#7cc4ec', '#e9f8ff'), isFurry: true },
  ],
};

export type Outfit = Record<Kind, string>;
const find = <K extends Kind>(kind: K, id: string) => (CLOTHES[kind] as Item[]).find((item) => item.id === id) as (typeof CLOTHES)[K][number] | undefined;

interface Memory { get(key: string): string | null; set(key: string, value: string): void }

/** The gems and the clothes of this device. */
export class Wardrobe {
  gems: number;
  readonly worn: Outfit;
  private owned: Set<string>; // as "coat.zorro"

  constructor(private memory: Memory) {
    const gems = Number(memory.get('gems'));
    this.gems = Number.isSafeInteger(gems) && gems > 0 ? gems : 0;
    this.owned = new Set((memory.get('clothes') ?? '').split(','));
    const [coat, hat, scarf] = (memory.get('worn') ?? '').split(',');
    this.worn = { coat, hat, scarf };
    // Nothing that is missing, unknown or not paid for.
    for (const kind of KINDS) if (!this.has(kind, this.worn[kind])) this.worn[kind] = CLOTHES[kind][0].id;
  }

  has(kind: Kind, id: string) {
    const item = find(kind, id);
    return !!item && (item.price === 0 || this.owned.has(`${kind}.${id}`));
  }

  /** Kept in memory only: save() writes it down, when the run is not at its busiest. */
  earn(gems: number) { this.gems += gems; }
  save() { this.memory.set('gems', String(this.gems)); }

  /** Pays for it and puts it on. False when there are not enough gems. */
  buy(kind: Kind, id: string) {
    const item = find(kind, id);
    if (!item || this.has(kind, id) || item.price > this.gems) return false;
    this.gems -= item.price;
    this.owned.add(`${kind}.${id}`);
    this.save();
    this.memory.set('clothes', [...this.owned].filter(Boolean).join());
    this.wear(kind, id);
    return true;
  }

  wear(kind: Kind, id: string) {
    if (!this.has(kind, id)) return;
    this.worn[kind] = id;
    this.memory.set('worn', KINDS.map((k) => this.worn[k]).join());
  }

  /** What is worn, with one piece changed to see how it looks. */
  look(trying: Partial<Outfit> = {}): Look {
    const { coat, hat, scarf } = { ...this.worn, ...trying };
    const { coat: color, dark, fur } = find('coat', coat)!, tail = find('scarf', scarf)!;
    return { coat: color, dark, trim: tail.color, fur, hat: find('hat', hat)!, scarf: tail };
  }
}
