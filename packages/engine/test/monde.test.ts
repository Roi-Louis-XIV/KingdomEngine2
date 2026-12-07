import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, validateWorld } from '../src/index.ts';
import { type Ctx, applyAction, bagCapacity } from '../src/rules.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, march, seeded } from './harness.ts';
import type { WorldDef } from '../src/model.ts';
import { mondeWorld } from './monde-fixture.ts';

function setup(extra: { wild?: boolean } = {}) {
  const clock = new Clock();
  let n = 0;
  const engine = new Engine(mondeWorld(extra), undefined, { now: clock.now, random: seeded(), newId: () => `s${++n}` });
  for (const id of ['a', 'b']) engine.acceptOath(id);
  return { engine, clock };
}
const give = (engine: Engine, p: string, item: string, qty: number) => engine.adminApply(p, undefined, [{ type: 'item.give', item, qty }]);
const pos = (engine: Engine, p: string) => engine.player(p)?.map?.pos;

test('monde : valide ; un modèle reproductible n’a pas de salon', () => {
  const w = mondeWorld();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  assert.deepEqual(validateWorld(mondeWorld({ wild: true })).filter((i) => i.level === 'error'), []);
  const { engine } = setup();
  assert.equal(engine.isUnbuilt('camp'), true);
  assert.equal(engine.isUnbuilt('sortie-nord'), false);
});

test('village : menus des bâtiments, des sorties et des lots ; aller dans une sortie, puis prendre la route', () => {
  const { engine } = setup();
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /📍 🏘️ Le Village/);
  assert.deepEqual(validateRendered(a.message), []);
  assert.deepEqual(a.options(/Sorties du village/).map((o) => o.value), ['sortie-nord', 'sortie-sud']);
  assert.match(a.options(/Sorties du village/)[0]!.description ?? '', /Simple chemin · vers La Région Nord/);
  assert.deepEqual(a.options(/Lots à bâtir/).map((o) => o.label), ['Le lot de la taverne']);
  // Aller à la sortie Nord : le bot l'y emmène (salon de la sortie).
  const r = engine.interact('a', a.selectId(/Sorties du village/), ['sortie-nord']);
  assert.ok(r.events?.some((e) => e.type === 'player.goto' && e.building === 'sortie-nord'));
  assert.equal(pos(engine, 'a'), '3,2');
  const s = new Player(engine, 'a', 'sortie-nord', 'Alice');
  assert.match(s.text, /Simple sortie du village/);
  assert.match(s.text, /La route mène vers 🌲 \*\*La Région Nord\*\*/);
  s.click('Prendre la route du nord');
  assert.ok(s.lastEvents.some((e) => e.type === 'player.zone' && (e as { zone?: string }).zone === 'nord' && e.building === 'refuge'), 'le bot emmène dans le salon de la région');
  assert.equal(pos(engine, 'a'), '3,0');
});

test('région : points de collecte, récolte à la main avec rendement et essence, retour au village', () => {
  const { engine, clock } = setup();
  engine.adminPlace('a', 3, 0);
  const a = new Player(engine, 'a', 'refuge', 'Alice');
  assert.match(a.text, /📍 🌲 La Région Nord/);
  const opts = a.options(/Aller vers un lieu de la région/);
  assert.deepEqual(opts.map((o) => o.label), ['Forêt de chênes', 'Forêt de bouleaux'], 'la grotte cachée n’apparaît pas');
  a.choose(/Aller vers un lieu de la région/, 't:1,0');
  assert.match(a.text, /📍 🌲 La Région Nord › 🌳 Forêt de chênes/);
  assert.match(a.text, /rendement \+50 %/);
  assert.match(a.text, /donne : 🪵 Bûche de chêne/);
  a.click(/Ramasser du bois \(20 s\)/);
  assert.match(a.text, /Ramasser du bois : Forêt de chênes…/);
  assert.equal(a.button(/Retour à la région/).disabled, true, 'on attend sur place');
  clock.advance(20);
  engine.tick();
  assert.equal(engine.player('a')!.items.buche_chene, 3, '2 bûches × 1,5, de chêne');
  a.refresh();
  assert.match(a.text, /Récolte terminée : Forêt de chênes/);
  assert.match(a.button(/Récolté · encore/).label, /encore 5 min/);
  a.click('Retour à la région');
  assert.equal(pos(engine, 'a'), '3,0');
  a.click(/Retour au village \(Sortie Nord\)/);
  assert.ok(a.lastEvents.some((e) => e.type === 'player.zone' && (e as { zone?: string }).zone === 'village'));
  assert.ok(a.lastEvents.some((e) => e.type === 'player.goto' && e.building === 'sortie-nord'));
  assert.equal(pos(engine, 'a'), '3,2');
});

