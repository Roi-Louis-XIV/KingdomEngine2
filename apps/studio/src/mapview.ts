/**
 * Carte graphique du monde (téléphone ; réutilisable plus tard pour une carte publique des joueurs).
 * Dessinée sur un canevas : une couleur par terrain, les bâtiments et les points de collecte, les régions cernées,
 * les joueurs (pastilles avec initiales). Les terres sauvages ne montrent que ce qui a été découvert.
 */
import type { MapDef, WorldDef } from '../../../packages/engine/src/index.ts';
import { terrainAt, zoneAt } from '../../../packages/engine/src/index.ts';

export type LiveMap = {
  map: MapDef | null;
  built?: Record<string, { x: number; y: number }>;
  sites?: Record<string, { plan: string }>;
  instances?: Record<string, { template: string; name: string }>;
  spots?: Record<string, { id: string; name: string }>;
  wild?: Record<string, string>;
  players?: { id: string; name: string; pos: string | null; at?: string | null; expedition?: unknown }[];
};

/** Couleur d'un terrain : celles des terrains connus, sinon une teinte stable tirée de son identifiant. */
const TERRAIN_COLORS: Record<string, string> = {
  plaine: '#6f8f3a',
  prairie: '#8faa3c',
  foret: '#2f5f2a',
  colline: '#8a7a55',
  montagne: '#6b6b70',
  berge: '#c8b27a',
  marais: '#4a5f3e',
  ruines: '#7a6a5a',
  riviere: '#2f6fa8',
  lac: '#2a5a8f',
  mer: '#1d4a7a',
  gue: '#5f8fb0',
  fourres: '#2a3a22',
};
export function terrainColor(id: string): string {
  if (TERRAIN_COLORS[id]) return TERRAIN_COLORS[id]!;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 30% 40%)`;
}

export interface MapBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** La carte, plus les terres sauvages découvertes et les joueurs partis au loin (40 cases au plus au-delà du bord). */
export function mapBounds(m: MapDef, live: LiveMap): MapBounds {
  let x0 = 0, y0 = 0, x1 = m.width - 1, y1 = m.height - 1;
  if (m.wild?.showOnMap) {
    for (const k of [...Object.keys(live.wild ?? {}), ...(live.players ?? []).flatMap((p) => (p.pos ? [p.pos] : []))]) {
      const [kx, ky] = k.split(',').map(Number);
      x0 = Math.max(-40, Math.min(x0, kx! - 1));
      y0 = Math.max(-40, Math.min(y0, ky! - 1));
      x1 = Math.min(m.width + 39, Math.max(x1, kx! + 1));
      y1 = Math.min(m.height + 39, Math.max(y1, ky! + 1));
    }
  }
  return { x0, y0, x1, y1 };
}

const onMap = (m: MapDef, x: number, y: number) => x >= 0 && y >= 0 && x < m.width && y < m.height;

/** Ce qu'il y a sur une case (pour la légende au toucher). */
export function tileSummary(w: WorldDef, live: LiveMap, x: number, y: number): { title: string; lines: string[] } | null {
  const m = live.map ?? w.map;
  if (!m) return null;
  const k = `${x},${y}`;
  if (!onMap(m, x, y) && !live.wild?.[k]) return { title: 'Terres inconnues', lines: ['Personne n’est encore allé par là.'] };
  const wid = live.wild?.[k];
  const t = (wid ? m.terrains.find((tt) => tt.id === wid) : undefined) ?? terrainAt(m, x, y);
  const fixed = m.tiles?.find((f) => f.x === x && f.y === y);
  const z = zoneAt(m, x, y);
  const lines: string[] = [];
  if (z) lines.push(`${z.emoji ?? '🗺️'} ${z.name}`);
  if (!onMap(m, x, y)) lines.push('🌍 Terres sauvages découvertes');
  const bName = (id: string) => {
    const inst = live.instances?.[id];
    const b = w.buildings.find((bb) => bb.id === (inst?.template ?? id));
    return b ? `${b.emoji ?? '🏠'} ${inst?.name ?? b.name}` : id;
  };
  if (fixed?.building) lines.push(bName(fixed.building));
  for (const [id, b] of Object.entries(live.built ?? {})) if (b.x === x && b.y === y) lines.push(bName(id));
  if (live.sites?.[k]) lines.push(`🏗️ Chantier : ${w.buildings.find((b) => b.id === live.sites![k]!.plan)?.name ?? live.sites[k]!.plan}`);
  const spot = m.spots?.find((s) => s.x === x && s.y === y);
  if (spot && (!spot.hidden || live.spots?.[k])) lines.push(`📍 ${spot.name}`);
  else if (live.spots?.[k]) lines.push(`📍 ${live.spots[k]!.name}`);
  const who = (live.players ?? []).filter((p) => (p.pos ?? `${m.origin.x},${m.origin.y}`) === k);
  if (who.length) lines.push(`🧍 ${who.map((p) => `${p.name}${p.expedition ? ' (en expédition)' : ''}`).join(', ')}`);
  return { title: `${t.emoji} ${fixed?.name ?? t.name}`, lines };
}

/** Dessine la carte sur un canevas (taille des cases en pixels CSS). Renvoie les bornes, pour retrouver une case au toucher. */
export function drawMap(canvas: HTMLCanvasElement, w: WorldDef, live: LiveMap, cell: number, selected?: { x: number; y: number } | null): MapBounds | null {
  const m = live.map ?? w.map;
  if (!m) return null;
  const b = mapBounds(m, live);
  const cols = b.x1 - b.x0 + 1;
  const rows = b.y1 - b.y0 + 1;
  const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
  canvas.width = cols * cell * dpr;
  canvas.height = rows * cell * dpr;
  canvas.style.width = `${cols * cell}px`;
  canvas.style.height = `${rows * cell}px`;
  const g = canvas.getContext('2d');
  if (!g) return b;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#030303';
  g.fillRect(0, 0, cols * cell, rows * cell);
  const zoneOf = (x: number, y: number) => (onMap(m, x, y) || live.wild?.[`${x},${y}`] ? (zoneAt(m, x, y)?.id ?? '') : '#');
  const builtAt = new Map<string, string>();
  for (const [id, p] of Object.entries(live.built ?? {})) builtAt.set(`${p.x},${p.y}`, id);
  const emojiOf = (id: string) => {
    const inst = live.instances?.[id];
    return w.buildings.find((bb) => bb.id === (inst?.template ?? id))?.emoji ?? '🏠';
  };
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let y = b.y0; y <= b.y1; y++)
    for (let x = b.x0; x <= b.x1; x++) {
      const px = (x - b.x0) * cell;
      const py = (y - b.y0) * cell;
      const k = `${x},${y}`;
      if (!onMap(m, x, y) && !live.wild?.[k]) continue; // inconnu : noir
      const wid = live.wild?.[k];
      const t = (wid ? m.terrains.find((tt) => tt.id === wid) : undefined) ?? terrainAt(m, x, y);
      const zone = zoneOf(x, y);
      g.fillStyle = terrainColor(t.id);
      g.fillRect(px, py, cell, cell);
      if (m.zones?.length && !zone) {
        g.fillStyle = 'rgba(0,0,0,.55)';
        g.fillRect(px, py, cell, cell);
      }
      // Limites des régions : un trait laiton.
      g.strokeStyle = '#e0b04f';
      g.lineWidth = 1.5;
      const edge = (nx: number, ny: number, x1: number, y1: number, x2: number, y2: number) => {
        if (zone && zoneOf(nx, ny) !== zone) {
          g.beginPath();
          g.moveTo(px + x1, py + y1);
          g.lineTo(px + x2, py + y2);
          g.stroke();
        }
      };
      edge(x, y - 1, 0, 0, cell, 0);
      edge(x + 1, y, cell, 0, cell, cell);
      edge(x, y + 1, 0, cell, cell, cell);
      edge(x - 1, y, 0, 0, 0, cell);
      // Ce qu'il y a dessus : bâtiment, chantier, point de collecte.
      const fixed = m.tiles?.find((f) => f.x === x && f.y === y);
      const spot = m.spots?.find((s) => s.x === x && s.y === y);
      const spotKnown = (spot && (!spot.hidden || live.spots?.[k])) || (!spot && live.spots?.[k]);
      const bId = builtAt.get(k) ?? fixed?.building;
      const icon = bId ? emojiOf(bId) : live.sites?.[k] ? '🏗️' : spotKnown ? (spot?.emoji ?? '📍') : cell >= 22 ? t.emoji : '';
      if (icon) {
        g.font = `${Math.round(cell * (bId ? 0.7 : 0.55))}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
        g.globalAlpha = bId || spotKnown ? 1 : 0.55;
        g.fillText(icon, px + cell / 2, py + cell / 2 + 1);
        g.globalAlpha = 1;
      }
      if (m.origin.x === x && m.origin.y === y) {
        g.strokeStyle = '#34c27d';
        g.lineWidth = 2;
        g.strokeRect(px + 1, py + 1, cell - 2, cell - 2);
      }
    }
  // Joueurs : une pastille par case (initiales du premier, nombre s'ils sont plusieurs).
  const byTile = new Map<string, NonNullable<LiveMap['players']>>();
  for (const p of live.players ?? []) {
    const k = p.pos ?? `${m.origin.x},${m.origin.y}`;
    byTile.set(k, [...(byTile.get(k) ?? []), p]);
  }
  for (const [k, ps] of byTile) {
    const [x, y] = k.split(',').map(Number);
    if (x! < b.x0 || x! > b.x1 || y! < b.y0 || y! > b.y1) continue;
    const cx = (x! - b.x0) * cell + cell - 8;
    const cy = (y! - b.y0) * cell + 8;
    g.beginPath();
    g.arc(cx, cy, 7.5, 0, Math.PI * 2);
    g.fillStyle = ps.some((p) => p.expedition) ? '#e0b04f' : '#34c27d';
    g.fill();
    g.strokeStyle = '#000';
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = '#000';
    g.font = '700 8px system-ui, sans-serif';
    g.fillText(ps.length > 1 ? String(ps.length) : ps[0]!.name.slice(0, 2).toUpperCase(), cx, cy + 0.5);
  }
  if (selected && selected.x >= b.x0 && selected.x <= b.x1 && selected.y >= b.y0 && selected.y <= b.y1) {
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.strokeRect((selected.x - b.x0) * cell + 1, (selected.y - b.y0) * cell + 1, cell - 2, cell - 2);
  }
  return b;
}
