import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

/** Un atelier : du bois à couper, une réserve limitée, deux niveaux d'amélioration ; un sac de 10 objets. */
function world(): WorldDef {
  return {
    format: 'kingdom-world@1',
    id: 'test-niveaux',
    name: 'Test niveaux',
    settings: { maxActiveJobs: 1, bag: { capacity: 10 } },
    stats: [{ id: 'ecus', name: 'Écus', kind: 'currency', initial: 100, min: 0 }],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵' },
      { id: 'pierre', name: 'Pierre', emoji: '🪨' },
      { id: 'lettre', name: 'Lettre', emoji: '✉️', bulk: 0 },
      { id: 'sac', name: 'Sac de cuir', emoji: '🎒', bagBonus: 20 },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    buildings: [
      {
        id: 'atelier',
        name: 'Atelier',
        emoji: '🪓',
        modules: [
          { type: 'inventory', id: 'stock', name: 'Réserve', initial: { buche: 3 }, targets: {}, max: 5 },
          {
            type: 'activity',
            id: 'travaux',
            name: 'Travaux',
            activities: [
              { id: 'couper', name: 'Couper du bois', durationSec: 60, cooldownSec: 0, costs: [], rolls: 1, results: [{ weight: 1, label: '4 bûches', actions: [{ type: 'item.give', item: 'buche', qty: 4 }] }] },
              { id: 'chene', name: 'Abattre un chêne', durationSec: 60, cooldownSec: 0, costs: [], rolls: 1, when: { type: 'buildingLevel', building: 'atelier', op: 'gte', value: 2 }, results: [{ weight: 1, label: '1 bûche', actions: [{ type: 'item.give', item: 'buche', qty: 1 }] }] },
            ],
          },
          {
            type: 'shop',
            id: 'boutique',
            name: 'Boutique',
            inventory: 'stock',
            currency: 'ecus',
            offers: [{ id: 'buche', name: 'Bûche', emoji: '🪵', stockItem: 'buche', price: 1, effects: [], takeaway: { item: 'buche', surcharge: 0 }, when: { type: 'buildingLevel', building: 'atelier', op: 'gte', value: 2 } }],
          },
        ],
        levels: [
          { name: 'Atelier agrandi', costs: { pierre: 2 }, speed: 0.5, yield: 1.5, max: { stock: 20 } },
          { name: 'Grand atelier', costs: { pierre: 5 } },
        ],
        screens: [
          { id: 'accueil', name: 'Accueil', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'activity.board', activity: 'travaux' } }] },
          { id: 'sac', name: 'Sac', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'player.consumables', all: true } }] },
          { id: 'ameliorer', name: 'Améliorer', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'building.upgrade' } }] },
          { id: 'boutique', name: 'Boutique', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'shop.catalog', shop: 'boutique' } }] },
        ],
        homeScreen: 'accueil',
      },
    ],
  } as WorldDef;
}

test('niveaux : monde valide', () => {
  assert.deepEqual(validateWorld(world()).filter((i) => i.level === 'error'), []);
  const bad = world();
  bad.buildings[0]!.levels![0]!.max = { inconnu: 3 };
  assert.ok(validateWorld(bad).some((i) => /inventaire inconnu/.test(i.message)));
});

test('sac : une trouvaille trop grosse est gardée en partie (le reste perdu, et dit) ; jeter fait de la place ; un sac de cuir l’agrandit', () => {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 8 }, { type: 'item.give', item: 'lettre', qty: 5 }]);
  const a = new Player(engine, 'a', 'atelier', 'Alice');
  a.click('Lancer');
  clock.advance(60);
  a.refresh().click(/Récupérer/);
  assert.equal(engine.player('a')!.items.buche, 2, 'les lettres ne prennent pas de place : 8 pierres + 2 bûches');
  assert.match(a.text, /sac plein : 2 × 🪵 Bûche perdus/);
  // Le sac s'affiche, plein ; on jette 3 pierres.
  a.goto('sac');
  assert.match(a.text, /Sac : 10\/10\*\* — plein/);
  const r = engine.interact('a', a.selectId(/Jeter un objet/), ['pierre']);
  assert.ok(r.modal);
  engine.interact('a', r.modal!.customId, ['3']);
  assert.equal(engine.player('a')!.items.pierre, 5);
  // Un sac de cuir : +20 places, et il fait de la place pour lui-même.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'sac', qty: 1 }]);
  assert.match(a.refresh().text, /Sac : 8\/30/);
});

test('améliorer : chantier collectif, niveau 2 (stock plus grand, travaux plus rapides et plus rentables, nouveaux travaux et articles), annonce ; stock max respecté', () => {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  // Stock max 5 : le réassort du Studio s'arrête au plafond.
  assert.match(engine.adminStock('atelier', 'stock', 'buche', 10), /réserve : 5/);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 1 }]);
  engine.adminApply('b', undefined, [{ type: 'item.give', item: 'pierre', qty: 3 }]);
  const a = new Player(engine, 'a', 'atelier', 'Alice');
  assert.match(a.text, /Atelier est au niveau 1/, 'réservé au niveau 2');
  assert.match(a.text, /⏱️ 1 min/);
  a.goto('ameliorer');
  assert.match(a.text, /Niveau \*\*1\*\*/);
  assert.match(a.text, /Niveau 2 · Atelier agrandi/);
  assert.match(a.text, /durée −50 %/);
  assert.deepEqual(validateRendered(a.message), []);
  a.choose(/Livrer pour l’amélioration/, 'pierre');
  assert.match(a.text, /Pierre : 1\/2/);
  const b = new Player(engine, 'b', 'atelier', 'Bob').goto('ameliorer');
  const r = engine.interact('b', b.selectId(/Livrer pour l’amélioration/), ['pierre']);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Atelier\*\* passe au niveau 2/.test(e.text)));
  assert.equal(engine.player('b')!.items.pierre, 2, 'seulement ce qui manquait');
  assert.equal(engine.snapshot().levels?.atelier, 2);
  b.refresh();
  assert.match(b.text, /Niveau \*\*2\*\* · Atelier agrandi/);
  assert.match(b.text, /Niveau 3 · Grand atelier/);
  // Niveau 2 : nouveaux travaux, plus rapides, plus rentables ; l'article réservé apparaît ; le stock monte à 20.
  b.goto('accueil');
  assert.doesNotMatch(b.text, /Atelier est au niveau 1/);
  assert.match(b.text, /⏱️ 30 s/);
  b.click('Lancer');
  clock.advance(30);
  b.refresh().click(/Récupérer/);
  assert.equal(engine.player('b')!.items.buche, 6, '4 × 1,5');
  assert.match(b.goto('boutique').text, /Bûche/);
  assert.match(engine.adminStock('atelier', 'stock', 'buche', 30), /réserve : 20/);
  // Studio : fixer le niveau.
  assert.match(engine.adminLevel('atelier', 3).summary, /niveau 3/);
  assert.throws(() => engine.adminLevel('atelier', 4), /Niveau de 1 à 3/);
});