test('instances : deux camps de bûcherons sur deux forêts, chacun son stock, son rendement, son essence, son propriétaire', () => {
  const { engine } = setup();
  give(engine, 'a', 'pierre', 2);
  engine.adminPlace('a', 3, 0);
  const a = new Player(engine, 'a', 'refuge', 'Alice');
  a.choose(/Aller vers un lieu de la région/, 't:1,0');
  a.choose(/Ouvrir un chantier ici/, 'camp');
  const r = engine.interact('a', a.selectId(/Livrer au chantier/), ['sac:pierre']);
  assert.ok(r.events?.some((e) => e.type === 'building.built' && e.building === 'camp~1'));
  a.refresh();
  // L'autre forêt : un second camp, indépendant.
  a.click('Retour à la région');
  a.choose(/Aller vers un lieu de la région/, 't:5,0');
  a.choose(/Ouvrir un chantier ici/, 'camp');
  engine.interact('a', a.selectId(/Livrer au chantier/), ['sac:pierre']);
  const w = engine.world;
  const c1 = w.buildings.find((b) => b.id === 'camp~1')!;
  const c2 = w.buildings.find((b) => b.id === 'camp~2')!;
  assert.equal(c1.name, 'Camp de bûcherons — Forêt de chênes');
  assert.equal(c2.name, 'Camp de bûcherons — Forêt de bouleaux');
  assert.equal(engine.isUnbuilt('camp~1'), false);
  const snap = engine.snapshot();
  assert.deepEqual(snap.inventories['camp~1/stock'], { buche: 5 });
  assert.deepEqual(snap.inventories['camp~2/stock'], { buche: 5 });
  // Travaux : chaque camp donne l'essence de sa forêt, avec son rendement.
  const p1 = new Player(engine, 'a', 'camp~1', 'Alice');
  p1.click('Lancer');
  assert.equal(engine.player('a')!.items.buche_chene, 3, 'chêne, +50 %');
  assert.match(p1.text, /Forêt de chênes : \+50 %/);
  const p2 = new Player(engine, 'a', 'camp~2', 'Alice');
  p2.click('Lancer');
  assert.equal(engine.player('a')!.items.buche_bouleau, 2, 'bouleau, rendement normal');
  // Propriété : on achète un camp, l'autre reste libre.
  p1.goto('titre');
  p1.click(/Acheter/);
  const lords = engine.snapshot().lords ?? {};
  assert.equal(lords['camp~1']?.player, 'a');
  assert.equal(lords['camp~2']?.player, undefined);
  // Persistance après redémarrage : les instances reviennent avec leur état.
  const again = new Engine(mondeWorld(), engine.snapshot(), { now: () => Date.now() });
  assert.ok(again.world.buildings.some((b) => b.id === 'camp~2'));
  assert.equal(again.snapshot().lords?.['camp~1']?.player, 'a');
  assert.deepEqual(validateRendered(p2.message), []);
});

