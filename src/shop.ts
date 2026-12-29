import { CLOTHES, type Kind, type Outfit, type Wardrobe } from './clothes';
import type { Look } from './models';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const svgNS = 'http://www.w3.org/2000/svg';
const number = new Intl.NumberFormat('es-MX');
const NAMES: Record<Kind, string> = { coat: 'Abrigo', hat: 'Gorro', scarf: 'Bufanda' };

const gem = () => {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.appendChild(document.createElementNS(svgNS, 'use')).setAttribute('href', '#gem');
  return svg;
};
/** Where gems turn into clothes. Whatever is tapped is tried on, and what is already owned stays on. */
export class Shop {
  private kind: Kind = 'coat';
  private chosen: Outfit;
  /** Taken the first time each one is shown. */
  private pictures = new Map<string, HTMLCanvasElement>();

  constructor(private wardrobe: Wardrobe, private on: { wear(look: Look): void; bought(): void; portrait(kind: Kind, look: Look): HTMLCanvasElement }) {
    this.chosen = { ...wardrobe.worn };
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-kind]')) {
      b.addEventListener('click', () => {
        this.kind = b.dataset.kind as Kind;
        this.fill();
      });
    }
    $('shop-buy').addEventListener('click', () => {
      if (!wardrobe.buy(this.kind, this.chosen[this.kind])) return;
      this.on.bought();
      this.draw();
    });
    this.drawPurse();
  }

  get isOpen() { return document.body.classList.contains('shop'); }

  open() {
    this.chosen = { ...this.wardrobe.worn };
    this.fill();
    document.body.classList.add('shop');
  }

  /** Whatever was tried on but not bought stays in the shop. */
  close() {
    document.body.classList.remove('shop');
    this.on.wear(this.wardrobe.look());
  }

  /** The gems, wherever the page shows them. */
  drawPurse() {
    for (const el of document.querySelectorAll('.purse')) el.textContent = number.format(this.wardrobe.gems);
  }

  private fill() {
    const { kind } = this, missing: { key: string; button: HTMLElement; look: Look }[] = [];
    $('shop-items').replaceChildren(...CLOTHES[kind].map(({ id, name, price }) => {
      const button = document.createElement('button'), label = document.createElement('small');
      button.type = 'button';
      button.dataset.item = id;
      button.title = name;
      label.textContent = String(price);
      const key = `${kind}.${id}`, picture = this.pictures.get(key);
      if (!picture) missing.push({ key, button, look: this.wardrobe.look({ [kind]: id }) });
      button.append(picture ?? document.createElement('canvas'), label);
      button.addEventListener('click', () => {
        this.chosen[kind] = id;
        this.wardrobe.wear(kind, id); // only if it is theirs
        this.on.wear(this.wardrobe.look(this.chosen));
        this.draw();
      });
      return button;
    }));
    this.draw();
    // One picture at a time, or a phone would stop for a moment.
    const takeNext = () => {
      const next = missing.shift();
      if (!next || !next.button.isConnected) return;
      const picture = this.on.portrait(kind, next.look);
      this.pictures.set(next.key, picture);
      next.button.firstElementChild!.replaceWith(picture);
      requestAnimationFrame(takeNext);
    };
    takeNext();
  }

  private draw() {
    const { kind, wardrobe } = this, id = this.chosen[kind], item = CLOTHES[kind].find((it) => it.id === id)!;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
    for (const b of $('shop-items').children as HTMLCollectionOf<HTMLButtonElement>) {
      const it = CLOTHES[kind].find((other) => other.id === b.dataset.item)!, isTheirs = wardrobe.has(kind, it.id);
      b.setAttribute('aria-pressed', String(it.id === id));
      b.setAttribute('aria-label', `${NAMES[kind]} ${it.name}, ${isTheirs ? 'es tuyo' : `${it.price} gemas`}`);
      b.classList.toggle('mine', isTheirs);
    }
    $('shop-name').textContent = item.name;
    const buy = $<HTMLButtonElement>('shop-buy'), short = item.price - wardrobe.gems, isTheirs = wardrobe.has(kind, id);
    buy.disabled = isTheirs || short > 0;
    if (isTheirs) buy.textContent = 'Puesto';
    else if (short > 0) buy.textContent = `Te ${short === 1 ? 'falta' : 'faltan'} ${number.format(short)}`;
    else buy.textContent = `Comprar ${number.format(item.price)}`;
    if (!isTheirs) buy.append(gem());
    this.drawPurse();
  }
}

