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
  const natural = new Set(w.buildings.filter((b) => b.natural).map((b) => b.id));
  const fixed = new Set(w.map!.tiles!.flatMap((t) => (t.building ? [t.building] : [])));
  assert.deepEqual([...fixed].filter((id) => !natural.has(id)).sort(), ['cabane', 'camp-oree', 'place', 'ponton', 'refuge', 'sortie-est', 'sortie-nord', 'sortie-ouest', 'sortie-sud']);
  // Un salon par point de collecte placé à la main, plus le vieux gué (lot du pont).
  assert.equal(natural.size, w.map!.spots!.length + 1);
  // Par salon vocal ; les salons d'expédition sont cachés (on y va en voyageant depuis une porte).
  assert.equal(w.map!.navigation, 'salons');
  for (const id of ['refuge', 'ponton', 'cabane', 'camp-oree']) assert.equal(w.buildings.find((b) => b.id === id)!.hidden, true, id);
  // Une petite cinquantaine d'expéditions, réparties entre les quatre portes.
  assert.ok(w.map!.expeditions!.length >= 48, `${w.map!.expeditions!.length} expéditions`);
  for (const hub of ['refuge', 'ponton', 'cabane', 'camp-oree']) assert.ok(w.map!.expeditions!.filter((x) => x.from === hub).length >= 10, hub);
  // Au moins 500 quêtes.
  assert.ok(w.quests!.quests.length >= 500, `${w.quests!.quests.length} quêtes`);
  assert.equal(w.map!.passages?.length ?? 0, 0, 'plus de passages secrets');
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

