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
      { id: 'parchemin', name: 'Parchemin du charpentier', emoji: '📜', consumable: { effects: [{ type: 'knowledge.learn', knowledge: 'charpente' }] } },
    ],
    knowledge: [
      { id: 'charpente', name: 'Charpente', emoji: '🪚', kind: 'recette', description: 'Transformer les bûches en planches.' },
      { id: 'oubliee', name: 'Recette oubliée' },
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
              { id: 'charpente', name: 'Faire une charpente', durationSec: 0, cooldownSec: 0, costs: [{ type: 'item.take', item: 'buche', qty: 2 }], rolls: 1, when: { type: 'knows', knowledge: 'charpente' }, results: [{ weight: 1, label: '1 pierre', actions: [{ type: 'item.give', item: 'pierre', qty: 1 }] }] },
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
          { id: 'carnet', name: 'Carnet', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'recipes.book' } }] },
        ],
        homeScreen: 'accueil',
      },
    ],
  } as WorldDef;
}

test('niveaux : monde valide', () => {
  assert.deepEqual(validateWorld(world()).filter((i) => i.level === 'error'), []);
  assert.ok(validateWorld(world()).some((i) => /Recette oubliée/.test(i.where) && /personne ne pourra/.test(i.message)), 'recette impossible à apprendre signalée');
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
  assert.match(a.text, /il faut Atelier au niveau 2 \(aujourd’hui 1\) : 🔨 Améliorer/i, 'réservé au niveau 2');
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
  assert.doesNotMatch(b.text, /il faut Atelier au niveau/i);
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

test('recettes : un travail réservé à une recette, le parchemin l’apprend (une fois), le carnet l’explique ; le codex dit d’où vient chaque objet', async () => {
  const engine = new Engine(world(), undefined, { now: new Clock().now, random: seeded() });
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'parchemin', qty: 2 }, { type: 'item.give', item: 'buche', qty: 2 }]);
  const a = new Player(engine, 'a', 'atelier', 'Alice');
  assert.match(a.text, /Il faut d’abord trouver la recette : Charpente/i);
  assert.match(a.goto('carnet').text, /Carnet de recettes[\s\S]*Tu connais 0 recette/);
  a.goto('sac').choose(/Choisir un objet à consommer/, 'parchemin');
  a.click('Lire ce parchemin');
  assert.match(a.text, /Parchemin du charpentier lu ![\s\S]*Recette apprise : \*\*🪚 Charpente/);
  a.choose(/Choisir un objet à consommer/, 'parchemin');
  a.click('Lire ce parchemin');
  assert.match(a.text, /Tu connais déjà cette recette/);
  assert.equal(engine.player('a')!.items.parchemin, 1, 'pas consommé pour rien');
  const c = a.goto('carnet');
  assert.match(c.text, /## 🪚 Charpente/);
  assert.match(c.text, /Travail « Faire une charpente »[\s\S]*Il faut : 2 🪵 Bûche/);
  assert.deepEqual(validateRendered(c.message), []);
  a.goto('accueil');
  assert.doesNotMatch(a.text, /trouver la recette/i);
  // Codex : d'où vient la bûche, à quoi sert le parchemin, ce que débloque la recette.
  const { itemSources, itemUses, knowledgeSources } = await import('../src/index.ts');
  const src = itemSources(world(), 'buche');
  assert.ok(src.some((e) => /Couper du bois/.test(e.how)));
  assert.ok(src.some((e) => /Abattre un chêne/.test(e.how) && e.conditions.some((x) => /Atelier niveau ≥ 2/.test(x))));
  assert.ok(itemUses(world(), 'parchemin').some((e) => /apprend Charpente/.test(e.how)));
  assert.ok(knowledgeSources(world(), 'charpente').some((e) => /Parchemin du charpentier/.test(e.how)));
});