test('instances : une ancienne copie écrite dans le contenu devient une instance (même identifiant)', () => {
  const w = mondeWorld();
  const state = new Engine(w).snapshot();
  state.map = { built: { 'camp-nord': { x: 1, y: 0, by: 'a', at: 1 } } };
  state.inventories['camp-nord/stock'] = { buche: 9 };
  const e = new Engine(w, state);
  assert.equal(e.snapshot().map!.instances!['camp-nord']!.template, 'camp');
  assert.ok(e.world.buildings.some((b) => b.id === 'camp-nord'));
  assert.deepEqual(e.snapshot().inventories['camp-nord/stock'], { buche: 9 }, 'sa réserve est gardée');
});

test('village : un lot à bâtir, puis le bâtiment apparaît dans le menu des bâtiments', () => {
  const { engine } = setup();
  give(engine, 'a', 'pierre', 1);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.choose(/Lots à bâtir/, '4,3');
  assert.match(a.text, /Un emplacement libre/);
  a.choose(/Ouvrir un chantier ici/, 'taverne');
  engine.interact('a', a.selectId(/Livrer au chantier/), ['sac:pierre']);
  // Le lot porte maintenant la taverne : retour au menu du village.
  assert.deepEqual(a.refresh().options(/bâtiment du village/).map((o) => o.value), ['taverne']);
  assert.ok(!a.hasSelect(/Lots à bâtir/), 'plus de lot libre');
});

test('secrets : la grotte cachée se découvre en fouillant ; la galerie demande une torche et révèle un filon', () => {
  const { engine, clock } = setup();
  engine.adminPlace('a', 3, 5);
  const a = new Player(engine, 'a', 'ponton', 'Alice');
  a.goto('carte');
  a.click(/Fouiller/);
  assert.match(a.text, /Découverte : La grotte aux cristaux/);
  assert.ok(engine.snapshot().map!.spots!['3,5'], 'connue de tout le Royaume');
  // Bob la voit dans le menu de la région.
  engine.adminPlace('b', 3, 6);
  const b = new Player(engine, 'b', 'ponton', 'Bob');
  assert.ok(b.options(/Aller vers un lieu/).some((o) => o.label === 'La grotte aux cristaux'));
  b.choose(/Aller vers un lieu/, 't:3,5');
  b.click(/Explorer \(10 s\)/);
  assert.match(b.text, /il te faut une torche/);
  give(engine, 'b', 'torche', 1);
  b.refresh().click(/Explorer \(10 s\)/);
  clock.advance(10);
  engine.tick();
  b.refresh();
  assert.equal(engine.player('b')!.items.cristal, 1);
  assert.equal(engine.player('b')!.items.torche, undefined, 'la torche s’est consumée');
  assert.match(b.text, /Découverte : Le filon profond/);
  b.click('Retour à la région');
  assert.ok(b.options(/Aller vers un lieu/).some((o) => o.label === 'Le filon profond'));
});

test('déplacements : impossible de rejoindre directement un lieu d’une autre région', () => {
  const { engine } = setup();
  const a = new Player(engine, 'a', 'place', 'Alice');
  const r = engine.interact('a', a.selectId(/Sorties du village/), ['refuge']);
  assert.match(r.notice ?? '', /passe par une sortie/);
});

test('charrettes : on ne cumule pas deux charrettes ; on ne se défait pas de la sienne si le sac déborde', () => {
  const { engine } = setup();
  give(engine, 'a', 'charrette', 1);
  give(engine, 'a', 'grande_charrette', 1);
  give(engine, 'a', 'sac_cuir', 1);
  const w = engine.world;
  const state = engine.snapshot();
  const p = state.players.a!;
  // 20 de base + sac 10 + la meilleure charrette 60 (pas 30 + 60).
  assert.equal(bagCapacity(w, p), 90);
  p.items.pierre = 85;
  const ctx = { world: w, state, playerId: 'a', player: p, building: w.buildings[0]!, now: 0, changes: [], events: [] } as unknown as Ctx;
  assert.throws(() => applyAction(ctx, { type: 'item.give', item: 'pierre', qty: 10 }), /sac/i);
  // Se défaire de la petite charrette : rien ne change (la grande compte).
  applyAction(ctx, { type: 'item.take', item: 'charrette', qty: 1 });
  assert.equal(bagCapacity(w, p), 90);
  // De la grande : le sac déborderait.
  assert.throws(() => applyAction(ctx, { type: 'item.take', item: 'grande_charrette', qty: 1 }), /déborderait/);
});

