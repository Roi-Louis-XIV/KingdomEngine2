import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

const DAY = 24 * 3600;

function world(): WorldDef {
  return {
    format: 'kingdom-world@1',
    id: 'test-economie',
    name: 'Test économie',
    settings: { maxActiveJobs: 1 },
    stats: [{ id: 'ecus', name: 'Écus', kind: 'currency', initial: 0, min: 0, unit: 'écus' }],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵', baseValue: 2 },
      { id: 'minerai', name: 'Minerai', emoji: '⛏️', baseValue: 4 },
      { id: 'lingot', name: 'Lingot', emoji: '🔩', baseValue: 15 },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    economy: {
      currency: 'ecus',
      startTreasury: 100,
      mintPerActive: 50,
      crownPays: true,
      wealthTax: { above: 1000, percent: 10 },
      mint: { building: 'place', inventory: 'coffre', recipes: [{ inputs: { lingot: 1 }, coins: 40 }, { inputs: { minerai: 2 }, coins: 15 }], repair: { buche: 3, lingot: 1 }, repairRewards: [{ type: 'stat.add', stat: 'ecus', amount: 2 }] },
    },
    buildings: [
      {
        id: 'place',
        name: 'Place',
        modules: [
          { type: 'inventory', id: 'coffre', name: 'Coffre de la Monnaie', initial: {}, targets: { minerai: 4 } },
          { type: 'contracts', id: 'commandes', name: 'Commandes de la Monnaie', inventory: 'coffre', currency: 'ecus', batch: 4, bonusPercent: 0 },
          { type: 'buyback', id: 'rachat', name: 'Rachat', inventory: 'coffre', currency: 'ecus', prices: { minerai: 10 }, emptyFactor: 1, tiers: [], aboveFactor: 1, quantities: [1, 5] },
        ],
        screens: [
          { id: 'monnaie', name: 'Monnaie', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'economy.mint' } }] },
          { id: 'commandes', name: 'Commandes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'contracts.board', contracts: 'commandes' } }] },
          { id: 'vendre', name: 'Vendre', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'buyback.sell', buyback: 'rachat' } }] },
          {
            id: 'trone',
            name: 'Trône',
            blocks: [
              { type: 'text', text: '👑 Roi : {king.name}' },
              { type: 'notice' },
              { type: 'widget', widget: { kind: 'crown.throne' } },
              { type: 'buttons', buttons: [{ label: 'Bouton du Roi', style: 'primary', visibleIf: { type: 'king' }, rule: { onSuccess: { goto: 'monnaie' } } }, { label: 'Pour tous', rule: { onSuccess: { goto: 'monnaie' } } }] },
            ],
          },
        ],
        homeScreen: 'monnaie',
      },
    ],
  } as WorldDef;
}

function setup() {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  return { clock, engine };
}

test('économie : le monde de test est valide', () => {
  assert.deepEqual(validateWorld(world()).filter((i) => i.level === 'error'), []);
  const w = world();
  w.economy!.mint!.recipes = [{ inputs: { or: 1 }, coins: 0 }];
  assert.ok(validateWorld(w).some((i) => /objet inconnu : or/.test(i.message)));
});

test('frappe : chaque jour selon les habitants actifs, autant que le métal du coffre le permet', () => {
  const { clock, engine } = setup();
  engine.tick();
  assert.equal(engine.treasury(), 100, 'Trésor de départ');
  // Trois habitants actifs aujourd'hui, 2 lingots dans le coffre : 150 voulus, 80 possibles.
  for (const id of ['a', 'b', 'c']) {
    const p = new Player(engine, id, 'place', id.toUpperCase());
    engine.interact(id, p.goto('commandes').selectId(/Accepter une commande/), ['aucune']);
  }
  engine.adminStock('place', 'coffre', 'lingot', 2);
  clock.advance(DAY - 3600); // le lendemain, moins de 24 h après leur passage
  engine.tick();
  assert.equal(engine.treasury(), 180);
  assert.equal(engine.snapshot().inventories['place/coffre']!.lingot, undefined, 'le métal est consommé');
  const eco = engine.economy();
  assert.equal(eco.days.at(-1)!.crownIn.frappe, 80);
  assert.equal(eco.days.at(-2)!.actives, 3);
  assert.equal(eco.mintCapacity, 0);
  // Frappe royale à la main : 5 minerais → 2 fournées de 15.
  engine.adminStock('place', 'coffre', 'minerai', 5);
  assert.match(engine.adminMint(100).summary, /Frappe de 30 pièces \(le métal du coffre ne permettait pas plus que 30\)/);
  assert.throws(() => engine.adminMint(10), /pas assez de métal/);
});

