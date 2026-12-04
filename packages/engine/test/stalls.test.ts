import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

function world(): WorldDef {
  return {
    format: 'kingdom-world@1',
    id: 'test-echoppes',
    name: 'Test échoppes',
    settings: { maxActiveJobs: 1, bag: { capacity: 30 } },
    stats: [{ id: 'ecus', name: 'Écus', kind: 'currency', initial: 0, min: 0 }],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵' },
      { id: 'pain', name: 'Pain', emoji: '🍞' },
      { id: 'hache', name: 'Hache', emoji: '🪓', tool: { maxDurability: 10 } },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    buildings: [
      {
        id: 'place',
        name: 'Place du village',
        emoji: '⛲',
        modules: [{ type: 'stalls', id: 'echoppes', name: 'Échoppes', currency: 'ecus', buildCost: { buche: 2 }, buildPrice: 10, capacity: 20, maxListings: 1, taxPercent: 10, levels: [{ name: 'Grand étal', costs: { buche: 2 }, price: 5, capacity: 40, maxListings: 3 }] }],
        screens: [{ id: 'accueil', name: 'Accueil', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'stalls.market', stalls: 'echoppes' } }] }],
        homeScreen: 'accueil',
      },
    ],
  } as WorldDef;
}

test('échoppes : bâtir, ranger, mettre en vente ; un autre achète (même absent, le marchand est payé moins la taxe) ; limites', () => {
  assert.deepEqual(validateWorld(world()).filter((i) => i.level === 'error'), []);
  const engine = new Engine(world(), undefined, { now: new Clock().now, random: seeded() });
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 12 }, { type: 'item.give', item: 'pain', qty: 5 }, { type: 'item.give', item: 'hache', qty: 1 }, { type: 'stat.set', stat: 'ecus', value: 15 }]);
  engine.adminApply('b', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /Aucune échoppe encore/);
  a.click('Bâtir mon échoppe');
  assert.match(a.text, /Il faut :[\s\S]*2 🪵 Bûche[\s\S]*10 écus/);
  const built = engine.interact('a', a.buttonId('Construire maintenant'));
  assert.ok(built.events?.some((e) => e.type === 'announce' && /Alice ouvre son échoppe/.test(e.text)));
  a.refresh();
  assert.match(a.text, /L’échoppe d’Alice/);
  assert.equal(engine.player('a')!.stats.ecus, 5);
  assert.ok(!a.options(/Ranger un objet/).some((o) => o.value === 'hache'), 'les outils ne vont pas en échoppe');
  // Ranger 10 bûches, les mettre en vente à 3.
  let r = engine.interact('a', a.selectId(/Ranger un objet/), ['buche']);
  engine.interact('a', r.modal!.customId, ['10']);
  assert.equal(engine.player('a')!.items.buche, undefined);
  a.refresh();
  r = engine.interact('a', a.selectId(/Mettre en vente/), ['buche']);
  assert.deepEqual(r.modal!.fields.map((f) => f.value), ['10', '5']);
  r = engine.interact('a', r.modal!.customId, ['6', '3']);
  assert.match(r.notice ?? '', /6 × 🪵 Bûche en vente à 3 écus l’unité \(tu en gardes 4\)/);
  assert.match(a.refresh().text, /Bûche ×10 — 💰 \*\*6 en vente\*\* à \*\*3 écus\*\* l’unité \(4 gardés pour toi\)/);
  assert.deepEqual(validateRendered(a.message), []);
  // Bob achète 4 bûches au marché, Alice n'est pas là.
  const b = new Player(engine, 'b', 'place', 'Bob');
  assert.match(b.text, /Bûche ×6 — \*\*3 écus\*\* l’unité · L’échoppe d’Alice/);
  r = engine.interact('b', b.selectId(/Acheter/), ['a|buche']);
  assert.match(r.modal!.fields[0]!.label, /de 1 à 6/, 'seulement la part mise en vente');
  r = engine.interact('b', r.modal!.customId, ['4']);
  assert.match(r.notice ?? '', /Tu achètes 4 × 🪵 Bûche/);
  assert.equal(engine.player('b')!.items.buche, 4);
  assert.equal(engine.player('b')!.stats.ecus, 88);
  assert.equal(engine.player('a')!.stats.ecus, 5 + 11, '12 écus moins 10 % de taxe');
  assert.match(a.refresh().text, /Bob a acheté 4 × 🪵 Bûche pour 11 écus/);
  assert.match(a.text, /Bûche ×6 — 💰 \*\*2 en vente\*\*/, '6 rangées, dont 2 encore en vente');
  // Un seul objet différent en vente au niveau 1 ; agrandir l'échoppe en permet 3.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 2 }]);
  r = engine.interact('a', a.refresh().selectId(/Ranger un objet/), ['pain']);
  engine.interact('a', r.modal!.customId, ['2']);
  r = engine.interact('a', a.refresh().selectId(/Mettre en vente/), ['pain']);
  assert.match(r.notice ?? '', /1 objets différents en vente au plus/);
  assert.match(a.refresh().text, /Agrandir au niveau 2 \(Grand étal\)\*\* : 3 objets différents en vente, 40 rangés/);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 2 }]);
  r = engine.interact('a', a.buttonId(/Agrandir/), []);
  assert.match(r.notice ?? '', /niveau 2/);
  r = engine.interact('a', a.refresh().selectId(/Mettre en vente/), ['pain']);
  assert.ok(r.modal);
  // On reprend des bûches : la part en vente suit.
  r = engine.interact('a', a.refresh().selectId(/Reprendre dans ton sac/), ['buche']);
  engine.interact('a', r.modal!.customId, ['5']);
  assert.match(a.refresh().text, /Bûche ×1 — 💰 \*\*1 en vente\*\*/);
  // Capacité au niveau 2 : 40 objets rangés au plus (3 déjà rangés).
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 25 }]);
  r = engine.interact('a', a.refresh().selectId(/Ranger un objet/), ['pain']);
  assert.match(r.modal!.fields[0]!.label, /de 1 à 30/, '30 pains dans le sac, 37 places libres');
});