test('expéditions : partir depuis la région, marcher au-delà de la carte (terres générées et gardées), rentrer', () => {
  const { engine } = setup({ wild: true });
  engine.adminPlace('a', 3, 0);
  const a = new Player(engine, 'a', 'refuge', 'Alice');
  a.goto('expe');
  assert.match(a.text, /🧭 Expéditions/);
  assert.match(a.text, /🎒 Sac : \*\*0\/20\*\*/);
  a.click(/Partir en exploration depuis La Région Nord/);
  assert.match(a.text, /Expédition en cours/);
  assert.match(a.text, /Tu regardes \*\*vers le nord\*\*/);
  // Pendant l'expédition, les menus du quotidien sont fermés.
  const hub = new Player(engine, 'a', 'refuge', 'Alice');
  assert.match(hub.text, /Tu es en expédition/);
  // Au nord du refuge : le bord de la carte… et au-delà, des terres générées.
  let steps = 0;
  while (steps < 3 && a.buttons.includes('Avancer') && !a.button('Avancer').disabled) {
    a.click('Avancer');
    steps++;
  }
  const p = engine.player('a')!.map!;
  assert.ok(Number(p.pos!.split(',')[1]) < 0, `au-delà du bord (${p.pos})`);
  const wild = engine.snapshot().map!.wild!;
  assert.ok(wild[p.pos!], 'la case vue est gardée dans le monde commun');
  assert.equal(engine.zoneOfPlayer('a'), 'nord', 'on reste dans la Région Nord (son salon vocal)');
  assert.deepEqual(validateRendered(a.message), []);
  // Rentrer : retour au point de départ, fin de l'expédition.
  a.click(/Rentrer au point de départ/);
  assert.equal(engine.player('a')!.map!.pos, '3,0');
  assert.equal(engine.player('a')!.map!.expedition, undefined);
  assert.match(a.refresh().text, /De retour d’expédition/);
});

test('terres sauvages : même monde pour tous, cohérent (de grands ensembles), et inchangé une fois vu', async () => {
  const { terrainAt } = await import('../src/map.ts');
  const w1 = mondeWorld({ wild: true });
  const w2 = mondeWorld({ wild: true });
  const m1 = w1.map!;
  const m2 = w2.map!;
  let same = 0;
  let pairs = 0;
  for (let y = -30; y < 0; y++)
    for (let x = -10; x < 20; x++) {
      assert.equal(terrainAt(m1, x, y).id, terrainAt(m2, x, y).id, 'reproductible');
      pairs++;
      if (terrainAt(m1, x, y).id === terrainAt(m1, x + 1, y).id) same++;
    }
  assert.ok(same / pairs > 0.6, `voisins semblables : ${Math.round((same / pairs) * 100)} %`);
  // Une case vue ne change plus, même si les réglages changent ensuite.
  const { engine } = setup({ wild: true });
  engine.adminPlace('a', 3, -4);
  const seen = engine.snapshot();
  const t0 = seen.map?.wild?.['3,-4'] ?? terrainAt(engine.world.map!, 3, -4).id;
  const w3 = mondeWorld({ wild: true });
  w3.map!.wild!.biomes = [{ terrain: 'colline' }];
  w3.map!.wild!.sea = undefined;
  w3.map!.wild!.river = undefined;
  const e3 = new Engine(w3, { ...seen, map: { ...seen.map, wild: { ...(seen.map?.wild ?? {}), '3,-4': t0 } } });
  assert.equal(terrainAt(e3.world.map!, 3, -4).id, t0);
  assert.equal(terrainAt(e3.world.map!, 3, -40).id, 'colline', 'le reste suit les nouveaux réglages');
});

