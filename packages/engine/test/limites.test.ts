import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, isBlocked, zoneAt, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

const load = () => JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8')) as WorldDef;

/**
 * Royaume « plein » : tous les objets dans le sac, toutes les recettes, tous les bâtiments construits et améliorés,
 * 30 échoppes pleines d'offres aux noms longs, toutes les quêtes du Royaume à récupérer, toute la carte connue.
 * Chaque écran de chaque lieu, et l'écran de marche sur chaque case, doit rester dans les limites de Discord
 * sans que le filet de sécurité ait à corriger quoi que ce soit.
 */
function richWorld() {
  const w = load();
  const base = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  base.acceptOath('riche');
  const st = base.snapshot();
  const p = st.players.riche!;
  for (const i of w.items) p.items[i.id] = 3;
  p.known = (w.knowledge ?? []).filter((k) => !k.shared).map((k) => k.id);
  st.known = (w.knowledge ?? []).filter((k) => k.shared).map((k) => k.id);
  st.royal = Object.fromEntries((w.quests?.royal ?? []).map((q) => [q.id, 1]));
  const m = w.map!;
  st.map = { built: Object.fromEntries((m.plans ?? []).map((pl, i) => [pl.building, { x: i % m.width, y: 14, by: 'riche', at: 0 }])), sites: {}, book: [] };
  st.levels = Object.fromEntries(w.buildings.filter((b) => b.levels?.length).map((b) => [b.id, 2]));
  const all: string[] = [];
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) all.push(`${x},${y}`);
  p.map = { seen: all, pos: `${m.origin.x},${m.origin.y}` };
  const long = 'Un nom d’échoppe vraiment très long pour voir ce qui se passe';
  const items = w.items.filter((i) => !i.tool).slice(0, 20);
  st.stalls = {
    'place/echoppes': Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [
        `marchand${n}`,
        { name: `${long} ${n}`, ownerName: `Marchand ${n}`, builtAt: 0, level: 4, storage: Object.fromEntries(items.map((i) => [i.id, 99])), prices: Object.fromEntries(items.slice(0, 15).map((i, k) => [i.id, 1000 + k])), sales: Array.from({ length: 10 }, () => ({ item: items[0]!.id, qty: 99, total: 99999, buyer: long, at: 0 })), earned: 999999 },
      ]),
    ),
  };
  st.stalls['place/echoppes']!.riche = { ...st.stalls['place/echoppes']!.marchand0!, ownerName: 'Riche' };
  // Un chantier ouvert (l'église) à côté de la Place, avec la réserve du village pleine : menu de livraison complet.
  delete st.map.built!.eglise;
  st.map.sites = { '7,9': { plan: 'eglise', progress: {}, contributors: {}, by: 'riche', startedAt: 0 } };
  st.inventories['place/reserve'] = Object.fromEntries(w.items.map((i) => [i.id, 50]));
  return { w, state: st };
}

test('limites Discord : chaque écran de chaque lieu, joueur riche et Royaume plein', () => {
  const { w, state } = richWorld();
  Engine.discordFixes = [];
  const engine = new Engine(w, state, { now: new Clock().now, random: seeded() });
  const problems: string[] = [];
  for (const b of w.buildings) {
    for (const s of b.screens) {
      const p = new Player(engine, 'riche', b.id, 'Riche').goto(s.id);
      for (const issue of validateRendered(p.message)) problems.push(`${b.id}/${s.id} : ${issue}`);
      // Les échoppes : sa propre échoppe aussi.
      if (s.blocks.some((x) => x.type === 'widget' && x.widget.kind === 'stalls.market')) {
        p.click('Mon échoppe');
        for (const issue of validateRendered(p.message)) problems.push(`${b.id}/${s.id} (mon échoppe) : ${issue}`);
        p.click('Le marché').choose(/Visiter l’échoppe/, 'marchand1');
        for (const issue of validateRendered(p.message)) problems.push(`${b.id}/${s.id} (visite) : ${issue}`);
      }
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(Engine.discordFixes, [], 'le filet de sécurité n’a rien eu à corriger');
});

test('limites Discord : l’écran de marche sur chaque case de la carte, dans les 4 directions', () => {
  const { w, state } = richWorld();
  Engine.discordFixes = [];
  const engine = new Engine(w, state, { now: new Clock().now, random: seeded() });
  const m = w.map!;
  const problems: string[] = [];
  let screens = 0;
  for (let y = 0; y < m.height; y++)
    for (let x = 0; x < m.width; x++) {
      if (isBlocked(m, x, y)) continue;
      const z = zoneAt(m, x, y);
      engine.adminPlace('riche', x, y);
      for (const facing of ['n', 'e', 's', 'o'] as const) {
        const st = engine.snapshot();
        st.players.riche!.map!.facing = facing;
        const e2 = new Engine(w, st, { now: new Clock().now, random: seeded() });
        const p = new Player(e2, 'riche', z?.building ?? 'place', 'Riche').goto('explorer');
        screens++;
        for (const issue of validateRendered(p.message)) problems.push(`${x},${y} ${facing} : ${issue}`);
      }
    }
  assert.ok(screens > 300);
  assert.deepEqual(problems.slice(0, 10), []);
  assert.deepEqual(Engine.discordFixes.slice(0, 10), []);
});

test('filet de sécurité : un écran trop chargé est raccourci au lieu d’être refusé par Discord', async () => {
  const { sanitizeRendered } = await import('../src/components.ts');
  const msg = {
    components: [
      { type: 'text' as const, content: 'x'.repeat(5000) },
      { type: 'row' as const, items: [{ type: 'select' as const, customId: 'a', placeholder: 'p'.repeat(200), options: Array.from({ length: 30 }, (_, i) => ({ label: 'o'.repeat(120), value: String(i % 28), default: true })) }] },
      { type: 'row' as const, items: Array.from({ length: 7 }, (_, i) => ({ type: 'button' as const, customId: `b${i}`, label: 'l'.repeat(90), style: 'secondary' as const })) },
    ],
  };
  const fixes = sanitizeRendered(msg as never);
  assert.ok(fixes.length > 0);
  assert.deepEqual(validateRendered(msg as never), []);
});
