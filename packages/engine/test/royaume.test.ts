import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

const load = () => JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8')) as WorldDef;

test('Royaume — exploration : monde valide, seule la Place existe au départ', () => {
  const w = load();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const e = new Engine(w, undefined, { now: new Clock().now });
  assert.equal(e.isUnbuilt('place'), false);
  for (const b of w.buildings.filter((x) => x.id !== 'place')) assert.equal(e.isUnbuilt(b.id), true, b.id);
});

test('Royaume — exploration : chaque écran de chaque bâtiment respecte les limites Discord', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, w.items.map((i) => ({ type: 'item.give' as const, item: i.id, qty: 5 })));
  for (const b of w.buildings) {
    const p = new Player(engine, 'a', b.id, 'Alice');
    for (const s of b.screens) assert.deepEqual(validateRendered(p.goto(s.id).message), [], `${b.id}/${s.id}`);
  }
});

test('Royaume — exploration : la Place a ses cinq entrées, on explore et on décrit un lieu', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  for (const b of ['🧭 Explorer', '📜 Mes quêtes', '📦 Stock', '🎒 Mon inventaire', '📖 Livre du village']) assert.ok(a.buttons.includes(b), b);
  a.click('🧭 Explorer');
  assert.match(a.text, /Place du village/);
  a.click('Explorer : Est');
  clock.advance(30 + 180);
  a.refresh().click('Rentrer');
  assert.match(a.text, /Découverte : 🌲 Forêt/);
  // Quête « Premiers pas » proposée d'office, et l'exploration la fait avancer.
  const r = engine.interact('a', a.buttonId('Décrire ce lieu'), []);
  assert.ok(r.modal);
  engine.interact('a', r.modal!.customId, ['Le bois de l’Est', 'Sortir de la Place vers l’est : c’est juste là.']);
  assert.equal(engine.snapshot().map!.book!.length, 1);
});

test('Royaume — exploration : le pont caché ne se découvre qu’avec une corde', () => {
  const w = load();
  const pont = w.map!.passages!.find((p) => p.id === 'pont')!;
  assert.deepEqual(pont.when, { type: 'item', item: 'corde', op: 'gte', value: 1 });
  assert.ok(w.map!.passages!.find((p) => p.id === 'col')!.hidden);
});

test('acheter et vendre une quantité exacte (fenêtre « Quantité… »)', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }, { type: 'item.give', item: 'buche', qty: 23 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  // Achat : 4 cordes en stock, la fenêtre refuse au-delà.
  a.click('🛒 Le colporteur').choose(/Catégorie|article|acheter|Choisir/i, 'corde');
  a.click(/Acheter/);
  const ask = engine.interact('a', a.buttonId('Quantité…'), []);
  assert.ok(ask.modal);
  assert.match(ask.modal!.fields[0]!.label, /de 1 à 4/);
  const tooMany = engine.interact('a', ask.modal!.customId, ['7']);
  assert.match(tooMany.notice ?? '', /4 au maximum/);
  engine.interact('a', ask.modal!.customId, ['3']);
  a.refresh();
  assert.match(a.text, /Quantité :\*\* 3/);
  a.click(/Confirmer l’achat ×3/);
  assert.equal(engine.player('a')!.items.corde, 3);
  assert.equal(engine.player('a')!.stats.ecus, 100 - 3 * 20);
  // Vente : 17 bûches exactement.
  a.goto('vendre').choose(/Choisir une ressource/, 'buche');
  const s = engine.interact('a', a.buttonId(/Quantité…/), []);
  assert.match(s.modal!.fields[0]!.label, /de 1 à 23/);
  assert.match(engine.interact('a', s.modal!.customId, ['abc']).notice ?? '', /nombre entier/);
  engine.interact('a', s.modal!.customId, ['17']);
  a.refresh();
  assert.match(a.text, /Quantité :\*\* 17/);
  a.click('Confirmer la vente');
  assert.equal(engine.player('a')!.items.buche, 6);
});