test('terres sauvages : un point de collecte se découvre en fouillant ; deux découvreurs, un seul point', async () => {
  const { terrainAt } = await import('../src/map.ts');
  const { wildSpotAt } = await import('../src/wild.ts');
  const { engine } = setup({ wild: true });
  const m = engine.world.map!;
  let at: { x: number; y: number } | undefined;
  for (let y = -1; y > -60 && !at; y--) for (let x = -20; x < 26 && !at; x++) if (!terrainAt(m, x, y).blocked && wildSpotAt(m, x, y, terrainAt(m, x, y).id)) at = { x, y };
  assert.ok(at, 'un point caché quelque part');
  for (const id of ['a', 'b']) {
    engine.adminPlace(id, 3, 0);
    const p = new Player(engine, id, 'refuge', id);
    p.goto('expe').click(/Partir en exploration/);
    engine.adminPlace(id, at!.x, at!.y);
    p.refresh().click(/Fouiller/);
    if (id === 'a') assert.match(p.text, /Découverte : Chênaie sauvage/);
    else assert.doesNotMatch(p.text, /Découverte : Chênaie/);
  }
  const spots = Object.values(engine.snapshot().map!.spots!);
  assert.equal(spots.length, 1);
  assert.equal(spots[0]!.by, 'a');
  assert.match(spots[0]!.name, /Chênaie sauvage \(La Région (Nord|Sud)\)/);
  // Il apparaît dans les découvertes d'Alice et dans le menu de sa région.
  const a = new Player(engine, 'a', 'refuge', 'a');
  a.goto('expe').click('Mes découvertes');
  assert.match(a.text, /📜 Mes découvertes[\s\S]*Chênaie sauvage/);
});

test('migration douce : un joueur resté sur une case disparue ou infranchissable revient au village ; le reste est gardé', () => {
  const w = mondeWorld();
  const e0 = new Engine(w);
  e0.acceptOath('a');
  e0.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 3 }]);
  const state = e0.snapshot();
  state.players.a!.map = { seen: ['3,3', '40,40'], pos: '40,40', expedition: { zone: 'nord', from: '3,0', since: 1 } };
  state.players.b = JSON.parse(JSON.stringify(state.players.a));
  state.players.b!.map = { seen: ['0,3'], pos: '0,3' }; // fourrés (hors de toute région)
  state.players.c = JSON.parse(JSON.stringify(state.players.a));
  state.players.c!.map = { seen: ['1,0'], pos: '1,0' };
  const e = new Engine(w, state);
  assert.equal(e.player('a')!.map!.pos, '3,3');
  assert.equal(e.player('a')!.map!.expedition, undefined);
  assert.equal(e.player('a')!.items.pierre, 3, 'inventaire intact');
  assert.equal(e.player('b')!.map!.pos, '3,3');
  assert.equal(e.player('c')!.map!.pos, '1,0', 'une case toujours valable ne bouge pas');
});

