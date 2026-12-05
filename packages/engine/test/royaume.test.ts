import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, march, seeded } from './harness.ts';

const load = () => JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8')) as WorldDef;

test('Royaume — exploration : monde valide, seuls la Place et les points d’arrivée existent au départ', () => {
  const w = load();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const e = new Engine(w, undefined, { now: new Clock().now });
  assert.equal(e.isUnbuilt('place'), false);
  const fixed = new Set(w.map!.tiles!.flatMap((t) => (t.building ? [t.building] : [])));
  assert.deepEqual([...fixed].sort(), ['cabane', 'camp-oree', 'place', 'ponton', 'refuge'], 'la Place et les points d’arrivée des zones');
  for (const b of w.buildings.filter((x) => !fixed.has(x.id))) assert.equal(e.isUnbuilt(b.id), true, b.id);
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

test('Royaume — exploration : la Place a ses cinq entrées, on marche et on décrit un lieu', () => {
  const w = load();
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  const a = new Player(engine, 'a', 'place', 'Alice');
  for (const b of ['Explorer', 'Mes quêtes', 'Acheter', 'Vendre', 'Échoppes', 'Améliorer', '📦 Réserve du village', '🎒 Mon inventaire', '📖 Livre du village']) assert.ok(a.buttons.includes(b), b);
  a.click('Explorer');
  assert.match(a.text, /Place du village/);
  assert.match(a.text, /🌾 La Vallée/);
  // Pas à pas : un pas ne fait pas changer de case ; on attend la fin de chaque pas.
  a.click('Avancer');
  assert.match(a.text, /🚶 Tu avances vers l’inconnu \(🌲 Forêt\)…\n`▱+` encore \*\*6 s\*\*/, 'plaine (2 pas) puis forêt (4 pas) : 3 pas de 6 s');
  assert.match(a.text, /Devant\*\* · 🌲 Forêt — ❔ \*à découvrir\* · 👣 \*en chemin\*/);
  assert.doesNotMatch(a.text, /\d+\/\d+ pas/);
  assert.equal(a.button('Avancer').disabled, true, 'boutons grisés pendant le pas');
  for (let i = 0; i < 2; i++) {
    clock.advance(7);
    a.refresh().click('Avancer');
  }
  assert.doesNotMatch(a.text, /Découverte/, 'pas encore arrivé : le dernier pas dure aussi');
  clock.advance(7);
  engine.tick();
  a.refresh();
  assert.match(a.text, /Découverte :/, 'après le dernier pas');
  // Fouiller : 20 s sur place, puis les trouvailles.
  a.click('Fouiller les environs (20 s)');
  assert.match(a.text, /🔎 Tu fouilles les environs…[\s\S]*encore \*\*20 s\*\*/);
  clock.advance(21);
  engine.tick();
  assert.match(a.refresh().text, /🔎/);
  const r = engine.interact('a', a.buttonId('Décrire ce lieu'), []);
  assert.ok(r.modal);
  engine.interact('a', r.modal!.customId, ['Le champ du Nord', 'Sortir de la Place, un pas vers le nord.']);
  assert.equal(engine.snapshot().map!.book!.length, 1);
  // Les quêtes du Royaume : le parcours commence par le camp de bûcherons.
  assert.equal(w.quests!.royal!.length, 11);
  const q = new Player(engine, 'a', 'place', 'Alice');
  q.click('Mes quêtes');
  assert.match(q.text, /🏰 Quêtes du Royaume/);
  assert.match(q.text, /🪓 Le camp de bûcherons/);
  assert.match(q.text, /Il faudra : 6 🪵 Bûche, 2 🪨 Pierre/);
  assert.doesNotMatch(q.text, /La scierie/, 'pas avant la Forêt de Sylvain');
  assert.deepEqual(validateRendered(q.message), []);
});

test('Royaume — exploration : cinq régions avec leur salon ; la forêt par sa lisière, la côte de l’autre côté ; le gué demande une corde', () => {
  const w = load();
  assert.equal(w.map!.movement, 'marche');
  assert.deepEqual(w.map!.zones!.map((z) => z.id), ['vallee', 'foret', 'monts', 'marais', 'cote']);
  for (const z of w.map!.zones!) {
    assert.ok(w.map!.tiles!.some((t) => t.x === z.home!.x && t.y === z.home!.y && t.building === z.building), z.id);
  }
  assert.deepEqual(w.map!.passages!.find((p) => p.id === 'gue')!.requires, { type: 'item', item: 'corde', op: 'gte', value: 1 });
  assert.ok(w.map!.passages!.find((p) => p.id === 'col')!.hidden);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.acceptOath('a');
  assert.equal(engine.zoneOfPlayer('a'), 'vallee');
  assert.equal(engine.zoneOfBuilding('camp-oree'), 'foret');
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.click('Explorer');
  a.click('Tourner à gauche');
  march(a, clock, 'Avancer');
  march(a, clock, 'Avancer');
  assert.match(a.text, /\*\*Devant\*\* · 🌲 la lisière de \*\*La Forêt profonde\*\*/);
  const ev = march(a, clock, 'Entrer dans la forêt');
  assert.deepEqual(ev.find((e) => e.type === 'player.zone'), { type: 'player.zone', player: 'a', zone: 'foret', from: 'vallee', building: 'camp-oree' });
  assert.match(engine.accessDenied('a', 'place') ?? '', /La Forêt profonde/);
  assert.equal(engine.accessDenied('a', 'camp-oree'), undefined);
  // Le salon de la forêt s'ouvre directement sur la marche, avec le récit de l'arrivée.
  const c = new Player(engine, 'a', 'camp-oree', 'Alice');
  assert.match(c.text, /🌲 \*\*La Forêt profonde\*\*/);
  assert.ok(c.buttons.includes('Avancer'));
  // Vers le sud, le long de la lisière (deux sorties possibles : le bouton dit laquelle), puis on ressort de l'autre côté, sur la Côte.
  c.click('Tourner à gauche');
  march(c, clock, 'Avancer');
  march(c, clock, 'Avancer');
  // La lisière de la Vallée est à gauche : on tourne d'abord pour lui faire face (le bouton de côté ne fait que tourner).
  assert.match(c.text, /\*\*À gauche\*\* · .*la lisière/);
  assert.ok(!c.buttons.includes('Sortir de la forêt'), 'une lisière de côté se passe une fois en face');
  c.click('Tourner à droite');
  march(c, clock, 'Avancer');
  c.click('Tourner à gauche');
  march(c, clock, 'Avancer');
  assert.ok(c.buttons.includes('Sortir de la forêt'));
  assert.match(c.text, /\*\*Devant\*\* · 🎣 la lisière de \*\*La Côte du Sud\*\*/);
  const out = march(c, clock, 'Sortir de la forêt');
  assert.equal(engine.zoneOfPlayer('a'), 'cote');
  assert.equal(out.find((e) => e.type === 'player.zone')?.building, 'ponton');
});

test('acheter et vendre une quantité exacte (fenêtre « Quantité… »)', () => {
  const w = load();
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }, { type: 'item.give', item: 'buche', qty: 23 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  // Achat : 4 cordes en stock, la fenêtre refuse au-delà.
  a.click('Acheter').choose(/Catégorie|article|acheter|Choisir/i, 'corde');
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
  a.click('Acheter');
  assert.doesNotMatch(a.text, /Charrette/, 'pas avant la Place pavée');
  a.choose(/Choisir un article/, 'corde');
  a.click(/Acheter/);
  if (a.buttons.some((x) => /Confirmer l’achat/.test(x))) a.click(/Confirmer l’achat/);
  assert.match(a.text, /Pas assez de place : ton sac est plein/);
  assert.equal(engine.player('a')!.items.corde ?? 0, 0);
  // Améliorer la Place : la pierre livrée sort du sac.
  const p = new Player(engine, 'a', 'place', 'Alice');
  p.click('Améliorer');
  assert.match(p.text, /Place pavée/);
  p.choose(/Livrer pour l’amélioration/, 'pierre');
  assert.match(p.text, /Pierre de taille : 60\/150/);
  assert.match(p.text, /XP \*\*0 → 60\*\*/, 'gains additionnés en un seul message');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pierre', qty: 90 }, { type: 'item.give', item: 'planche', qty: 60 }]);
  engine.interact('a', p.refresh().selectId(/Livrer pour l’amélioration/), ['pierre']);
  const r = engine.interact('a', p.refresh().selectId(/Livrer pour l’amélioration/), ['planche']);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Place du village\*\* passe au niveau 2/.test(e.text)));
  const c = new Player(engine, 'a', 'place', 'Alice');
  c.click('Acheter');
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
  a.click('Échoppes').click('Bâtir mon échoppe').click('Construire maintenant');
  assert.match(a.text, /L’échoppe d’Alice/);
  assert.deepEqual(validateRendered(a.message), []);
});

