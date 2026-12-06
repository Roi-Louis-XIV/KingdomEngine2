import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, march, seeded } from './harness.ts';

const load = () => JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8')) as WorldDef;

test('Royaume — exploration : monde valide ; la Place, les quatre sorties et les lieux d’arrivée existent au départ', () => {
  const w = load();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const e = new Engine(w, undefined, { now: new Clock().now });
  assert.equal(e.isUnbuilt('place'), false);
  const fixed = new Set(w.map!.tiles!.flatMap((t) => (t.building ? [t.building] : [])));
  assert.deepEqual([...fixed].sort(), ['cabane', 'camp-oree', 'place', 'ponton', 'refuge', 'sortie-est', 'sortie-nord', 'sortie-ouest', 'sortie-sud']);
  for (const b of w.buildings.filter((x) => !fixed.has(x.id))) assert.equal(e.isUnbuilt(b.id), true, b.id);
  assert.deepEqual(w.buildings.filter((b) => b.repeatable).map((b) => b.id).sort(), ['camp', 'carriere', 'ferme', 'foret', 'mine', 'port']);
  assert.deepEqual(w.map!.zones!.map((z) => z.id), ['village', 'nord', 'sud', 'est', 'ouest']);
  assert.equal(w.map!.village, 'village');
  assert.equal(w.map!.exits!.length, 4);
  for (const g of ['sortie-nord', 'sortie-sud', 'sortie-est', 'sortie-ouest']) assert.deepEqual(w.buildings.find((b) => b.id === g)!.levels!.map((l) => l.name), ['Porte en bois rudimentaire', 'Porte en bois renforcée', 'Porte fortifiée en bois', 'Porte en pierre', 'Porte fortifiée en pierre', 'Porte monumentale avec tours']);
  // Chaque région a plusieurs points de collecte, de plusieurs sortes.
  for (const z of ['nord', 'sud', 'est', 'ouest']) {
    const kinds = new Set(w.map!.spots!.filter((s) => e.zoneAt(s.x, s.y) === z && !s.hidden).map((s) => s.kind));
    assert.ok(kinds.size >= 3, `${z} : ${[...kinds]}`);
  }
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

test('Royaume — la vie quotidienne par menus : Place → Sortie Ouest → région → forêt ; récolter, bâtir un camp, travailler', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 6 }, { type: 'item.give', item: 'pierre', qty: 2 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  for (const b of ['Expéditions', 'Mes quêtes', 'Marché', 'Monnaie', '🎒 Mon inventaire']) assert.ok(a.buttons.includes(b), b);
  assert.match(a.text, /📍 🏘️ Le Village/);
  assert.deepEqual(a.options(/Sorties du village/).map((o) => o.value), ['sortie-nord', 'sortie-sud', 'sortie-est', 'sortie-ouest']);
  const lots = a.options(/Lots à bâtir/);
  assert.ok(lots.some((l) => l.label === 'Le terrain de la scierie' && /libre · Scierie/.test(l.description ?? '')));
  assert.ok(lots.some((l) => l.label === 'Le terrain de la taverne' && /🔒 .*plan/.test(l.description ?? '')), 'la taverne attend son plan');
  assert.deepEqual(validateRendered(a.message), []);
  // Sortie Ouest, puis la route : la Région Ouest et son salon.
  engine.interact('a', a.selectId(/Sorties du village/), ['sortie-ouest']);
  const g = new Player(engine, 'a', 'sortie-ouest', 'Alice');
  assert.match(g.text, /Simple sortie du village/);
  g.click('Prendre la route de l’Ouest');
  assert.ok(g.lastEvents.some((e) => e.type === 'player.zone' && e.building === 'camp-oree'));
  assert.equal(engine.zoneOfPlayer('a'), 'ouest');
  const h = new Player(engine, 'a', 'camp-oree', 'Alice');
  assert.match(h.text, /📍 🌲 La Région Ouest/);
  const spots = h.options(/Aller vers un lieu de la région/).map((o) => o.label);
  assert.ok(spots.includes('Forêt de chênes de l’Ouest') && spots.includes('Carrière de pierre') && spots.includes('Les rives du lac'), spots.join(', '));
  h.choose(/Aller vers un lieu de la région/, 't:1,8');
  assert.match(h.text, /rendement \+25 %/);
  h.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  assert.ok((engine.player('a')!.items.buche ?? 0) >= 6 + 2);
  // Un camp de bûcherons sur cette forêt : une instance à son nom, qui donne du chêne.
  h.refresh().choose(/Ouvrir un chantier ici/, 'camp');
  engine.interact('a', h.refresh().selectId(/Livrer au chantier/), ['sac:buche']);
  const r = engine.interact('a', h.refresh().selectId(/Livrer au chantier/), ['sac:pierre']);
  const built = r.events?.find((e) => e.type === 'building.built');
  assert.equal(built?.building, 'camp~1');
  const inst = engine.world.buildings.find((b) => b.id === 'camp~1')!;
  assert.equal(inst.name, 'Camp de bûcherons — Forêt de chênes de l’Ouest');
  h.refresh();
  assert.ok(h.buttons.includes('Entrer'));
  const c = new Player(engine, 'a', 'camp~1', 'Alice');
  // Le deuxième travail (« Abattre un bel arbre ») : son bouton Lancer.
  const launch = JSON.stringify(c.message).match(/"customId":"([^"]+)","label":"Lancer"/g)!.map((x) => x.match(/"customId":"([^"]+)"/)![1]!);
  engine.interact('a', launch[1]!, []);
  clock.advance(21);
  c.refresh();
  if (c.buttons.some((x) => /Récupérer|Terminer|Ramasser/.test(x))) c.click(/Récupérer|Terminer|Ramasser/);
  assert.ok((engine.player('a')!.items.buche_chene ?? 0) >= 2, JSON.stringify(engine.player('a')!.items));
  // La quête du Royaume « Le camp de bûcherons » est accomplie.
  assert.ok(engine.snapshot().royal?.['r-camp']);
  // « Niveau du camp ≥ 2 » vise ce camp-là : au niveau 2, son grand arbre s'ouvre (pas celui d'un autre camp).
  assert.match(c.refresh().text, /🔒 Il faut Camp de bûcherons — Forêt de chênes de l’Ouest au niveau 2/);
  engine.adminLevel('camp~1', 2);
  assert.doesNotMatch(c.refresh().text, /🔒 Il faut Camp de bûcherons/);
});