test('par salon vocal : on est là où l’on est en vocal ; de la Porte Nord on voit le village et les forêts du Nord', async () => {
  const { salonsWorld } = await import('./monde-fixture.ts');
  const w = salonsWorld();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  // Au départ, la Place : on voit ses portes et la taverne (pas encore bâtie : pas de salon), pas les forêts.
  assert.equal(engine.placeOf('a'), 'place');
  assert.deepEqual(engine.nearOf('a').sort(), ['sortie-nord', 'sortie-sud']);
  assert.match(engine.accessDenied('a', 'lieu-chenes') ?? '', /pas accessible d’ici/);
  // Il rejoint le salon de la Porte Nord : les forêts apparaissent (la grotte cachée, non), le refuge reste caché.
  const ev = engine.arrive('a', 'sortie-nord');
  assert.deepEqual((ev.find((e) => e.type === 'player.near') as { buildings: string[] }).buildings.sort(), ['lieu-bouleaux', 'lieu-chenes', 'sortie-nord', 'sortie-sud']);
  assert.equal(engine.accessDenied('a', 'lieu-chenes'), undefined);
  assert.ok(engine.accessDenied('a', 'refuge'));
  // Dans la forêt : récolter, bâtir un camp ; le camp est visible depuis la forêt.
  engine.arrive('a', 'lieu-chenes');
  const f = new Player(engine, 'a', 'lieu-chenes', 'Alice');
  assert.match(f.text, /📍 🌲 La Région Nord › 🌳 Forêt de chênes/);
  assert.match(f.text, /D’ici, tu vois les salons : .*Sortie Nord/);
  f.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  assert.equal(engine.player('a')!.items.buche_chene, 3);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 1 }]);
  f.refresh().choose(/Ouvrir un chantier ici/, 'camp');
  const r = engine.interact('a', f.refresh().selectId(/Livrer au chantier/), ['sac:pierre']);
  assert.ok(r.events?.some((e) => e.type === 'building.built' && e.building === 'camp~1'));
  assert.ok(engine.nearOf('a').includes('camp~1'), 'le camp se voit depuis la forêt');
  assert.equal(engine.snapshot().map!.instances!['camp~1']!.place, 'lieu-chenes');
  // Rejoindre un salon voisin d'un clic : le bot déplace le joueur (événement goto) ; pas un lieu invisible.
  const go = engine.interact('a', f.refresh().selectId(/Rejoindre un salon voisin/), ['sortie-nord']);
  assert.ok(go.events?.some((e) => e.type === 'player.goto' && e.building === 'sortie-nord'));
  assert.deepEqual(validateRendered(f.message), []);
});

test('par salon vocal : voyager vers les montagnes mène au salon d’expédition caché ; conditions (niveau, arme, vivres)', async () => {
  const { salonsWorld } = await import('./monde-fixture.ts');
  const clock = new Clock();
  const engine = new Engine(salonsWorld(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.arrive('a', 'sortie-nord');
  const g = new Player(engine, 'a', 'sortie-nord', 'Alice');
  g.click('Voyager vers les montagnes');
  assert.ok(g.lastEvents.some((e) => e.type === 'player.goto' && e.building === 'refuge'), 'le bot emmène au salon caché');
  assert.ok(g.lastEvents.some((e) => e.type === 'player.near' && (e as { buildings: string[] }).buildings.includes('refuge')), 'qui s’ouvre d’abord');
  assert.equal(engine.placeOf('a'), 'refuge');
  const x = new Player(engine, 'a', 'refuge', 'Alice');
  assert.match(x.text, /Préparer une expédition/);
  // Un menu liste toutes les expéditions du salon ; le détail montre celle choisie.
  assert.deepEqual(x.options(/expéditions : choisir/).map((o) => o.label), ['🔒 Les contreforts', '🔒 Les cimes']);
  assert.match(x.text, /Les contreforts[\s\S]*❌ Vivres : 2 à emporter \(tu en as 0/);
  x.choose(/expéditions : choisir/, 'cimes');
  assert.match(x.text, /Les cimes[\s\S]*❌ Niveau : 🧭 Éclaireur au moins \(toi : 🥾 Vagabond\)[\s\S]*❌ ⚔️ Une arme/);
  assert.deepEqual(x.buttons.filter((b) => /Partir|Pas encore/.test(b)), ['Pas encore']);
  x.choose(/expéditions : choisir/, 'contreforts');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 3 }]);
  x.refresh().click('Partir');
  assert.equal(engine.player('a')!.items.pain, 1, 'deux vivres emportés');
  assert.match(x.text, /Expédition en cours/);
  assert.ok(Number(engine.player('a')!.map!.pos!.split(',')[1]) < 0, 'au-delà du bord');
  // Quitter le salon d'expédition (rejoindre la porte) met fin à l'expédition.
  engine.arrive('a', 'sortie-nord');
  assert.equal(engine.player('a')!.map!.expedition, undefined);
  assert.ok(!engine.nearOf('a').includes('refuge'), 'le salon caché se referme');
});