test('échoppes : visiter celle d’un habitant et y acheter ; message privé au marchand seulement s’il l’a demandé (non par défaut)', () => {
  const engine = new Engine(world(), undefined, { now: new Clock().now, random: seeded() });
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 12 }, { type: 'item.give', item: 'pain', qty: 3 }, { type: 'stat.set', stat: 'ecus', value: 15 }]);
  engine.adminApply('b', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('Bâtir mon échoppe').click('Construire maintenant');
  let r = engine.interact('a', a.selectId(/Ranger un objet/), ['pain']);
  engine.interact('a', r.modal!.customId, ['3']);
  r = engine.interact('a', a.refresh().selectId(/Mettre en vente/), ['pain']);
  engine.interact('a', r.modal!.customId, ['3', '7']);
  assert.ok(a.refresh().buttons.includes('Me prévenir des ventes en MP : non'), 'non par défaut');
  // Bob visite l'échoppe d'Alice et achète un pain : pas de message privé.
  const b = new Player(engine, 'b', 'place', 'Bob');
  assert.deepEqual(b.options(/Visiter l’échoppe/).map((o) => o.value), ['a']);
  b.choose(/Visiter l’échoppe/, 'a');
  assert.match(b.text, /🏪 L’échoppe d’Alice[\s\S]*Tenue par \*\*Alice\*\*[\s\S]*Pain ×3 — \*\*7 écus\*\* l’unité/);
  assert.deepEqual(validateRendered(b.message), []);
  r = engine.interact('b', b.selectId(/Acheter ici/), ['a|pain']);
  r = engine.interact('b', r.modal!.customId, ['1']);
  assert.ok(!r.events?.some((e) => e.type === 'player.dm'));
  // Alice demande à être prévenue : le prochain achat lui envoie un message privé.
  a.click('Me prévenir des ventes en MP : non');
  assert.ok(a.buttons.includes('Me prévenir des ventes en MP : oui'));
  r = engine.interact('b', b.refresh().selectId(/Acheter ici/), ['a|pain']);
  r = engine.interact('b', r.modal!.customId, ['2']);
  const dm = r.events?.find((e) => e.type === 'player.dm');
  assert.equal(dm?.type === 'player.dm' && dm.player, 'a');
  assert.match(dm?.type === 'player.dm' ? dm.text : '', /Bob\*\* a acheté 2 × 🍞 Pain dans L’échoppe d’Alice pour 14 écus \(13 écus pour toi après la taxe\)\. Il ne t’en reste plus/);
  assert.match(b.refresh().text, /Rien en vente pour l’instant/);
  b.click('Retour au marché');
  assert.match(b.text, /Le marché/);
});
