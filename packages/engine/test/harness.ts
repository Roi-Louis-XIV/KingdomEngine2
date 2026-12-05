/** Petit simulateur de joueur : cliquer sur un bouton par son libellé, choisir dans un menu. */
import { readFileSync } from 'node:fs';
import { Engine, type RenderedMessage, type RTopLevel, type RButton, type RSelect, type WorldDef } from '../src/index.ts';

export const loadWorld = (): WorldDef =>
  JSON.parse(readFileSync(new URL('../../../content/le-royaume/world.json', import.meta.url), 'utf8'));

export class Clock {
  t = Date.UTC(2026, 10, 9, 12, 0, 0);
  now = () => this.t;
  advance(sec: number) {
    this.t += sec * 1000;
  }
}

/** Générateur pseudo-aléatoire déterministe. */
export function seeded(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
}

export function makeEngine(world = loadWorld()) {
  const clock = new Clock();
  let n = 0;
  const engine = new Engine(world, undefined, { now: clock.now, random: seeded(), newId: () => `s${++n}` });
  return { engine, clock, world };
}

function walk(msg: RenderedMessage) {
  const buttons: RButton[] = [];
  const selects: RSelect[] = [];
  const texts: string[] = [];
  const visit = (c: RTopLevel | { type: 'text'; content: string }) => {
    if (c.type === 'text') texts.push(c.content);
    else if (c.type === 'container') c.children.forEach(visit);
    else if (c.type === 'section') {
      c.texts.forEach(visit);
      buttons.push(c.accessory);
    } else if (c.type === 'row')
      for (const i of c.items as (RButton | RSelect)[]) i.type === 'button' ? buttons.push(i) : selects.push(i);
  };
  msg.components.forEach(visit);
  return { buttons, selects, text: texts.join('\n') };
}

export class Player {
  sessionId: string;
  message: RenderedMessage;
  lastPrivate?: string;
  readonly engine: Engine;
  readonly id: string;
  constructor(engine: Engine, id: string, building = 'taverne', name?: string) {
    this.engine = engine;
    this.id = id;
    const { sessionId, view } = engine.openSession(id, building, name);
    this.sessionId = sessionId;
    this.message = view.message;
  }
  get text() {
    return walk(this.message).text;
  }
  get buttons() {
    return walk(this.message).buttons.map((b) => b.label);
  }
  refresh() {
    this.message = this.engine.view(this.sessionId).message;
    return this;
  }
  button(label: string | RegExp): RButton {
    const all = walk(this.message).buttons;
    const b = all.find((x) => (typeof label === 'string' ? x.label === label : label.test(x.label)));
    if (!b) throw new Error(`Bouton « ${label} » introuvable. Disponibles : ${all.map((x) => x.label).join(' | ')}`);
    return b;
  }
  lastEvents: { type: string; sound?: string; building?: string }[] = [];
  click(label: string | RegExp) {
    const r = this.engine.interact(this.id, this.button(label).customId);
    this.lastPrivate = r.private;
    this.lastEvents = r.events ?? [];
    if (r.message) this.message = r.message;
    return this;
  }
  buttonId(label: string | RegExp) {
    return this.button(label).customId;
  }
  selectId(placeholder: RegExp) {
    const s = walk(this.message).selects.find((x) => placeholder.test(x.placeholder));
    if (!s) throw new Error(`Menu ${placeholder} introuvable. Texte :\n${this.text}`);
    return s.customId;
  }
  /** Va directement à un écran (tests). */
  goto(screen: string) {
    (this.engine as unknown as { state: { sessions: Record<string, { screen: string }> } }).state.sessions[this.sessionId]!.screen = screen;
    return this.refresh();
  }
  hasSelect(placeholder: RegExp) {
    return walk(this.message).selects.some((s) => placeholder.test(s.placeholder));
  }
  options(placeholder: RegExp) {
    const s = walk(this.message).selects.find((x) => placeholder.test(x.placeholder));
    if (!s) throw new Error(`Menu ${placeholder} introuvable. Texte :\n${this.text}`);
    return s.options;
  }
  choose(placeholder: RegExp, value: string) {
    let s = walk(this.message).selects.find((x) => placeholder.test(x.placeholder));
    // Boutique filtrée par catégorie (une seule à la fois) : on parcourt les catégories pour trouver l'article.
    const cat = walk(this.message).selects.find((x) => /^📂 Catégorie/.test(x.placeholder));
    if (cat && !placeholder.test(cat.placeholder) && !s?.options.some((o) => o.value === value))
      for (const c of cat.options) {
        const r = this.engine.interact(this.id, walk(this.message).selects.find((x) => /^📂 Catégorie/.test(x.placeholder))!.customId, [c.value]);
        if (r.message) this.message = r.message;
        s = walk(this.message).selects.find((x) => placeholder.test(x.placeholder));
        if (s?.options.some((o) => o.value === value)) break;
      }
    if (!s) throw new Error(`Menu ${placeholder} introuvable. Texte :\n${this.text}`);
    if (!s.options.some((o) => o.value === value)) throw new Error(`Option ${value} absente : ${s.options.map((o) => o.value)}`);
    const r = this.engine.interact(this.id, s.customId, [value]);
    if (r.message) this.message = r.message;
    return this;
  }
  get screen() {
    return this.engine.snapshot().sessions[this.sessionId]!.screen;
  }
  get state() {
    return this.engine.player(this.id)!;
  }
}

/**
 * Marche pas à pas (map.stepSec) : clique `label` (« Avancer », « Tourner à gauche »…, ou une lisière), puis
 * « Avancer » (ou « Reculer ») jusqu'à changer de case, en laissant le temps passer et l'horloge du monde tourner.
 * Renvoie les événements émis en chemin (changement de région…).
 */
export function march(p: Player, clock: Clock, label: string | RegExp): { type: string; [k: string]: unknown }[] {
  const pos = () => p.engine.player(p.id)?.map?.pos;
  const start = pos();
  const events: { type: string; [k: string]: unknown }[] = [];
  const next = label === 'Reculer' ? 'Reculer' : 'Avancer';
  for (let i = 0; i < 12; i++) {
    p.refresh();
    p.click(i === 0 ? label : next);
    events.push(...(p.lastEvents as { type: string }[]));
    clock.advance(60);
    events.push(...(p.engine.tick() as { type: string }[]));
    if (pos() !== start) break;
  }
  p.refresh();
  return events;
}
