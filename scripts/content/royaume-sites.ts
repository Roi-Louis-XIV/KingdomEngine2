/**
 * Outil de contenu : choisit les cases des buts d'expédition du Royaume, au-delà de chaque porte, parmi les cases
 * réellement atteignables à pied (terres sauvages générées, mêmes réglages que le jeu). Écrit
 * `scripts/content/royaume-sites.json`, que `royaume.mjs` lit. À relancer seulement si la carte ou les terres
 * sauvages changent :
 *
 *   node --experimental-strip-types scripts/content/royaume-sites.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isBlocked, terrainAt } from '../../packages/engine/src/map.ts';
import { nearestZone } from '../../packages/engine/src/wild.ts';

const root = new URL('../../', import.meta.url);
const w = JSON.parse(readFileSync(new URL('content/royaume-exploration/world.json', root), 'utf8'));
const m = w.map;
const open = (x: number, y: number) => !isBlocked(m, x, y);

// Départs de la marche, par porte (cases juste au-delà du bord).
const STARTS: Record<string, { x: number; y: number }> = { nord: { x: 10, y: -1 }, sud: { x: 10, y: 21 }, est: { x: 21, y: 10 }, ouest: { x: -1, y: 10 } };

function nearestOpen(p: { x: number; y: number }) {
  for (let r = 0; r <= 8; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r && open(p.x + dx, p.y + dy)) return { x: p.x + dx, y: p.y + dy };
  return p;
}

const out: Record<string, { start: { x: number; y: number }; sites: { x: number; y: number; d: number; terrain: string }[] }> = {};
for (const [dir, s0] of Object.entries(STARTS)) {
  const s = nearestOpen(s0);
  const seen = new Map<string, number>([[`${s.x},${s.y}`, 0]]);
  const q = [s];
  while (q.length) {
    const c = q.shift()!;
    const d = seen.get(`${c.x},${c.y}`)!;
    if (d >= 48) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = c.x + dx;
      const ny = c.y + dy;
      const k = `${nx},${ny}`;
      // On peut traverser la carte du Royaume en marchant ; seuls les buts sont pris dans les terres sauvages.
      if (seen.has(k) || !open(nx, ny)) continue;
      seen.set(k, d + 1);
      q.push({ x: nx, y: ny });
    }
  }
  // Cases de la bonne région, rangées par distance ; on en garde une par tranche, bien espacées.
  const cand = [...seen]
    .map(([k, d]) => {
      const [x, y] = k.split(',').map(Number) as [number, number];
      return { x, y, d, terrain: terrainAt(m, x, y).id, zone: nearestZone(m, x, y)?.id };
    })
    // Au-delà de cette porte : du bon côté de la carte, sans trop s'écarter sur les côtés.
    .filter((c) => {
      const fwd = dir === 'nord' ? -c.y : dir === 'sud' ? c.y - (m.height - 1) : dir === 'est' ? c.x - (m.width - 1) : -c.x;
      const lat = dir === 'nord' || dir === 'sud' ? Math.abs(c.x - 10) : Math.abs(c.y - 10);
      return c.d >= 4 && fwd > 0 && lat <= fwd + 10;
    });
  const picked: typeof cand = [];
  const bands = [4, 6, 8, 10, 12, 14, 17, 20, 23, 26, 30, 34, 38, 43];
  for (let i = 0; i < bands.length - 1; i++) {
    const inBand = cand.filter((c) => c.d >= bands[i]! && c.d < bands[i + 1]! && picked.every((p) => Math.abs(p.x - c.x) + Math.abs(p.y - c.y) >= 5));
    // Alterner les côtés : la case la plus à gauche, puis la plus à droite (par rapport à la direction).
    const lateral = (c: (typeof cand)[number]) => (dir === 'nord' || dir === 'sud' ? c.x : c.y);
    inBand.sort((a, b) => (i % 2 ? lateral(b) - lateral(a) : lateral(a) - lateral(b)));
    const choice = inBand[Math.floor(inBand.length / 3)];
    if (choice) picked.push(choice);
  }
  out[dir] = { start: s, sites: picked.map(({ x, y, d, terrain }) => ({ x, y, d, terrain })) };
  console.log(dir, s, picked.map((p) => `${p.x},${p.y} ${p.terrain} ${p.d}`).join(' | '));
}
writeFileSync(new URL('scripts/content/royaume-sites.json', root), JSON.stringify(out, null, 1) + '\n');