test('Royaume — tout par salon vocal : Place → Porte Ouest → forêt de chênes ; récolter, bâtir un camp, travailler', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 6 }, { type: 'item.give', item: 'pierre', qty: 2 }, { type: 'item.give', item: 'parchemin-plan-camp', qty: 1 }]);
  // Sur la Place : on voit les salons du village (les quatre portes ; le reste est à bâtir), pas ceux des régions.
  assert.equal(engine.placeOf('a'), 'place');
  assert.deepEqual(engine.nearOf('a').sort(), ['place', 'sortie-est', 'sortie-nord', 'sortie-ouest', 'sortie-sud']);
  const a = new Player(engine, 'a', 'place', 'Alice');
  for (const b of ['Mes quêtes', 'Marché', 'Monnaie', '🎒 Mon inventaire']) assert.ok(a.buttons.includes(b), b);
  // Les lots n'apparaissent qu'avec le plan d'un bâtiment en main (ici, celui de la scierie).
  assert.ok(!JSON.stringify(a.message).includes('Lots à bâtir'), 'sans plan, aucun lot proposé');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'parchemin-plan-scierie', qty: 1 }]);
  const lots = a.refresh().options(/Lots à bâtir/);
  assert.deepEqual(lots.map((l) => l.label), ['Le terrain de la scierie']);
  assert.match(lots[0]!.description ?? '', /libre · Scierie/);
  assert.deepEqual(validateRendered(a.message), []);
  // À la Porte Ouest (en vocal) : le village et les lieux de l'Ouest ; l'expédition reste cachée.
  engine.arrive('a', 'sortie-ouest');
  const near = engine.nearOf('a');
  for (const id of ['lieu-chenes-ouest', 'lieu-bouleaux-ouest', 'lieu-lac-ouest', 'lieu-carriere-ouest', 'lieu-plaine-ouest', 'sortie-nord']) assert.ok(near.includes(id), id);
  assert.ok(!near.includes('camp-oree'), 'le salon d’expédition est caché');
  assert.ok(!near.includes('lieu-chenes-nord'), 'pas les lieux du Nord');
  const g = new Player(engine, 'a', 'sortie-ouest', 'Alice');
  assert.ok(g.buttons.includes('Voyager vers les grandes forêts'));
  // Dans la forêt de chênes (en vocal).
  assert.ok(near.includes('place'), 'depuis une porte, on voit la Place');
  engine.arrive('a', 'lieu-chenes-ouest');
  assert.equal(engine.zoneOfPlayer('a'), 'ouest');
  assert.ok(!engine.nearOf('a').includes('place'), 'depuis la forêt, on ne voit pas la Place : seulement la Porte Ouest');
  assert.ok(engine.nearOf('a').includes('sortie-ouest'));
  const h = new Player(engine, 'a', 'lieu-chenes-ouest', 'Alice');
  assert.match(h.text, /📍 🌲 La Région Ouest › 🌳 Forêt de chênes de l’Ouest/);
  assert.match(h.text, /rendement \+25 %/);
  h.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  assert.ok((engine.player('a')!.items.buche ?? 0) >= 6 + 2);
  h.refresh().choose(/Ouvrir un chantier ici/, 'camp');
  engine.interact('a', h.refresh().selectId(/Livrer au chantier/), ['sac:buche']);
  const r = engine.interact('a', h.refresh().selectId(/Livrer au chantier/), ['sac:pierre']);
  assert.equal(r.events?.find((e) => e.type === 'building.built')?.building, 'camp~1');
  assert.equal(engine.player('a')!.items['parchemin-plan-camp'] ?? 0, 0, 'le plan du camp a servi');
  assert.equal(engine.world.buildings.find((b) => b.id === 'camp~1')!.name, 'Camp de bûcherons — Forêt de chênes de l’Ouest');
  assert.ok(engine.nearOf('a').includes('camp~1'), 'le camp se voit depuis la forêt');
  // Dans le camp (en vocal) : son travail donne du chêne.
  engine.arrive('a', 'camp~1');
  engine.adminQuest('a', 'assign', 'q32');
  assert.ok(engine.nearOf('a').includes('lieu-chenes-ouest') && engine.nearOf('a').includes('sortie-ouest'));
  const c = new Player(engine, 'a', 'camp~1', 'Alice');
  const launch = JSON.stringify(c.message).match(/"customId":"([^"]+)","label":"Lancer"/g)!.map((x) => x.match(/"customId":"([^"]+)"/)![1]!);
  engine.interact('a', launch[1]!, []);
  clock.advance(21);
  c.refresh();
  if (c.buttons.some((x) => /Récupérer|Terminer|Ramasser/.test(x))) c.click(/Récupérer|Terminer|Ramasser/);
  assert.ok((engine.player('a')!.items.buche_chene ?? 0) >= 2, JSON.stringify(engine.player('a')!.items));
  assert.ok(engine.snapshot().royal?.['r-camp']);
  const quest = engine.player('a')!.quest!;
  assert.equal(quest.progress.essence, 1, 'le travail du camp n° 1 compte pour « Abattre 3 beaux arbres dans un camp »');
  assert.match(c.refresh().text, /🔒 Il faut Camp de bûcherons — Forêt de chênes de l’Ouest au niveau 2/);
  engine.adminLevel('camp~1', 2);
  assert.doesNotMatch(c.refresh().text, /🔒 Il faut Camp de bûcherons/);
});

