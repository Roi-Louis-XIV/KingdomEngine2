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
  a.choose(/Livrer au chantier/, 'sac:buche');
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

/** Deux zones séparées par une frontière : la Vallée (départ) et le Bois, reliées par un passage à corde. */
function zones(): WorldDef {
  const w = world();
  const screen = (id: string, kind: 'map' | 'map.book') => ({ id, name: id, blocks: [{ type: 'notice' as const }, { type: 'widget' as const, widget: { kind } }] });
  w.map = {
    width: 5,
    height: 3,
    seed: 3,
    origin: { x: 0, y: 1 },
    travelSecPerTile: 10,
    zoneBorder: 'montagne',
    terrains: w.map!.terrains,
    zones: [
      { id: 'vallee', name: 'La Vallée', emoji: '🌾', areas: [{ x: 0, y: 0, w: 2, h: 3 }], terrains: { plaine: 1 }, home: { x: 0, y: 1 } },
      { id: 'bois', name: 'Le Bois', emoji: '🌲', areas: [{ x: 3, y: 0, w: 2, h: 3 }], terrains: { foret: 1 }, home: { x: 3, y: 1 } },
    ],
    tiles: [
      { x: 0, y: 1, terrain: 'plaine', name: 'Place du village', building: 'place' },
      { x: 3, y: 1, terrain: 'foret', name: 'Camp de l’orée', building: 'camp' },
    ],
    passages: [{ id: 'sentier', name: 'Sentier des chênes', emoji: '🌳', from: { x: 1, y: 1 }, to: { x: 3, y: 1 }, twoWay: true, travelSec: 30, requires: { type: 'item', item: 'coffre', op: 'gte', value: 1 }, requiresText: 'Il te faut un coffre pour passer.' }],
    plans: [],
    book: { maxEntries: 10 },
  };
  w.buildings = [w.buildings[0]!, { id: 'camp', name: 'Camp de l’orée', emoji: '⛺', modules: [], screens: [screen('carte', 'map')], homeScreen: 'carte' }];
  return w;
}

test('zones fermées : frontière infranchissable, passage avec condition, accès limité à sa zone, retour par le même passage', () => {
  const w = zones();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /🌾 La Vallée/);
  a.click('Explorer : Est');
  clock.advance(10 + 60);
  a.refresh().click('Rentrer');
  // À l'est de la Vallée : la frontière.
  assert.match(a.text, /Est : ⛰️ Montagne \(infranchissable\)/);
  assert.match(a.text, /Sentier des chênes\*\* part d’ici vers 🌲 Le Bois/);
  a.click('Emprunter : Sentier des chênes');
  assert.match(a.text, /Il te faut un coffre pour passer/);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'coffre', qty: 1 }]);
  a.refresh().click('Emprunter : Sentier des chênes');
  clock.advance(30 + 60);
  a.refresh().click('Rentrer');
  assert.match(a.text, /Camp de l’orée/);
  // Dans le Bois : la Place (Vallée) est fermée, le Camp ouvert.
  assert.match(engine.accessDenied('a', 'place') ?? '', /Tu es loin d’ici/);
  assert.equal(engine.accessDenied('a', 'camp'), undefined);
  a.click('Explorer : Nord');
  assert.match(a.lastPrivate ?? '', /Tu es loin d’ici/, 'l’ancienne interface de la Place ne répond plus');
  // Depuis le Camp, on revient par le même passage.
  const c = new Player(engine, 'a', 'camp', 'Alice');
  assert.ok(!c.hasSelect(/Se rendre/) || !c.options(/Se rendre/).some((o) => o.value === '0,1'), 'pas de trajet direct vers une autre zone');
  c.click('Emprunter : Sentier des chênes');
  clock.advance(30);
  c.refresh().click('Arriver');
  assert.equal(engine.accessDenied('a', 'place'), undefined);
});