test('expédition : le but est indiqué en chemin ; une rencontre (avec ou sans arme) ; atteindre le but, une seule fois', async () => {
  const { salonsWorld } = await import('./monde-fixture.ts');
  for (const armed of [false, true]) {
    const clock = new Clock();
    const engine = new Engine(salonsWorld(), undefined, { now: clock.now, random: seeded() });
    engine.acceptOath('a');
    engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 2 }, ...(armed ? [{ type: 'item.give' as const, item: 'epee', qty: 1 }] : [])]);
    engine.arrive('a', 'sortie-nord');
    new Player(engine, 'a', 'sortie-nord', 'Alice').click('Voyager vers les montagnes');
    const x = new Player(engine, 'a', 'refuge', 'Alice');
    assert.match(x.text, /🎯 Trouver le vieux cairn/);
    x.click('Partir');
    assert.match(x.refresh().text, /Expédition en cours[\s\S]*🎯 Trouver le vieux cairn[^\n]*tout près/);
    const xp0 = engine.player('a')!.stats.xp ?? 0;
    // Marcher vers le but, une case à la fois (on se tourne, puis on avance).
    const pm = () => engine.player('a')!.map!;
    const [dx, dy] = pm().expedition!.dest!.split(',').map(Number);
    const dest = { x: dx, y: dy };
    for (let i = 0; i < 20 && pm().pos !== `${dest.x},${dest.y}`; i++) {
      const [px, py] = pm().pos!.split(',').map(Number);
      const want = py > dest.y ? 'n' : py < dest.y ? 's' : px < dest.x ? 'e' : 'o';
      for (let t = 0; t < 4 && (pm().facing ?? 'n') !== want; t++) x.refresh().click('Tourner à droite');
      march(x, clock, 'Avancer');
    }
    const xp1 = engine.player('a')!.stats.xp ?? 0;
    assert.equal(xp1 - xp0, armed ? 7 : 1, armed ? 'l’arme fait fuir le loup' : 'sans arme, on fuit');
    assert.equal(pm().pos, `${dest.x},${dest.y}`);
    assert.equal(engine.player('a')!.items.pain, 5, 'la récompense du but');
    assert.equal(engine.player('a')!.map!.expedition!.done, true);
    assert.match(x.refresh().text, /🏁 🗿 Le vieux cairn : atteint/);
    x.click(/Rentrer au point de départ/);
    clock.advance(900);
    engine.tick();
    assert.equal(pm().expedition, undefined);
    assert.match(x.refresh().text, /Les contreforts[\s\S]*🏁 déjà accomplie/);
  }
});

test('lieux lointains : réserve commune du but (chacun en emporte la moitié), pillards avec le temps', async () => {
  const { salonsWorld } = await import('./monde-fixture.ts');
  const w = salonsWorld() as unknown as { map: { wild: { pillage?: unknown }; expeditions: { id: string; destination: Record<string, unknown>; encounters?: unknown[] }[] } };
  w.map.wild.pillage = { everyHours: 12, percent: 20 };
  const x = w.map.expeditions.find((e) => e.id === 'contreforts')!;
  x.destination.actions = [];
  x.destination.stock = [{ item: 'pain', chance: 100, min: 8, max: 8 }];
  x.encounters = [];
  const clock = new Clock();
  const engine = new Engine(w as unknown as WorldDef, undefined, { now: clock.now, random: seeded() });
  const reach = (id: string) => {
    engine.acceptOath(id);
    engine.adminApply(id, undefined, [{ type: 'item.give', item: 'pain', qty: 2 }]);
    engine.arrive(id, 'sortie-nord');
    new Player(engine, id, 'sortie-nord', id).click('Voyager vers les montagnes');
    const pl = new Player(engine, id, 'refuge', id);
    pl.click('Partir');
    const pm = () => engine.player(id)!.map!;
    const [dx, dy] = pm().expedition!.dest!.split(',').map(Number);
    for (let i = 0; i < 20 && pm().pos !== `${dx},${dy}`; i++) {
      const [px, py] = pm().pos!.split(',').map(Number);
      const want = py > dy! ? 'n' : py < dy! ? 's' : px < dx! ? 'e' : 'o';
      for (let t = 0; t < 4 && (pm().facing ?? 'n') !== want; t++) pl.refresh().click('Tourner à droite');
      march(pl, clock, 'Avancer');
    }
    return pl;
  };
  const a = reach('a');
  assert.equal(engine.player('a')!.items.pain, 4, 'Alice emporte la moitié des 8 pains');
  assert.match(a.refresh().text, /Il reste :.*Pain ×4/);
  reach('b');
  assert.equal(engine.player('b')!.items.pain, 2, 'Bob, la moitié de ce qui reste');
  assert.equal(engine.snapshot().map!.stocks!['exp:contreforts']!.items.pain, 2);
  // Un jour plus tard, les pillards sont passés deux fois : il ne reste rien.
  clock.advance(24 * 3600);
  const c = reach('c');
  assert.equal(engine.player('c')!.items.pain ?? 0, 0);
  assert.match(c.refresh().text, /Il ne reste rien à prendre[\s\S]*🏴 Des pillards sont passés par là : ils ont emporté 2 objets/);
});