test('Trésor public : il paie les commandes et les rachats des lieux sans propriétaire, et refuse quand il est vide', () => {
  const { engine } = setup();
  engine.tick();
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'minerai', qty: 20 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.goto('commandes');
  const id = a.options(/Accepter une commande/)[0]!.value;
  engine.interact('a', a.selectId(/Accepter une commande/), [id]);
  const r = engine.interact('a', a.refresh().buttonId(/Livrer 4/));
  assert.match(r.notice ?? '', /\+24 écus/);
  assert.equal(engine.treasury(), 76, 'payé par le Trésor');
  // Rachat payé par le Trésor ; Trésor vidé : refus.
  engine.adminTreasury('a', 'ecus', 76);
  a.goto('vendre').choose(/ressource/, 'minerai').click('×1');
  const v = engine.interact('a', a.button('Confirmer la vente').customId);
  assert.match(v.notice ?? '', /caisses de la Couronne sont vides/);
  assert.equal(engine.player('a')!.items.minerai, 16);
  const days = engine.economy().days.at(-1)!;
  assert.equal(days.crownOut.commandes, 24);
  assert.equal(days.crownOut.versements, 76);
});

test('impôt sur la fortune : chaque jour, au-delà du seuil, versé au Trésor', () => {
  const { clock, engine } = setup();
  engine.tick();
  engine.adminApply('riche', undefined, [{ type: 'stat.set', stat: 'ecus', value: 3000 }]);
  clock.advance(DAY);
  const ev = engine.tick();
  assert.equal(engine.player('riche')!.stats.ecus, 2800);
  assert.ok(ev.some((e) => e.type === 'player.dm' && /Impôt sur la fortune : −200/.test(e.text)));
  assert.equal(engine.economy().days.at(-1)!.crownIn.fortune, 200);
});

test('la presse casse : plus de frappe ; les habitants la réparent en livrant bois et métal', () => {
  const { clock, engine } = setup();
  engine.tick();
  engine.adminStock('place', 'coffre', 'lingot', 5);
  const br = engine.adminBreakPress();
  assert.ok(br.events.some((e) => e.type === 'announce' && /La presse de la Couronne est cassée[\s\S]*3 🪵 Bûche, 1 🔩 Lingot/.test(e.text)));
  assert.throws(() => engine.adminMint(40), /presse de la Couronne est cassée/);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 5 }, { type: 'item.give', item: 'lingot', qty: 1 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /La presse est cassée[\s\S]*🪵 Bûche : \*\*0\/3\*\* \(tu en as 5\)/);
  assert.deepEqual(validateRendered(a.message), []);
  // Personne n'est actif ce jour-là ; la frappe reprendra après la réparation.
  clock.advance(DAY);
  engine.tick();
  let r = engine.interact('a', a.refresh().selectId(/réparer la presse/), ['buche']);
  assert.match(r.notice ?? '', /Tu livres 3 × 🪵 Bûche/);
  r = engine.interact('a', a.refresh().selectId(/réparer la presse/), ['lingot']);
  assert.match(r.notice ?? '', /La presse est réparée/);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /presse de la Couronne est réparée[\s\S]*Merci à Alice/.test(e.text)));
  assert.equal(engine.player('a')!.stats.ecus, 8, '2 écus par objet livré');
  assert.match(engine.adminMint(40).summary, /Frappe de 40 pièces/);
  assert.match(a.refresh().text, /La presse tourne/);
});

test('entretien : l’impôt d’un bâtiment amélioré est majoré de 50 % par niveau', () => {
  const w = world();
  w.buildings[0]!.levels = [{ costs: {} }];
  w.buildings[0]!.modules.push({ type: 'lordship', id: 'titre', name: 'Titre', currency: 'ecus', price: 10, tax: 10 });
  w.buildings[0]!.screens.push({ id: 'titre', name: 'Titre', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'titre' } }] });
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  engine.interact('a', a.goto('titre').buttonId(/Acheter/));
  engine.adminLevel('place', 2);
  assert.match(a.refresh().text, /prochain impôt \(15 écus\)/);
  clock.advance(DAY);
  engine.interact('a', a.refresh().buttonId(/Arrêter/));
  engine.tick();
  assert.equal(engine.player('a')!.stats.ecus, 75);
  assert.ok((engine.economy().days.at(-1)!.crownIn['impôts'] ?? 0) + (engine.economy().days.at(-2)?.crownIn['impôts'] ?? 0) >= 15);
});