/** Marche : trois régions qui se touchent (Vallée ← Bois → Prairie), chacune avec son salon. */
function marche(): WorldDef {
  const w = zones();
  const m = w.map!;
  m.movement = 'marche';
  m.width = 7;
  m.zones = [
    { id: 'vallee', name: 'La Vallée', emoji: '🌾', areas: [{ x: 0, y: 0, w: 2, h: 3 }], terrains: { plaine: 1 }, home: { x: 0, y: 1 }, building: 'place' },
    { id: 'bois', name: 'Le Bois', emoji: '🌲', areas: [{ x: 2, y: 0, w: 3, h: 3 }], terrains: { foret: 1 }, home: { x: 3, y: 1 }, building: 'camp', enterLabel: 'Entrer dans le bois', exitLabel: 'Sortir du bois' },
    { id: 'prairie', name: 'La Prairie', emoji: '🌼', description: 'Des herbes hautes à perte de vue.', areas: [{ x: 5, y: 0, w: 2, h: 3 }], terrains: { plaine: 1 } },
  ];
  m.passages = [];
  m.tiles = [
    { x: 0, y: 1, terrain: 'plaine', name: 'Place du village', building: 'place' },
    { x: 3, y: 1, terrain: 'foret', name: 'Camp de l’orée', building: 'camp' },
    { x: 1, y: 0, terrain: 'montagne' },
  ];
  return w;
}

test('marche : avancer, tourner, reculer sans attendre ; lisière, changement de salon, tourné en rond, fouiller tout de suite', () => {
  const w = marche();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /🧭 Tu regardes \*\*vers le nord\*\*/);
  assert.ok(['Tourner à gauche', 'Avancer', 'Tourner à droite', 'Reculer'].every((b) => a.buttons.includes(b)));
  assert.doesNotMatch(a.text, /[A-G][1-3]\b/, 'aucune coordonnée');
  assert.deepEqual(validateRendered(a.message), []);
  // Droite : on pivote vers l'est, sur place ; puis on avance d'un pas, tout de suite.
  const pos0 = engine.player('a')!.map?.pos;
  a.click('Tourner à droite');
  assert.equal(engine.player('a')!.map?.pos, pos0, 'tourner ne fait pas bouger');
  assert.match(a.text, /vers l’est/);
  assert.doesNotMatch(a.text, /Découverte/);
  a.click('Tourner à gauche');
  assert.match(a.text, /vers le nord/);
  a.click('Tourner à droite');
  a.click('Avancer');
  assert.match(a.text, /Découverte/);
  assert.match(a.text, /vers l’est/);
  assert.doesNotMatch(a.text, /retour dans/);
  // Devant : la lisière du Bois, et le bouton pour y entrer.
  assert.match(a.text, /\*\*Devant\*\* · 🌲 la lisière de \*\*Le Bois\*\*/);
  assert.ok(!a.buttons.includes('Avancer'), 'devant, le bouton de la lisière remplace « Avancer »');
  a.click('Entrer dans le bois');
  assert.deepEqual(a.lastEvents.find((e) => e.type === 'player.zone'), { type: 'player.zone', player: 'a', zone: 'bois', from: 'vallee', building: 'camp' });
  assert.match(engine.accessDenied('a', 'place') ?? '', /loin d’ici/);
  // Dans le Bois (même écran, testé depuis le Camp) : fouiller est immédiat, avec son délai.
  const c = new Player(engine, 'a', 'camp', 'Alice');
  assert.match(c.text, /^🌲 \*\*Le Bois\*\*/, 'le récit de l’arrivée attend dans le salon de la région');
  assert.ok(c.buttons.includes('Sortir du bois'));
  c.click('Fouiller les environs');
  assert.match(c.text, /Tu fouilles/);
  assert.equal(engine.state.players.a!.items.buche, 3);
  assert.ok(c.buttons.some((x) => /^Fouillé · encore/.test(x)));
  // On se promène dans le Bois, puis on ressort côté Vallée : tourné en rond.
  c.click('Avancer');
  c.click('Avancer');
  c.click('Reculer');
  c.click('Reculer');
  assert.match(c.text, /\*\*Derrière\*\* · 🌾 la lisière/);
  c.click('Sortir du bois');
  assert.match(c.text, /Tu as tourné en rond/);
  assert.equal(c.lastEvents.find((e) => e.type === 'player.zone')?.zone, 'vallee');
  // Retour au Bois, puis traversée jusqu'à la Prairie : un nouvel horizon.
  const b = new Player(engine, 'a', 'place', 'Alice');
  b.click('Entrer dans le bois');
  b.click('Avancer');
  assert.match(b.lastPrivate ?? '', /loin d’ici/, 'l’interface de la Place ne répond plus dans le Bois');
  const d = new Player(engine, 'a', 'camp', 'Alice');
  d.click('Avancer');
  d.click('Avancer');
  assert.match(d.text, /lisière de \*\*La Prairie\*\*/);
  d.click('Sortir du bois');
  assert.match(d.text, /🌼 \*\*La Prairie\*\*\n\*Des herbes hautes/);
  assert.doesNotMatch(d.text, /tourné en rond/);
  assert.match(engine.accessDenied('a', 'camp') ?? '', /loin d’ici/);
});