test('Royaume — expédition depuis le Nord : au-delà de la carte, des terres générées ; retour au relais', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminPlace('a', 10, 5);
  const a = new Player(engine, 'a', 'refuge', 'Alice');
  a.click('🧭 Expéditions');
  assert.match(a.text, /🧭 Expéditions/);
  a.click(/Partir en exploration depuis La Région Nord/);
  assert.match(a.text, /Expédition en cours/);
  // Vers le nord, pas à pas, jusqu'au-delà du bord.
  engine.adminPlace('a', 10, 0);
  for (let i = 0; i < 3 && engine.player('a')!.map!.pos!.endsWith(',0'); i++) march(a.refresh(), clock, 'Avancer');
  const pos = engine.player('a')!.map!.pos!;
  if (Number(pos.split(',')[1]) < 0) assert.ok(engine.snapshot().map!.wild![pos], 'la case des terres inconnues est gardée');
  assert.equal(engine.zoneOfPlayer('a'), 'nord');
  a.refresh().click(/Rentrer au point de départ/);
  clock.advance(700);
  engine.tick();
  assert.equal(engine.player('a')!.map!.pos, '10,5');
  assert.equal(engine.player('a')!.map!.expedition, undefined);
});

test('acheter et vendre une quantité exacte (fenêtre « Quantité… »)', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }, { type: 'item.give', item: 'buche', qty: 23 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  // Achat : 4 cordes en stock, la fenêtre refuse au-delà.
  a.click('Marché').click('Acheter').choose(/Catégorie|article|acheter|Choisir/i, 'corde');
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

test('Royaume : sac de 60, achat refusé quand il est plein ; la Place s’améliore (réserve plus grande, charrette chez le colporteur)', () => {
  const w = load();
  assert.equal(w.settings.bag?.capacity, 60);
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 500 }, { type: 'item.give', item: 'pierre', qty: 60 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('🎒 Mon inventaire');
  assert.match(a.text, /Sac : \d+\/60\*\* — plein/);
  a.click('↩️ Retour');
  a.click('Marché').click('Acheter');
  assert.doesNotMatch(a.text, /Charrette/, 'pas avant la Place pavée');
  a.choose(/Choisir un article/, 'corde');
  a.click(/Acheter/);
  if (a.buttons.some((x) => /Confirmer l’achat/.test(x))) a.click(/Confirmer l’achat/);
  assert.match(a.text, /Pas assez de place : ton sac est plein/);
  assert.equal(engine.player('a')!.items.corde ?? 0, 0);
  // Améliorer la Place : la pierre livrée sort du sac.
  const p = new Player(engine, 'a', 'place', 'Alice');
  p.click('🔨 Améliorer la Place');
  assert.match(p.text, /Place pavée/);
  p.choose(/Livrer pour l’amélioration/, 'pierre');
  assert.match(p.text, /Pierre de taille : 60\/150/);
  assert.match(p.text, /XP \*\*0 → 60\*\*/, 'gains additionnés en un seul message');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 90 }, { type: 'item.give', item: 'planche', qty: 60 }]);
  engine.interact('a', p.refresh().selectId(/Livrer pour l’amélioration/), ['pierre']);
  const r = engine.interact('a', p.refresh().selectId(/Livrer pour l’amélioration/), ['planche']);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Place du village\*\* passe au niveau 2/.test(e.text)));
  const c = new Player(engine, 'a', 'place', 'Alice');
  c.click('Marché').click('Acheter');
  assert.match(c.text, /Charrette/);
  assert.equal(engine.adminStock('place', 'reserve', 'buche', 500).match(/réserve : (\d+)/)?.[1], '150');
});