test('la Couronne : le Roi désigné, sa salle du trône, ses décrets annoncés, ses versements', () => {
  const { clock, engine } = setup();
  engine.tick();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 2000 }]);
  const b = new Player(engine, 'b', 'place', 'Bob');
  b.goto('trone');
  assert.match(b.text, /👑 Roi : personne/);
  assert.match(b.text, /Le trône est vide/);
  const k = engine.adminSetKing('louis', 'Louis XIV');
  assert.ok(k.events.some((e) => e.type === 'king' && e.player === 'louis'));
  assert.ok(k.events.some((e) => e.type === 'announce' && /Louis XIV est couronné Roi/.test(e.text)));
  b.refresh();
  assert.match(b.text, /👑 Roi : Louis XIV/);
  assert.match(b.text, /Seul \*\*Sa Majesté Louis XIV\*\* entre ici/);
  assert.ok(!b.buttons.some((x) => /Bouton du Roi/.test(x)), 'bouton réservé au Roi');
  // Le Roi dans sa salle du trône.
  const roi = new Player(engine, 'louis', 'place', 'Louis XIV');
  roi.goto('trone');
  assert.match(roi.text, /La salle du trône — Sa Majesté Louis XIV[\s\S]*Trésor de la Couronne : 100 écus[\s\S]*Impôt sur la fortune \(% par jour\) : \*\*10 %\*\*[\s\S]*À la Couronne : Place/);
  assert.ok(roi.buttons.some((x) => /Bouton du Roi/.test(x)));
  assert.deepEqual(validateRendered(roi.message), []);
  // Décret : impôt sur la fortune à 20 %, annoncé.
  let r = engine.interact('louis', roi.selectId(/Promulguer un décret/), ['wealthPercent']);
  r = engine.interact('louis', r.modal!.customId, ['20']);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Décret royal\*\* de Sa Majesté Louis XIV : l’impôt sur la fortune passe à \*\*20 %\*\* par jour, au-delà de 1000 écus/.test(e.text)));
  clock.advance(DAY);
  engine.tick();
  assert.equal(engine.player('a')!.stats.ecus, 1800, '20 % de 1000');
  // Hors limites : refusé.
  r = engine.interact('louis', roi.refresh().selectId(/Promulguer un décret/), ['wealthPercent']);
  assert.match(engine.interact('louis', r.modal!.customId, ['90']).notice ?? '', /de 0 à 50/);
  // Versement à Bob depuis la salle du trône.
  r = engine.interact('louis', roi.refresh().selectId(/Verser du Trésor/), ['b']);
  r = engine.interact('louis', r.modal!.customId, ['50', 'pour ta bravoure']);
  assert.ok(r.events?.some((e) => e.type === 'player.dm' && e.player === 'b' && /Sa Majesté Louis XIV te verse \*\*50 écus\*\*[\s\S]*pour ta bravoure/.test(e.text)));
  assert.equal(engine.player('b')!.stats.ecus, 50);
  // Les autres ne voient aucune commande du trône.
  assert.throws(() => b.refresh().selectId(/Promulguer un décret/));
  // Rapport du Studio.
  const rep = engine.crownReport();
  assert.equal(rep.king?.name, 'Louis XIV');
  assert.equal(rep.rates.find((x) => x.key === 'wealthPercent')!.value, 20);
  assert.equal(rep.rates.find((x) => x.key === 'wealthPercent')!.base, 10);
  assert.equal(rep.history[0]!.key, 'wealthPercent');
  // Décrets du Studio : prix des titres et impôt des propriétaires.
  assert.match(engine.adminDecree('titlePricePercent', 150).summary, /titres de propriété se vendent désormais à 150 %/);
  assert.throws(() => engine.adminDecree('inconnu', 1), /Décret inconnu/);
  // Trône vidé : le rôle est retiré à l'ancien Roi.
  assert.ok(engine.adminSetKing(null).events.some((e) => e.type === 'king' && e.player === null && e.previous === 'louis'));
});

test('décrets : prix des titres et impôt des propriétaires appliqués', () => {
  const w = world();
  w.buildings[0]!.modules.push({ type: 'lordship', id: 'titre', name: 'Titre', currency: 'ecus', price: 100, tax: 10 });
  w.buildings[0]!.screens.push({ id: 'titre', name: 'Titre', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'titre' } }] });
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.adminDecree('titlePricePercent', 200);
  engine.adminDecree('ownerTaxPercent', 50);
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 250 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.goto('titre');
  assert.match(a.text, /200 écus, versés à la Couronne/);
  engine.interact('a', a.buttonId(/Acheter/));
  assert.equal(engine.player('a')!.stats.ecus, 50);
  assert.match(a.refresh().text, /prochain impôt \(5 écus\)/);
});