test('Royaume — un bâtiment de chaque sorte par région : chaque région a ses propres chantiers', () => {
  const w = load();
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const plans = w.map!.plans!;
  assert.deepEqual(plans.find((p) => p.building === 'ferme')!.zones, ['vallee']);
  assert.deepEqual(plans.find((p) => p.building === 'ferme-cote')!.zones, ['cote']);
  assert.ok(!plans.some((p) => p.building === 'port-monts'), 'pas de port sans berge');
  assert.equal(w.buildings.find((b) => b.id === 'ferme-cote')!.name.includes('La Côte du Sud'), true);
  // La quête du Royaume « La ferme » est accomplie par n'importe quelle ferme.
  assert.equal(w.quests!.royal!.find((r) => r.id === 'r-ferme')!.goal.type, 'any');
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  engine.acceptOath('a');
  // Dans la Forêt profonde, sur une case de forêt : les chantiers de cette région seulement.
  let found = false;
  for (let y = 0; y < 12 && !found; y++)
    for (let x = 0; x < 4 && !found; x++) {
      try {
        engine.adminPlace('a', x, y);
      } catch {
        continue;
      }
      const p = new Player(engine, 'a', 'camp-oree', 'Alice');
      let values: string[];
      try {
        values = p.options(/chantier/).map((o) => o.value);
      } catch {
        continue;
      }
      if (!values.includes('camp-foret')) continue;
      found = true;
      assert.ok(!values.includes('camp'), 'le camp de la Vallée ne se bâtit pas ici');
      p.choose(/chantier/, 'camp-foret');
      assert.ok(Object.values(engine.state.map!.sites!).some((s) => s.plan === 'camp-foret'));
    }
  assert.ok(found, 'une case de forêt constructible dans la Forêt profonde');
});