test('Royaume : plans et recettes à découvrir ; un plan lu profite à tout le Royaume, une recette à son lecteur ; le carnet les montre', () => {
  const w = load();
  assert.equal(w.knowledge!.filter((k) => k.kind === 'plan').length, 6);
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  for (const id of ['a', 'b']) engine.acceptOath(id);
  // Le chantier du moulin est verrouillé tant que personne n'a trouvé son plan.
  assert.equal(w.map!.plans!.find((p) => p.building === 'moulin')!.when?.type, 'knows');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'parchemin-plan-moulin', qty: 1 }, { type: 'item.give', item: 'parchemin-rec-soupe', qty: 1 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('🎒 Mon inventaire');
  a.choose(/Choisir un objet à consommer/, 'parchemin-plan-moulin');
  a.click('Lire ce parchemin');
  assert.match(a.text, /Plan découvert : \*\*🌀 Plan du moulin\*\* \(pour tout le Royaume\)/);
  a.choose(/Choisir un objet à consommer/, 'parchemin-rec-soupe');
  a.click('Lire ce parchemin');
  assert.deepEqual(engine.snapshot().known, ['plan-moulin']);
  assert.deepEqual(engine.player('a')!.known, ['rec-soupe']);
  assert.equal(engine.player('b')!.known, undefined, 'la recette reste à Alice');
  // Le carnet de Bob montre le plan (partagé) ; celui d'Alice aussi la soupe, avec ce qu'il faut et où.
  const b = new Player(engine, 'b', 'place', 'Bob');
  b.click('🎒 Mon inventaire').click('📚 Carnet de recettes');
  assert.match(b.text, /Tu connais 1 recette ou plan sur 8/);
  assert.match(b.text, /Ouvrir le chantier de Moulin/);
  a.click('📚 Carnet de recettes');
  a.choose(/Ouvrir une autre page/, '1');
  assert.match(a.text, /Cuire une soupe du marais[\s\S]*Il faut : .*2 🌿 Herbes[\s\S]*Moulin construit sur la carte/);
  assert.deepEqual(validateRendered(a.message), []);
});

test('Royaume : les échoppes de la Place', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 10 }, { type: 'item.give', item: 'pierre', qty: 5 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('Marché').click('Échoppes').click('Bâtir mon échoppe').click('Construire maintenant');
  assert.match(a.text, /L’échoppe d’Alice/);
  assert.deepEqual(validateRendered(a.message), []);
});

test('Royaume — le charpentier : charrettes de plus en plus grandes (métier, atelier, essences) ; une seule compte', () => {
  const w = load();
  const ch = w.buildings.find((b) => b.id === 'charpentier')!;
  const acts = (ch.modules.find((m) => m.type === 'activity') as { activities: { id: string; when?: unknown }[] }).activities;
  assert.deepEqual(acts.map((a) => a.id), ['charbon', 'torche', 'rudimentaire', 'simple', 'renforcee', 'grande', 'transport', 'prestige']);
  assert.equal(acts.find((a) => a.id === 'rudimentaire')!.when, undefined);
  assert.ok(acts.find((a) => a.id === 'grande')!.when);
  const carts = w.items.filter((i) => i.bagSlot === 'transport').map((i) => [i.id, i.bagBonus]);
  assert.deepEqual(carts, [['charrette_rudimentaire', 50], ['charrette', 100], ['charrette_renforcee', 250], ['grande_charrette', 500], ['charrette_transport', 700], ['charrette_prestige', 500]]);
  assert.equal(w.items.find((i) => i.id === 'sac')!.bagBonus, 30);
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'charrette', qty: 1 }, { type: 'item.give', item: 'grande_charrette', qty: 1 }, { type: 'item.give', item: 'sac', qty: 1 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('🎒 Mon inventaire');
  assert.match(a.text, /Sac : \d+\/590/, '60 + 30 + 500 (pas 100 + 500)');
});