test('Royaume — quêtes : assez de choix à chaque niveau ; chaque repère vise un lieu, un travail ou une expédition qui existe', () => {
  const w = load();
  const qs = w.quests!.quests;
  assert.ok(qs.length >= 55, `${qs.length} quêtes`);
  for (const d of [1, 2, 3]) assert.ok(qs.filter((q) => q.difficulty === d).length >= 15, `difficulté ${d}`);
  const exps = new Set(w.map!.expeditions!.map((x) => x.id));
  const encounters = new Set(w.map!.expeditions!.flatMap((x) => (x.encounters ?? []).map((e) => e.id)));
  const spotKinds = new Set([...w.map!.spots!.flatMap((s) => [s.id, s.kind]), ...(w.map!.wild?.spots ?? []).map((s) => s.id)]);
  const activity = (b: string, a: string) => w.buildings.find((x) => x.id === b)?.modules.some((m) => (m as { activities?: { id: string }[] }).activities?.some((y) => y.id === a));
  for (const q of qs)
    for (const st of q.steps)
      for (const t of st.kind === 'count' ? st.tags : []) {
        const [kind, ...rest] = t.split(':');
        const arg = rest.join(':');
        if (kind === 'activity') assert.ok(activity(arg.split('/')[0]!, arg.split('/')[1]!), `${q.id} : ${t}`);
        else if (kind === 'place') assert.ok(w.buildings.some((b) => b.id === arg), `${q.id} : ${t}`);
        else if (kind === 'expedition' && rest[0] === 'done') assert.ok(exps.has(rest[1]!), `${q.id} : ${t}`);
        else if (kind === 'expedition' && rest[0] === 'encounter' && rest[1]) assert.ok(encounters.has(rest[1]), `${q.id} : ${t}`);
        else if (kind === 'spot' && rest[0] === 'gather' && rest[1]) assert.ok(spotKinds.has(rest[1]), `${q.id} : ${t}`);
      }
});

test('Royaume — quête terminée : la récompense se récupère dans « Mon inventaire », et on voit ce qu’on a gagné', () => {
  const clock = new Clock();
  const engine = new Engine(load(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminQuest('a', 'assign', 'q33');
  engine.arrive('a', 'sortie-nord');
  engine.arrive('a', 'sortie-sud');
  engine.arrive('a', 'sortie-est');
  engine.arrive('a', 'sortie-ouest');
  assert.equal(engine.player('a')!.quest?.done, true, 'les quatre portes rejointes');
  const ecus = engine.player('a')!.stats.ecus ?? 0;
  const inv = new Player(engine, 'a', 'sortie-ouest', 'Alice').click('🎒 Mon inventaire');
  assert.match(inv.text, /🏆 \*\*Quête terminée : .*Le tour des portes\*\*[\s\S]*🎁 \*\*Ta récompense :\*\* .*15/);
  assert.deepEqual(validateRendered(inv.message), []);
  inv.click('Récupérer ma récompense');
  assert.match(inv.text, /Récompense de .*Le tour des portes récupérée/);
  assert.match(inv.text, /Tu as gagné : 💰 \+15 écus · ⭐ \+10 XP/);
  assert.equal((engine.player('a')!.stats.ecus ?? 0) - ecus, 15);
  assert.equal(engine.player('a')!.quest, undefined);
  assert.ok(!inv.buttons.includes('Récupérer ma récompense'));
});

test('Royaume — lieu lointain : on n’y bâtit pas ; sa réserve s’épuise à la fouille ; l’écran reste dans les limites', () => {
  const w = load();
  assert.ok(w.map!.wild!.spots!.every((s) => !s.plans?.length), 'pas de bâtiment sur les lieux lointains');
  assert.ok(w.map!.wild!.pillage);
  const clock = new Clock();
  let engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 2 }]);
  engine.arrive('a', 'sortie-nord');
  new Player(engine, 'a', 'sortie-nord', 'A').click('Voyager vers les montagnes');
  new Player(engine, 'a', 'refuge', 'A').click('Partir');
  // Des ruines découvertes là où Alice se trouve, avec ce qu'il y reste.
  const snap = engine.snapshot();
  const pos = snap.players.a!.map!.pos!;
  snap.map ??= {};
  snap.map.spots = { [pos]: { id: 'ruines-oubliees', name: 'Ruines oubliées', by: 'b', at: clock.now() } };
  snap.map.stocks = { [pos]: { items: { piece: 9 }, at: clock.now(), checked: clock.now() } };
  engine = new Engine(w, snap, { now: clock.now, random: seeded() });
  const p = new Player(engine, 'a', 'refuge', 'A');
  assert.match(p.text, /Ruines oubliées[\s\S]*Il reste :.*Pièce ancienne ×9/);
  assert.ok(p.buttons.includes('La crypte'));
  assert.deepEqual(validateRendered(p.message), []);
  p.click(/Fouiller les décombres/);
  clock.advance(200);
  engine.tick();
  const got = engine.player('a')!.items.piece ?? 0;
  assert.ok(got > 0);
  assert.equal(engine.snapshot().map!.stocks![pos]!.items.piece, 9 - got, 'ce qui est pris n’y est plus');
});

