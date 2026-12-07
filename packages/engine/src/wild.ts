/**
 * Terres sauvages (refonte du monde, décembre 2026) : au-delà du bord de la carte, le monde se génère au fil des
 * expéditions, sans carte immense à dessiner dans le Studio.
 *
 * - Cohérent : le terrain découle de deux champs continus (relief, humidité) tirés d'un bruit reproductible ; une
 *   forêt s'étend, les montagnes forment des massifs, la mer et son littoral se suivent, les rivières serpentent
 *   (une bande étroite d'un troisième champ).
 * - Reproductible : même graine, même monde, pour tous les joueurs, sans rien stocker.
 * - Persistant : chaque case vue est gardée dans `state.map.wild` ; si les réglages changent plus tard, ce qui a
 *   déjà été découvert ne bouge pas.
 * - Chaque case sauvage appartient à la région la plus proche (son salon vocal, son rôle) : partir vers le nord
 *   depuis la Région Nord, c'est rester dans la Région Nord, en terres inconnues.
 */
import type { MapDef, TerrainDef, WildSpotDef, ZoneDef } from './model.ts';
import type { TileKey, WorldState } from './state.ts';

/** Hasard reproductible (même fonction que la carte). */
function hash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = (h + 0x6d2b79f5) | 0;
  let t = h;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Bruit de valeur lissé (0–1) en un point réel. */
function valueNoise(seed: string, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const v = (i: number, j: number) => hash(`${seed}|${x0 + i}|${y0 + j}`);
  const a = v(0, 0) + (v(1, 0) - v(0, 0)) * fx;
  const b = v(0, 1) + (v(1, 1) - v(0, 1)) * fx;
  return a + (b - a) * fy;
}

/** Trois octaves : de grands ensembles, avec un peu de détail. */
export function fbm(seed: string, x: number, y: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < 3; o++) {
    sum += valueNoise(`${seed}#${o}`, x * f, y * f) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

/** La case est au-delà du bord de la carte. */
export const isWild = (m: MapDef, x: number, y: number) => !!m.wild && (x < 0 || y < 0 || x >= m.width || y >= m.height);

/** Assez près de la carte pour exister (rayon des terres sauvages). */
export function withinWild(m: MapDef, x: number, y: number): boolean {
  const r = m.wild?.radius ?? 200;
  return x >= -r && y >= -r && x < m.width + r && y < m.height + r;
}

/** Région la plus proche d'une case sauvage (distance aux rectangles de ses cases). */
export function nearestZone(m: MapDef, x: number, y: number): ZoneDef | undefined {
  let best: ZoneDef | undefined;
  let bd = Infinity;
  for (const z of m.zones ?? []) {
    if (z.id === m.village) continue; // le village ne s'étend pas en terres sauvages
    for (const a of z.areas) {
      const dx = x < a.x ? a.x - x : x >= a.x + a.w ? x - (a.x + a.w - 1) : 0;
      const dy = y < a.y ? a.y - y : y >= a.y + a.h ? y - (a.y + a.h - 1) : 0;
      // Distance « à vol d'oiseau » (au carré) : en diagonale, la région la plus en face l'emporte.
      const d = dx * dx + dy * dy;
      if (d < bd) ((bd = d), (best = z));
    }
  }
  return best;
}

/** Cases sauvages déjà vues (par carte) : branché par le moteur sur l'état courant. */
const memory = new WeakMap<MapDef, Record<TileKey, string>>();
export function bindWild(m: MapDef | undefined, state: WorldState) {
  if (m?.wild) memory.set(m, state.map?.wild ?? {});
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Relief et humidité d'une case (0–1), avec la tendance de sa région. */
export function climate(m: MapDef, x: number, y: number): { elevation: number; moisture: number; river: number } {
  const s = m.wild?.scale ?? 7;
  const z = nearestZone(m, x, y);
  return {
    elevation: clamp01(fbm(`${m.seed}|e`, x / s, y / s) + (z?.wild?.elevation ?? 0) * 0.5),
    moisture: clamp01(fbm(`${m.seed}|m`, x / s + 100, y / s + 100) + (z?.wild?.moisture ?? 0) * 0.5),
    river: fbm(`${m.seed}|r`, x / (s * 2) + 300, y / (s * 2) + 300),
  };
}

/** Terrain d'une case sauvage : celui déjà vu, sinon celui que donnent le relief et l'humidité. */
export function wildTerrain(m: MapDef, x: number, y: number): TerrainDef {
  const w = m.wild!;
  const byId = (id: string | undefined) => (id ? m.terrains.find((t) => t.id === id) : undefined);
  const seen = byId(memory.get(m)?.[`${x},${y}`]);
  if (seen) return seen;
  const { elevation: e, moisture: mo, river } = climate(m, x, y);
  const sea = w.seaLevel ?? 0.28;
  if (e < sea && byId(w.sea)) return byId(w.sea)!;
  if (e < sea + 0.05 && byId(w.coast)) return byId(w.coast)!;
  if (byId(w.river) && Math.abs(river - 0.5) < (w.riverWidth ?? 0.03) && e < 0.8) {
    // Un gué par endroits : tout le tronçon (carré de 7 × 7) devient franchissable, d'une rive à l'autre.
    if (byId(w.ford) && hash(`${m.seed}|ford|${Math.floor(x / 7)}|${Math.floor(y / 7)}`) * 100 < (w.fordChance ?? 0)) return byId(w.ford)!;
    return byId(w.river)!;
  }
  for (const b of w.biomes) {
    const [e0, e1] = b.elevation ?? [0, 1];
    const [m0, m1] = b.moisture ?? [0, 1];
    if (e >= e0 && e <= e1 && mo >= m0 && mo <= m1) return byId(b.terrain) ?? m.terrains[0]!;
  }
  return m.terrains.find((t) => !t.blocked) ?? m.terrains[0]!;
}

/** Point de collecte caché sur une case sauvage (tiré une fois pour toutes), ou undefined. */
export function wildSpotAt(m: MapDef, x: number, y: number, terrainId: string): { def: WildSpotDef; yield: number } | undefined {
  const w = m.wild;
  if (!w?.spots?.length) return undefined;
  if (hash(`${m.seed}|spot|${x}|${y}`) * 100 >= (w.spotChance ?? 10)) return undefined;
  const pool = w.spots.filter((s) => s.terrains.includes(terrainId));
  const total = pool.reduce((a, s) => a + (s.weight ?? 1), 0);
  if (!pool.length || total <= 0) return undefined;
  let r = hash(`${m.seed}|kind|${x}|${y}`) * total;
  let def = pool.at(-1)!;
  for (const s of pool) {
    r -= s.weight ?? 1;
    if (r < 0) {
      def = s;
      break;
    }
  }
  const [a, b] = def.yieldRange ?? [def.yield ?? 1, def.yield ?? 1];
  const y_ = Math.round((a + (b - a) * hash(`${m.seed}|yield|${x}|${y}`)) * 100) / 100;
  return { def, yield: y_ };
}