test('réinitialiser le jeu : tout le monde à la Place, plus de bâtiment ; sac, argent et échoppe rendus', async () => {
  const { salonsWorld } = await import('./monde-fixture.ts');
  const engine = new Engine(salonsWorld(), undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 3 }, { type: 'stat.add', stat: 'xp', amount: 150 }]);
  engine.arrive('a', 'sortie-nord');
  engine.arrive('a', 'lieu-chenes');
  const f = new Player(engine, 'a', 'lieu-chenes', 'Alice');
  f.choose(/Ouvrir un chantier ici/, 'camp');
  engine.interact('a', f.refresh().selectId(/Livrer au chantier/), ['sac:pierre']);
  assert.ok(engine.world.buildings.some((b) => b.id === 'camp~1'));
  const ecus = engine.player('a')!.stats.ecus;
  const r = engine.adminReset();
  assert.match(r.summary, /1 joueur\(s\) à la Place/);
  assert.equal(engine.world.buildings.some((b) => b.id === 'camp~1'), false, 'plus de bâtiment construit');
  assert.equal(engine.snapshot().map, undefined);
  const p = engine.player('a')!;
  assert.equal(p.items.pierre, 2, 'le sac est gardé');
  assert.equal(p.stats.ecus, ecus, 'l’argent aussi');
  assert.equal(p.stats.xp, 0, 'le reste repart de zéro');
  assert.equal(engine.placeOf('a'), 'place');
  assert.ok(r.events.some((e) => e.type === 'player.goto' && e.building === 'place'), 'le bot ramène chacun sur la Place');
  assert.ok(p.oathAt, 'pas besoin de reprêter serment');
});

test('métiers : la montée en niveau se durcit à chaque niveau (Royaume : 20 niveaux, +20 % d’XP par niveau)', async () => {
  const { jobLevelFor, jobXpFor } = await import('../src/rules.ts');
  const { readFileSync } = await import('node:fs');
  const w = JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8')) as import('../src/index.ts').WorldDef;
  const j = w.jobs.find((x) => x.id === 'bucheron')!;
  assert.deepEqual([j.xpPerLevel, j.xpGrowth, j.maxLevel], [1200, 1.2, 20]);
  assert.equal(jobXpFor(j, 2), 1200);
  assert.equal(jobXpFor(j, 3), 2640);
  // ~3 000 XP (3 h de jeu soutenu, comme Attila) : niveau 3, pas le maximum.
  assert.equal(jobLevelFor(j, 3000), 3);
  assert.ok(jobXpFor(j, 20) > 150_000);
  // Sans hausse : le même nombre d'XP à chaque niveau, comme avant.
  assert.equal(jobLevelFor({ xpPerLevel: 120 }, 600), 6);
  // Le niveau suit l'XP gagnée, plafonné au maximum.
  const engine = new Engine(w);
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'job.xp', job: 'bucheron', amount: 3000 }]);
  assert.equal(engine.player('a')!.jobs.bucheron!.level, 3);
});