test('Royaume — gazette : récoltes et expéditions comptées (une fois), et la journée survit à une réinitialisation', () => {
  const clock = new Clock();
  const engine = new Engine(load(), undefined, { now: clock.now, random: seeded() });
  for (const id of ['n', 'a']) engine.acceptOath(id);
  // Nartox récolte dans la forêt de chênes de l'Ouest.
  engine.arrive('n', 'sortie-ouest');
  engine.arrive('n', 'lieu-chenes-ouest');
  new Player(engine, 'n', 'lieu-chenes-ouest', 'Nartox').click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  // Attila part en expédition et avance de quelques cases.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 2 }]);
  engine.arrive('a', 'sortie-nord');
  new Player(engine, 'a', 'sortie-nord', 'Attila').click('Voyager vers les montagnes');
  const x = new Player(engine, 'a', 'refuge', 'Attila');
  x.click('Partir');
  march(x, clock, 'Avancer');
  march(x.refresh(), clock, 'Avancer');
  // Le Studio remet le jeu à zéro dans l'après-midi : la gazette du soir n'oublie pas la matinée.
  engine.adminReset({ keepMoney: true });
  const text = engine.gazettePreview().text;
  assert.match(text, /Le Royaume repart de zéro/);
  assert.match(text, /🧭 \*\*Explorateur du jour\*\* : Attila \(1 expédition\)/);
  assert.match(text, /🧺 \*\*Récolteur du jour\*\* : Nartox \(1 récolte\)/);
  assert.match(text, /🗺️ \*\*Arpenteur du jour\*\* : Attila \(\d+ lieux? parcourus?/);
  assert.match(text, /2 habitants actifs/);
});

test('Royaume — le résultat d’une récolte reste dans sa forêt : rien dans la forêt suivante', () => {
  const clock = new Clock();
  const engine = new Engine(load(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.arrive('a', 'sortie-ouest');
  engine.arrive('a', 'lieu-chenes-ouest');
  const p = new Player(engine, 'a', 'lieu-chenes-ouest', 'Alice');
  p.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  assert.match(p.refresh().text, /Récolte terminée : Forêt de chênes de l’Ouest/);
  engine.arrive('a', 'lieu-bouleaux-ouest');
  const q = new Player(engine, 'a', 'lieu-bouleaux-ouest', 'Alice');
  assert.doesNotMatch(q.text, /Récolte terminée/);
  assert.match(q.text, /Forêt de bouleaux de l’Ouest/);
});

test('Royaume — sacs et vêtements : tannerie et tailleur au village ; chaque matière de l’arbre a une source', () => {
  const w = load();
  for (const b of ['tannerie', 'tailleur']) {
    assert.ok(w.buildings.some((x) => x.id === b), b);
    assert.ok(w.map!.plans!.some((p) => p.building === b && p.item === `parchemin-plan-${b}` && p.at?.length), `plan et terrain : ${b}`);
  }
  // Tout ce qui donne un objet : travaux des bâtiments, rencontres et buts d'expédition, récoltes.
  const given = new Set<string>();
  const scan = (v: unknown) => JSON.stringify(v).replace(/"type":"item\.give","item":"([^"]+)"/g, (_m, id: string) => (given.add(id), '')).replace(/"item":"([^"]+)","chance"/g, (_m, id: string) => (given.add(id), ''));
  scan(w.buildings);
  scan(w.map);
  const acts = (b: string) => w.buildings.find((x) => x.id === b)!.modules.flatMap((m) => (m as { activities?: { costs: { type: string; item?: string }[] }[] }).activities ?? []);
  for (const b of ['tannerie', 'tailleur'])
    for (const a of acts(b)) for (const c of a.costs) if (c.type === 'item.take') assert.ok(given.has(c.item!), `${b} : ${c.item} doit venir de quelque part`);
  // Le meilleur sac seul compte ; les vêtements protègent en expédition.
  assert.equal(w.items.find((i) => i.id === 'grand_sac')!.bagSlot, 'sac');
  const enc = w.map!.expeditions!.flatMap((x) => x.encounters ?? []);
  assert.deepEqual(enc.find((e) => e.id === 'blizzard')!.when, { type: 'equipment', slot: 'dos' });
  assert.deepEqual(enc.find((e) => e.id === 'sangsues')!.when, { type: 'equipment', slot: 'pieds' });
});

test('Royaume — récolter, puis récolter de nouveau tout de suite (pas de délai entre deux récoltes)', () => {
  const clock = new Clock();
  const engine = new Engine(load(), undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  engine.arrive('a', 'sortie-ouest');
  engine.arrive('a', 'lieu-chenes-ouest');
  const p = new Player(engine, 'a', 'lieu-chenes-ouest', 'Alice');
  p.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  const first = engine.player('a')!.items.buche ?? 0;
  assert.ok(first > 0);
  assert.ok(!p.refresh().buttons.some((b) => /^Encore/.test(b)), 'pas de « Encore … » après la récolte');
  p.click(/Ramasser du bois/);
  clock.advance(21);
  engine.tick();
  assert.ok((engine.player('a')!.items.buche ?? 0) > first, 'la deuxième récolte a eu lieu');
});

test('Royaume — expédition Nord : voyager vers les montagnes, les explorations et leurs conditions, partir au-delà de la carte', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  // Sans vivres au départ (le serment en donne : on les retire pour voir la condition).
  const pains = engine.player('a')!.items.pain ?? 0;
  if (pains) engine.adminApply('a', undefined, [{ type: 'item.take', item: 'pain', qty: pains }]);
  engine.arrive('a', 'sortie-nord');
  const g = new Player(engine, 'a', 'sortie-nord', 'Alice');
  g.click('Voyager vers les montagnes');
  assert.equal(engine.placeOf('a'), 'refuge');
  const x = new Player(engine, 'a', 'refuge', 'Alice');
  assert.match(x.text, /EXPÉDITION NORD/);
  assert.match(x.text, /Le campement des mineurs[\s\S]*🎯 Retrouver le campement[\s\S]*❌ Vivres : 2 à emporter/);
  // Les expéditions de la porte sont dans un menu : on en choisit une pour voir ses conditions.
  assert.ok(x.options(/expéditions : choisir/).length >= 10);
  x.choose(/expéditions : choisir/, 'nord-crocs');
  assert.match(x.text, /Le filon des Crocs[\s\S]*❌ Niveau : 🏕️ Pionnier au moins[\s\S]*❌ ⚔️ Une arme[\s\S]*❌ 1 × 🔥 Torche/);
  assert.deepEqual(validateRendered(x.message), []);
  x.choose(/expéditions : choisir/, 'nord-campement');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 2 }]);
  x.refresh().click('Partir');
  assert.equal(engine.player('a')!.items.pain ?? 0, 0, 'les vivres sont emportés');
  assert.match(x.text, /Expédition en cours/);
  assert.ok(Number(engine.player('a')!.map!.pos!.split(',')[1]) < 0, 'au-delà du bord');
  march(x.refresh(), clock, 'Avancer');
  assert.equal(engine.zoneOfPlayer('a'), 'nord');
  x.refresh().click(/Rentrer au point de départ/);
  clock.advance(700);
  engine.tick();
  assert.equal(engine.player('a')!.map!.expedition, undefined);
  assert.equal(engine.player('a')!.map!.pos, '10,5', 'de retour au salon d’expédition');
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

test('Royaume : un plan de bâtiment se garde dans le sac ; sans lui, le bâtiment n’apparaît pas ; ouvrir le chantier l’utilise', () => {
  const w = load();
  assert.equal(w.knowledge!.filter((k) => k.kind === 'plan').length, 0, 'plus de plans à lire');
  assert.ok(w.map!.plans!.every((p) => p.item === `parchemin-plan-${p.building}`), 'chaque bâtiment a son plan');
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  for (const id of ['a', 'b']) engine.acceptOath(id);
  assert.equal(engine.player('a')!.items['parchemin-plan-camp'] ?? 0, 0, 'pas de plan offert au serment');
  // Pas plus de plans chez le colporteur que d'emplacements sur la carte (un bâtiment par point de collecte).
  const reserve = (w.buildings.find((x) => x.id === 'place')!.modules.find((m) => m.type === 'inventory' && m.id === 'reserve') as { initial: Record<string, number> }).initial;
  const spotsFor = (b: string) => w.map!.spots!.filter((s) => !s.hidden && s.plans?.includes(b)).length;
  assert.ok(reserve['parchemin-plan-camp']! + reserve['parchemin-plan-foret']! <= spotsFor('camp'), 'forêts');
  for (const b of ['carriere', 'mine', 'ferme']) assert.ok(reserve[`parchemin-plan-${b}`]! <= spotsFor(b), b);
  // Sans plan du moulin : son terrain n'apparaît pas parmi les lots à bâtir.
  const lotNames = (pl: Player) => {
    try {
      return pl.refresh().options(/Lots à bâtir/).map((o) => o.label);
    } catch {
      return [];
    }
  };
  const b = new Player(engine, 'b', 'place', 'Bob');
  assert.ok(!lotNames(b).includes('Le terrain du moulin'));
  // Avec le plan : le terrain apparaît, on ouvre le chantier, et le plan quitte le sac.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'parchemin-plan-moulin', qty: 1 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  const lot = a.options(/Lots à bâtir/).find((o) => o.label === 'Le terrain du moulin')!;
  assert.match(lot.description ?? '', /libre · Moulin/);
  a.choose(/Lots à bâtir/, lot.value);
  const r = engine.interact('a', a.refresh().selectId(/Ouvrir un chantier ici/), ['moulin']);
  assert.match(r.notice ?? '', /Chantier ouvert : \*\*Moulin\*\*\. Tu as utilisé .*Plan du moulin/);
  assert.equal(engine.player('a')!.items['parchemin-plan-moulin'] ?? 0, 0);
  // Bob voit maintenant le chantier (pour y livrer), même sans plan.
  assert.ok(b.refresh().options(/Lots à bâtir/).some((o) => o.label === 'Le terrain du moulin' && /chantier en cours/.test(o.description ?? '')));
  // Le colporteur vend les plans simples ; le codex dit à quoi sert un plan.
  const shop = w.buildings.find((x) => x.id === 'place')!.modules.find((m) => m.type === 'shop' && m.id === 'colporteur') as { offers: { id: string }[] };
  for (const id of ['camp', 'carriere', 'mine', 'ferme', 'foret', 'scierie', 'charpentier']) assert.ok(shop.offers.some((o) => o.id === `parchemin-plan-${id}`), id);
  assert.ok(!shop.offers.some((o) => o.id === 'parchemin-plan-eglise'), 'les grands plans se trouvent');
});

test('Royaume : une recette se lit et profite à son lecteur ; le carnet la montre', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  for (const id of ['a', 'b']) engine.acceptOath(id);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'parchemin-rec-soupe', qty: 1 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('🎒 Mon inventaire');
  a.choose(/Choisir un objet à consommer/, 'parchemin-rec-soupe');
  a.click('Lire ce parchemin');
  assert.deepEqual(engine.player('a')!.known, ['rec-soupe']);
  assert.equal(engine.player('b')!.known, undefined, 'la recette reste à Alice');
  a.click('📚 Carnet de recettes');
  assert.match(a.text, /Tu connais 1 recette ou plan sur 2/);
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