test('marche : entrer dans un lieu de sa case déplace dans son salon', () => {
  const engine = new Engine(marche(), undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('Tourner à droite');
  a.click('Avancer');
  a.click('Entrer dans le bois');
  a.click('Avancer');
  const c = new Player(engine, 'a', 'camp', 'Alice');
  assert.ok(!c.buttons.some((x) => /Entrer : Camp/.test(x)), 'pas de bouton pour le salon de la région où l’on est déjà');
});

test('quêtes du Royaume : en parcours, accomplies pour tous à la construction, chacun récupère sa part ; livrer rapporte, la réserve aide ; secours : replacer un joueur', () => {
  const w = world();
  // Réserve commune à la Place, gains par matériau livré, quête du panneau.
  w.buildings[0]!.modules = [{ type: 'inventory', id: 'reserve', name: 'Réserve', initial: { buche: 1 }, targets: {} } as never];
  w.buildings[0]!.screens.push({ id: 'quetes', name: 'Quêtes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'quest.board' } }] } as never);
  w.map!.reserve = { building: 'place', inventory: 'reserve' };
  w.map!.deliverRewards = [{ type: 'stat.add', stat: 'ecus', amount: 2 }];
  w.quests = {
    xpStat: 'xp',
    levels: [{ name: 'Novice', minXp: 0, weights: [1, 0, 0] }],
    offers: 1,
    rerollMinutes: 0,
    quests: [{ id: 'q1', name: 'Explorer', difficulty: 1, steps: [{ id: 's', kind: 'count', label: 'Explorer', tags: ['map:explore'], target: 1 }], rewards: [] }],
    royal: [
      { id: 'r1', name: 'La scierie', emoji: '🪚', goal: { type: 'built', building: 'scierie' }, site: 'scierie', description: 'Bâtissez la scierie.', rewards: [{ type: 'stat.add', stat: 'ecus', amount: 10 }] },
      { id: 'r2', name: 'Après la scierie', after: ['r1'], goal: { type: 'royalQuest', quest: 'r1' }, rewards: [] },
      { id: 'r3', name: 'Plus tard', after: ['r2'], goal: { type: 'stat', stat: 'ecus', op: 'gte', value: 9999 }, rewards: [] },
    ],
  };
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  for (const id of ['a', 'b']) engine.acceptOath(id);
  const b = new Player(engine, 'b', 'place', 'Bob').goto('quetes');
  assert.match(b.text, /Quêtes du Royaume/);
  assert.match(b.text, /🪚 La scierie/);
  assert.match(b.text, /Pas encore de chantier\. Il faudra : 3 🪵 Bûche/);
  assert.doesNotMatch(b.text, /Plus tard/, 'pas encore ouverte');
  // Alice ouvre le chantier, livre 1 bûche de la réserve puis 2 de son sac.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 2 }]);
  engine.adminReveal('a', 3, 2);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.choose(/Se rendre dans un lieu connu/, '3,2');
  clock.advance(20);
  a.refresh().click('Arriver');
  a.choose(/Ouvrir un chantier/, 'scierie');
  assert.match(b.refresh().text, /Chantier ouvert : 🪵 Bûche 0\/3/);
  a.choose(/Livrer au chantier/, 'reserve:buche');
  assert.match(a.text, /puises dans la réserve/);
  assert.equal(engine.player('a')!.stats.ecus, 0, 'rien gagné sur la réserve commune');
  const r = engine.interact('a', a.selectId(/Livrer au chantier/), ['sac:buche']);
  assert.equal(engine.player('a')!.stats.ecus, 4, '2 écus par bûche livrée de son sac');
  // Accomplie pour tous, en chaîne (r2 suit r1), annonce publique.
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Quête du Royaume accomplie : 🪚 La scierie/.test(e.text)));
  assert.ok(engine.snapshot().royal?.r1 && engine.snapshot().royal?.r2);
  b.refresh();
  assert.match(b.text, /Plus tard/);
  b.click('Récompense : La scierie');
  assert.equal(engine.player('b')!.stats.ecus, 10);
  assert.ok(!b.buttons.some((x) => /Récompense : La scierie/.test(x)), 'une seule fois');
  // Secours : replacer Bob sur une case.
  const placed = engine.adminPlace('b', 3, 2);
  assert.match(placed.summary, /D3/);
  assert.equal(engine.player('b')!.map!.pos, '3,2');
  assert.throws(() => engine.adminPlace('b', 2, 1), /infranchissable/);
});

test('quêtes du Royaume : un but déjà atteint est accompli au prochain tour d’horloge', () => {
  const w = world();
  w.quests = { xpStat: 'xp', levels: [{ name: 'N', minXp: 0, weights: [1, 0, 0] }], offers: 1, rerollMinutes: 0, quests: [], royal: [{ id: 'r', name: 'Riche', goal: { type: 'variable', variable: 'v', op: 'gte', value: 1 }, rewards: [] }] };
  w.variables = [{ id: 'v', name: 'V', initial: 0 }] as never;
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  assert.equal(engine.tick().length, 0);
  engine.setVariable('v', 1);
  assert.ok(engine.tick().some((e) => e.type === 'announce'));
  assert.ok(engine.snapshot().royal?.r);
});

test('lieux visibles seulement de près : refus et salon fermé de loin, ouverts à portée ; les lieux d’arrivée de région restent visibles', () => {
  const w = marche();
  w.map!.nearRadius = 0;
  const camp = w.buildings.find((b) => b.id === 'camp')!;
  w.buildings.push({ ...structuredClone(camp), id: 'atelier', name: 'Atelier' });
  w.map!.tiles.push({ x: 1, y: 2, terrain: 'plaine', name: 'Atelier', building: 'atelier' });
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  assert.equal(engine.isProximity('place'), false, 'lieu d’arrivée de la Vallée');
  assert.equal(engine.isProximity('camp'), false, 'lieu d’arrivée du Bois');
  assert.equal(engine.isProximity('atelier'), true);
  assert.deepEqual(engine.nearOf('a'), []);
  assert.match(engine.accessDenied('a', 'atelier') ?? '', /Tu es trop loin de Atelier/);
  assert.equal(engine.accessDenied('a', 'place'), undefined);
  // Sur sa case : le bot est prévenu, le lieu s'ouvre.
  const r = engine.adminPlace('a', 1, 2);
  assert.deepEqual(r.events.find((e) => e.type === 'player.near'), { type: 'player.near', player: 'a', buildings: ['atelier'] });
  assert.equal(engine.accessDenied('a', 'atelier'), undefined);
  // On s'éloigne : le lieu se referme (événement avec la liste vide).
  const back = engine.adminPlace('a', 0, 1);
  assert.deepEqual(back.events.find((e) => e.type === 'player.near'), { type: 'player.near', player: 'a', buildings: [] });
  // Portée d'une case : la case voisine suffit.
  w.map!.nearRadius = 1;
  const e2 = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  e2.acceptOath('b');
  assert.deepEqual(e2.nearOf('b'), ['atelier'], '(0,1) est voisine de (1,2)');
  w.map!.nearRadius = 9;
  assert.ok(validateWorld(w).some((i) => /portée des lieux visibles de près/.test(i.message)));
});

test('marche pas à pas : chaque pas dure, une forêt est longue, la fouille dure 20 s sur place, l’horloge fait arriver', () => {
  const w = marche();
  const m = w.map!;
  m.stepSec = 5;
  for (const t of m.terrains) {
    if (t.id === 'plaine') t.steps = 2;
    if (t.id === 'foret') Object.assign(t, { steps: 4, stepSec: 8 });
    if (t.investigate) t.investigate.durationSec = 20;
  }
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  const pos = () => engine.player('a')!.map?.pos;
  const start = pos();
  // Plaine → plaine : 2 pas de 5 s ; on ne quitte la case qu'au bout du dernier.
  a.click('Tourner à droite');
  assert.doesNotMatch(a.text, /Tu avances/, 'tourner est immédiat, sans pas');
  a.click('Avancer');
  assert.match(a.text, /👣 \*en chemin\*/);
  assert.doesNotMatch(a.text, /\d+\/\d+ pas|pas \d+\/\d+/);
  assert.equal(a.button('Reculer').disabled, true);
  assert.match(engine.interact('a', a.buttonId('Avancer'), []).notice ?? '', /encore 5 s/);
  clock.advance(5);
  // Pas intermédiaire fini : rien ne reste grisé, même sans que l'horloge soit passée…
  assert.notEqual(a.refresh().button('Avancer').disabled, true, 'boutons libres dès la fin du pas');
  // … et l'horloge libère l'attente (sinon le joueur resterait bloqué).
  engine.tick();
  assert.equal(engine.player('a')!.map!.busy, undefined);
  a.refresh().click('Avancer');
  assert.equal(pos(), start, 'encore sur la case');
  clock.advance(5);
  // Le clic suivant (ou l'horloge) fait arriver.
  engine.tick();
  assert.notEqual(pos(), start);
  assert.match(a.refresh().text, /Découverte/);
  // Changer de direction recommence le chemin.
  a.click('Reculer');
  clock.advance(5);
  a.refresh().click('Tourner à gauche');
  a.click('Avancer');
  assert.equal(engine.player('a')!.map!.stride!.done, 1, 'nouveau chemin');
  clock.advance(5);
  a.refresh();
  // La lisière : la traversée entière d'un coup, puis le bot suit (événement par l'horloge).
  const p2 = new Player(engine, 'a', 'place', 'Alice');
  engine.adminPlace('a', 1, 1);
  p2.refresh();
  // Face à l'est depuis (1,1) : la lisière du Bois est devant.
  p2.click('Tourner à droite');
  engine.player('a');
  const cross = p2.buttons.find((b) => /Entrer dans le bois/.test(b));
  assert.ok(cross, `bouton de lisière : ${p2.buttons.join(', ')}`);
  {
    p2.click('Entrer dans le bois');
    assert.match(p2.text, /Tu marches vers 🌲 Le Bois…/);
    clock.advance(60);
    const ev = engine.tick();
    assert.ok(ev.some((e) => e.type === 'player.zone' && e.zone === 'bois'));
  }
  // La fouille : 20 s, on attend sur place, puis les trouvailles.
  const c = new Player(engine, 'a', 'camp', 'Alice');
  engine.adminPlace('a', 3, 1);
  c.refresh();
  assert.ok(c.buttons.includes('Fouiller les environs (20 s)'), c.buttons.join(', '));
  {
    c.click('Fouiller les environs (20 s)');
    assert.match(c.text, /🔎 Tu fouilles les environs…/);
    assert.equal(c.button('Avancer').disabled, true);
    const before = engine.player('a')!.items.buche ?? 0;
    clock.advance(21);
    c.refresh().click('Avancer'); // le clic après l'attente donne d'abord le résultat de la fouille
    assert.equal(engine.player('a')!.items.buche, before + 3);
  }
});
