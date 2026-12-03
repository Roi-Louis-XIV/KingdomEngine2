import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

/** Petit monde : une Place au centre d'une carte 5×5, un plan de scierie, une montagne et un passage caché. */
function world(): WorldDef {
  const screen = (id: string, kind: 'map' | 'map.book') => ({ id, name: id, blocks: [{ type: 'notice' as const }, { type: 'widget' as const, widget: { kind } }] });
  return {
    format: 'kingdom-world@1',
    id: 'test-carte',
    name: 'Test carte',
    settings: { maxActiveJobs: 1 },
    stats: [
      { id: 'ecus', name: 'Écus', kind: 'currency', initial: 0, min: 0 },
      { id: 'xp', name: 'XP', kind: 'counter', initial: 0, min: 0 },
    ],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵' },
      { id: 'pierre', name: 'Pierre', emoji: '🪨' },
      { id: 'coffre', name: 'Coffre', emoji: '🧰' },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    map: {
      width: 5,
      height: 5,
      seed: 1,
      origin: { x: 2, y: 2 },
      travelSecPerTile: 10,
      terrains: [
        { id: 'plaine', name: 'Plaine', emoji: '🌾', weight: 0, buildable: true, exploreSec: 30, exploreActions: [{ type: 'stat.add', stat: 'xp', amount: 2 }] },
        {
          id: 'foret',
          name: 'Forêt',
          emoji: '🌲',
          weight: 1,
          buildable: true,
          exploreSec: 30,
          investigate: { durationSec: 60, cooldownSec: 600, loot: [{ item: 'buche', chance: 100, min: 3, max: 3 }] },
          encounters: [{ id: 'tresor', name: 'Un vieux coffre', on: 'investigate', chance: 100, once: true, text: 'Sous les racines, un coffre !', actions: [{ type: 'item.give', item: 'coffre', qty: 1 }] }],
        },
        { id: 'montagne', name: 'Montagne', emoji: '⛰️', weight: 0, blocked: true },
      ],
      tiles: [
        { x: 2, y: 2, terrain: 'plaine', name: 'Place du village', building: 'place' },
        { x: 2, y: 1, terrain: 'montagne' },
        { x: 2, y: 0, terrain: 'plaine', name: 'Le col caché' },
      ],
      passages: [{ id: 'col', name: 'Sentier du col', from: { x: 3, y: 2 }, to: { x: 2, y: 0 }, hidden: true, chance: 100 }],
      plans: [{ building: 'scierie', terrains: ['foret'], costs: { buche: 3 } }],
      book: { maxEntries: 50 },
    },
    buildings: [
      { id: 'place', name: 'Place du village', emoji: '⛲', modules: [], screens: [screen('carte', 'map'), screen('livre', 'map.book')], homeScreen: 'carte' },
      { id: 'scierie', name: 'Scierie', emoji: '🪚', modules: [], screens: [{ id: 'accueil', name: 'Accueil', blocks: [{ type: 'text', text: 'La scierie' }] }], homeScreen: 'accueil' },
    ],
  } as WorldDef;
}

test('carte : monde valide, scierie pas encore construite', () => {
  const w = world();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const e = new Engine(w, undefined, { now: new Clock().now });
  assert.equal(e.isUnbuilt('scierie'), true);
  assert.equal(e.isUnbuilt('place'), false);
});

test('carte : pas de grille, on avance à la boussole ; explorer, revenir, fouiller, passage caché, construire', () => {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /Place du village/);
  assert.match(a.text, /Nord : ⛰️ Montagne \(infranchissable\)/);
  assert.doesNotMatch(a.text, /[A-E][1-5]\b/, 'aucune coordonnée affichée aux joueurs');
  assert.deepEqual(validateRendered(a.message), []);
  assert.ok(a.buttons.includes('Explorer : Est'));
  // Le nord est infranchissable.
  a.click('Explorer : Est');
  assert.match(a.text, /Tu es en exploration/);
  clock.advance(10 + 30);
  a.refresh().click('Rentrer');
  assert.match(a.text, /Découverte : 🌲 Forêt/);
  assert.match(a.text, /1 à l’est de Place du village/);
  // Fouiller : butin, trésor unique, passage caché.
  a.click('Fouiller les environs');
  clock.advance(60);
  a.refresh().click('Rentrer');
  assert.equal(engine.player('a')!.items.buche, 3);
  assert.equal(engine.player('a')!.items.coffre, 1);
  assert.match(a.text, /Passage découvert : Sentier du col/);
  assert.ok(a.buttons.some((b) => /Fouillé/.test(b)), 'délai avant de refouiller');
  // Le passage mène au-delà de la montagne.
  a.click('Emprunter : Sentier du col');
  clock.advance(120);
  a.refresh().click('Rentrer');
  assert.match(a.text, /Le col caché/);
  // Retour à la forêt (lieu connu) et chantier de la scierie.
  a.choose(/Se rendre dans un lieu connu/, '3,2');
  clock.advance(60);
  a.refresh().click('Arriver');
  a.choose(/Ouvrir un chantier/, 'scierie');
  assert.match(a.text, /Chantier : Scierie/);
  const before = engine.revision;
  a.choose(/Livrer au chantier/, 'buche');
  assert.ok(engine.revision > before);
  assert.equal(engine.isUnbuilt('scierie'), false);
  assert.equal(engine.player('a')!.items.buche ?? 0, 0);
});

test('carte : la dernière livraison émet building.built (le bot crée les salons)', () => {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 3 }]);
  engine.adminReveal('a', 3, 2);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.choose(/Se rendre dans un lieu connu/, '3,2');
  clock.advance(20);
  a.refresh().click('Arriver');
  a.choose(/Ouvrir un chantier/, 'scierie');
  const r = engine.interact('a', a.selectId(/Livrer au chantier/), ['buche']);
  assert.ok(r.events?.some((e) => e.type === 'building.built' && e.building === 'scierie'));
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Scierie\*\* est construit/.test(e.text)));
});

test('Livre du village : la fenêtre de saisie revient au widget, page écrite, retirée par son auteur', () => {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  const r = engine.interact('a', a.buttonId('Décrire ce lieu'), []);
  assert.ok(r.modal, 'une fenêtre de saisie est demandée');
  assert.equal(r.modal!.fields.length, 2);
  const done = engine.interact('a', r.modal!.customId, ['La grande place', 'Tout droit en sortant de la taverne.']);
  assert.match(done.notice ?? '', /Ta page est écrite/);
  const book = engine.snapshot().map!.book!;
  assert.equal(book.length, 1);
  assert.equal(book[0]!.title, 'La grande place');
  // Lecture dans le Livre, sans coordonnées.
  a.goto('livre');
  assert.match(a.text, /📍 La grande place/);
  assert.match(a.text, /Tout droit en sortant de la taverne/);
  a.choose(/Retirer une de mes pages/, book[0]!.id);
  assert.equal(engine.snapshot().map!.book!.length, 0);
  // Interdit de décrire un lieu inconnu.
  const bad = engine.interact('a', r.modal!.customId.replace('2,2', '0,0'), ['X', 'Y']);
  assert.match(bad.notice ?? '', /que tu as exploré/);
});
