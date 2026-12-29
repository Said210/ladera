import { CLOTHES, type Coat, type Kind, type Outfit, type Wardrobe } from './clothes';
import type { Hat, Look } from './models';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const svgNS = 'http://www.w3.org/2000/svg';
const number = new Intl.NumberFormat('es-MX');
const NAMES: Record<Kind, string> = { coat: 'Abrigo', hat: 'Gorro', scarf: 'Bufanda' };

/** A drawing from the page, in the colours of the element it goes in. */
const drawing = (name: string) => {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.appendChild(document.createElementNS(svgNS, 'use')).setAttribute('href', `#${name}`);
  return svg;
};
/** Which drawing, and its colours: the main one, the second one and the details. */
const paint = (kind: Kind, i: number): [name: string, a: string, b: string, c: string] => {
  if (kind === 'coat') {
    const { coat, dark, fur }: Coat = CLOTHES.coat[i];
    return fur ? ['wear-fur', coat, fur.belly, fur.ends] : ['wear-coat', coat, '#fff4e2', dark];
  }
  if (kind === 'hat') {
    const { color, band, top, ears }: Hat = CLOTHES.hat[i];
    return [`wear-${ears ?? 'hat'}`, color, band, top];
  }
  const { rows, isFurry } = CLOTHES.scarf[i];
  return [isFurry ? 'wear-tail' : 'wear-scarf', rows[0], rows[rows.length - 2], rows[5]];
};

/** Where gems turn into clothes. Whatever is tapped is tried on, and what is already owned stays on. */
export class Shop {
  private kind: Kind = 'coat';
  private chosen: Outfit;

  constructor(private wardrobe: Wardrobe, private on: { wear(look: Look): void; bought(): void }) {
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
    const { kind } = this;
    $('shop-items').replaceChildren(...CLOTHES[kind].map(({ id, name, price }, i) => {
      const button = document.createElement('button'), label = document.createElement('small');
      const [icon, ...colors] = paint(kind, i);
      button.type = 'button';
      button.dataset.item = id;
      button.title = name;
      colors.forEach((color, k) => button.style.setProperty(`--${'abc'[k]}`, color));
      label.textContent = String(price);
      button.append(drawing(icon), label);
      button.addEventListener('click', () => {
        this.chosen[kind] = id;
        this.wardrobe.wear(kind, id); // only if it is theirs
        this.on.wear(this.wardrobe.look(this.chosen));
        this.draw();
      });
      return button;
    }));
    this.draw();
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
    if (!isTheirs) buy.append(drawing('gem'));
    this.drawPurse();
  }
}

