/**
 * Page « Carte » : la carte d'exploration du monde (world.map), entièrement réglable.
 * - Réglages (taille, graine, trajet, Livre du village).
 * - Grille complète (visible seulement ici : les joueurs avancent à la boussole, sans carte) :
 *   clic sur une case pour la fixer à la main (terrain, nom, bâtiment) ou y mettre la case de départ.
 *   En direct : bâtiments construits, chantiers, et ce que connaît un joueur.
 * - Terrains (génération, exploration, fouille, butin, rencontres), passages, plans de construction.
 * - Interventions : retirer une page du Livre, terminer un chantier, révéler des cases à un joueur.
 */
import type { EncounterDef, FixedTileDef, MapDef, PassageDef, PlanDef, TerrainDef, TileRef, WorldDef, ZoneDef } from '../../../../packages/engine/src/index.ts';
import { coord, terrainAt, zoneAt } from '../../../../packages/engine/src/index.ts';
import { h, clear, emptyState, field, selectField, uniqueId, toast, ago, confirmDialog } from '../ui.ts';
import { can, draft, touch, server } from '../store.ts';
import { conditionEditor, effectsEditor, opts, qtyMapEditor, textEditor } from '../editors.ts';
import { get, post } from '../api.ts';

type Live = {
  map: MapDef | null;
  built?: Record<string, { x: number; y: number; by: string; at: number }>;
  sites?: Record<string, { plan: string; progress: Record<string, number>; by: string; startedAt: number }>;
  book?: { id: string; x: number; y: number; title: string; text: string; authorName: string; at: number }[];
  players?: { id: string; name: string; seen: string[]; pos: string | null; facing?: 'n' | 'e' | 's' | 'o'; trip: { kind: string; tile: string; endsAt: number } | null }[];
};

/** « C4 » → {x: 2, y: 3}. */
function parseCoord(s: string): TileRef | null {
  const m = /^\s*([A-Za-z]{1,2})\s*(\d{1,2})\s*$/.exec(s);
  if (!m) return null;
  const letters = m[1]!.toUpperCase();
  const x = letters.length === 1 ? letters.charCodeAt(0) - 65 : (letters.charCodeAt(0) - 64) * 26 + (letters.charCodeAt(1) - 65);
  return { x, y: Number(m[2]) - 1 };
}

/** Couleurs des zones sur la grille du Studio. */
const ZONE_COLORS = ['#0a6b45', '#2f5fa8', '#8a5a1f', '#6c3fa0', '#a03f5f', '#2f8a8a', '#7a7a2a', '#4a4a8a'];
const zoneColor = (m: MapDef, id: string) => ZONE_COLORS[Math.max(0, m.zones?.findIndex((z) => z.id === id) ?? 0) % ZONE_COLORS.length]!;

/** « A1:E5, G2:H3 » ↔ rectangles. */
function areasText(z: ZoneDef): string {
  return z.areas.map((a) => (a.w === 1 && a.h === 1 ? coord(a.x, a.y) : `${coord(a.x, a.y)}:${coord(a.x + a.w - 1, a.y + a.h - 1)}`)).join(', ');
}
function parseAreas(s: string): ZoneDef['areas'] | null {
  const out: ZoneDef['areas'] = [];
  for (const part of s.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [a, b] = part.split(':');
    const p1 = parseCoord(a ?? '');
    const p2 = b ? parseCoord(b) : p1;
    if (!p1 || !p2) return null;
    out.push({ x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y), w: Math.abs(p2.x - p1.x) + 1, h: Math.abs(p2.y - p1.y) + 1 });
  }
  return out;
}

/** Cases d'une zone (« x,y »). */
function zoneCells(z: ZoneDef): Set<string> {
  const out = new Set<string>();
  for (const a of z.areas) for (let y = a.y; y < a.y + a.h; y++) for (let x = a.x; x < a.x + a.w; x++) out.add(`${x},${y}`);
  return out;
}
/** Cases → rectangles : bandes horizontales, fusionnées avec la ligne du dessous quand elles sont identiques. */
function toAreas(cells: Set<string>, width: number, height: number): ZoneDef['areas'] {
  const out: ZoneDef['areas'] = [];
  let open: ZoneDef['areas'] = [];
  for (let y = 0; y < height; y++) {
    const runs: { x: number; w: number }[] = [];
    for (let x = 0; x < width; x++) {
      if (!cells.has(`${x},${y}`)) continue;
      const last = runs.at(-1);
      if (last && last.x + last.w === x) last.w++;
      else runs.push({ x, w: 1 });
    }
    const next: ZoneDef['areas'] = [];
    for (const r of runs) {
      const prev = open.find((a) => a.x === r.x && a.w === r.w);
      if (prev) {
        prev.h++;
        next.push(prev);
      } else {
        const a = { x: r.x, y, w: r.w, h: 1 };
        out.push(a);
        next.push(a);
      }
    }
    open = next;
  }
  return out;
}
/** Peindre une case : elle passe dans la zone choisie (ou devient frontière avec null). */
function paintCell(m: MapDef, zoneId: string | null, x: number, y: number): boolean {
  const k = `${x},${y}`;
  const cur = zoneAt(m, x, y)?.id ?? null;
  if (cur === zoneId) return false;
  for (const z of m.zones ?? []) {
    if (z.id !== cur && z.id !== zoneId) continue;
    const cells = zoneCells(z);
    if (z.id === zoneId) cells.add(k);
    else cells.delete(k);
    z.areas = toAreas(cells, m.width, m.height);
  }
  return true;
}
const ARROW = { n: '↑', e: '→', s: '↓', o: '←' } as const;

function defaultMap(w: WorldDef): MapDef {
  const home = w.buildings[0]?.id;
  return {
    width: 15,
    height: 15,
    seed: Math.floor(Math.random() * 100000),
    origin: { x: 7, y: 7 },
    travelSecPerTile: 30,
    viewRadius: 4,
    book: { maxEntries: 300 },
    terrains: [
      { id: 'plaine', name: 'Plaine', emoji: '🌾', weight: 30, buildable: true, exploreSec: 120, investigate: { durationSec: 180, cooldownSec: 3600, loot: [] } },
      { id: 'foret', name: 'Forêt', emoji: '🌲', weight: 30, buildable: true, exploreSec: 180, investigate: { durationSec: 300, cooldownSec: 3600, loot: [] } },
      { id: 'colline', name: 'Colline', emoji: '⛰️', weight: 15, buildable: true, exploreSec: 240, investigate: { durationSec: 300, cooldownSec: 3600, loot: [] } },
      { id: 'montagne', name: 'Montagne', emoji: '🏔️', weight: 8, blocked: true },
      { id: 'lac', name: 'Lac', emoji: '🌊', weight: 6, blocked: true },
    ],
    tiles: home ? [{ x: 7, y: 7, terrain: 'plaine', name: 'Place du village', building: home }] : [],
    passages: [],
    plans: [],
  };
}

/** Rafraîchissement en direct de la page (un seul à la fois, même quand la page se redessine). */
let activePoll: ReturnType<typeof setInterval> | undefined;

export async function mapPage(main: HTMLElement) {
  clearInterval(activePoll);
  const d = await draft();
  const w = d.world;
  const s = server()!;
  const editable = can('editor');
  const manager = can('manager');
  const changed = () => touch();
  const redraw = () => void mapPage(main);
  const head = h(
    'header',
    { class: 'page-head' },
    h('div', null, h('h1', null, 'Carte'), h('p', { class: 'muted' }, 'La carte d’exploration du monde. Les joueurs ne la voient jamais : ils avancent pas à pas (ou à la boussole) et s’orientent grâce au Livre du village. Elle n’est affichée qu’ici, avec les joueurs en direct.')),
  );
  if (!w.map) {
    clear(
      main,
      h(
        'div',
        { class: 'page' },
        head,
        emptyState(
          'Pas de carte dans ce monde',
          'Active la carte : une grille de cases à explorer, des terrains, une case de départ. Place ensuite le widget « Exploration » (et « Livre du village ») sur un écran de bâtiment.',
          editable ? { label: 'Activer la carte', onclick: () => ((w.map = defaultMap(w)), changed(), redraw()) } : undefined,
        ),
      ),
    );
    return;
  }
  const m = w.map;
  let live: Live = { map: null };
  try {
    live = await get(`/api/servers/${s.id}/map`);
  } catch {
    /* pas encore publié */
  }
  let selected: TileRef | null = null;
  let viewer = ''; // joueur dont on montre le brouillard
  // Pinceau des régions : '' = éteint, '-' = frontière, sinon l'id de la zone.
  let brush = '';
  let painting = false;
  const stopPaint = () => (painting = false);
  window.addEventListener('mouseup', stopPaint);
  const gridBox = h('div', { class: 'map-grid-wrap' });
  const tileBox = h('div', { class: 'map-tile' });

  const builtAt = (x: number, y: number) => Object.entries(live.built ?? {}).find(([, b]) => b.x === x && b.y === y)?.[0];
  /** Joueurs présents sur chaque case (position, case de départ par défaut) et joueurs en route vers elle. */
  const whereabouts = () => {
    const here = new Map<string, string[]>();
    const going = new Map<string, string[]>();
    for (const p of live.players ?? []) {
      const k = p.pos ?? `${m.origin.x},${m.origin.y}`;
      here.set(k, [...(here.get(k) ?? []), p.name]);
      if (p.trip && p.trip.kind !== 'investigate') going.set(p.trip.tile, [...(going.get(p.trip.tile) ?? []), p.name]);
    }
    return { here, going };
  };
  const tripLabel = (t: { kind: string; tile: string; endsAt: number }) => {
    const [x, y] = t.tile.split(',').map(Number);
    const left = Math.max(0, Math.round((t.endsAt - Date.now()) / 60000));
    return `${t.kind === 'explore' ? 'explore' : t.kind === 'travel' ? 'en route vers' : 'fouille'} ${t.kind === 'investigate' ? '' : coord(x!, y!)} · ${left ? `encore ${left} min` : 'arrivé·e, doit cliquer « Rentrer »'}`;
  };
  const drawGrid = () => {
    const seen = new Set(live.players?.find((p) => p.id === viewer)?.seen ?? []);
    const { going } = whereabouts();
    const byTile = new Map<string, NonNullable<Live['players']>>();
    for (const p of live.players ?? []) {
      const k = p.pos ?? `${m.origin.x},${m.origin.y}`;
      byTile.set(k, [...(byTile.get(k) ?? []), p]);
    }
    const zoneId = (x: number, y: number) => (x < 0 || y < 0 || x >= m.width || y >= m.height ? '#' : (zoneAt(m, x, y)?.id ?? ''));
    const edge = '#e0b04f';
    const cells: HTMLElement[] = [];
    cells.push(h('div', { class: 'map-head' }));
    for (let x = 0; x < m.width; x++) cells.push(h('div', { class: 'map-head' }, coord(x, 0).replace(/\d+$/, '')));
    for (let y = 0; y < m.height; y++) {
      cells.push(h('div', { class: 'map-head' }, String(y + 1)));
      for (let x = 0; x < m.width; x++) {
        const t = terrainAt(m, x, y);
        const fixed = m.tiles?.find((f) => f.x === x && f.y === y);
        const bId = fixed?.building ?? builtAt(x, y);
        const b = bId ? w.buildings.find((bb) => bb.id === bId) : undefined;
        const site = live.sites?.[`${x},${y}`];
        const isOrigin = m.origin.x === x && m.origin.y === y;
        const fog = viewer && !seen.has(`${x},${y}`);
        const passage = m.passages?.some((p) => (p.from.x === x && p.from.y === y) || (p.to.x === x && p.to.y === y));
        const k = `${x},${y}`;
        const people = byTile.get(k) ?? [];
        const coming = going.get(k) ?? [];
        const zone = m.zones?.length ? zoneAt(m, x, y) : undefined;
        // Limites des régions : un trait laiton là où la case voisine change de région.
        const z0 = zoneId(x, y);
        const shadows = m.zones?.length && z0
          ? [
              zoneId(x, y - 1) !== z0 ? `inset 0 2px 0 ${edge}` : '',
              zoneId(x + 1, y) !== z0 ? `inset -2px 0 0 ${edge}` : '',
              zoneId(x, y + 1) !== z0 ? `inset 0 -2px 0 ${edge}` : '',
              zoneId(x - 1, y) !== z0 ? `inset 2px 0 0 ${edge}` : '',
            ].filter(Boolean)
          : [];
        const paint = () => {
          if (!brush || !editable) return;
          if (paintCell(m, brush === '-' ? null : brush, x, y)) {
            changed();
            drawGrid();
          }
        };
        cells.push(
          h(
            'button',
            {
              class: `map-cell${fixed ? ' fixed' : ''}${isOrigin ? ' origin' : ''}${t.blocked ? ' blocked' : ''}${fog ? ' fog' : ''}${selected?.x === x && selected?.y === y ? ' sel' : ''}${passage ? ' passage' : ''}${brush ? ' painting' : ''}`,
              style: `${zone ? `background:${zoneColor(m, zone.id)}55;` : m.zones?.length ? 'background:#050505;' : ''}${shadows.length ? `box-shadow:${shadows.join(',')};` : ''}`,
              title: `${coord(x, y)} · ${zone ? `${zone.name} · ` : m.zones?.length ? 'frontière · ' : ''}${fixed?.name ?? t.name}${b ? ` · ${b.name}` : ''}${site ? ' · chantier' : ''}${people.length ? `\n🧍 ${people.map((p) => p.name).join(', ')}` : ''}${coming.length ? `\n🧭 en route : ${coming.join(', ')}` : ''}`,
              onmousedown: (e: MouseEvent) => {
                if (!brush) return;
                e.preventDefault();
                painting = true;
                paint();
              },
              onmouseenter: () => painting && paint(),
              onclick: () => {
                if (brush) return;
                selected = { x, y };
                drawGrid();
                drawTile();
              },
            },
            h('span', { class: 'map-emoji' }, b?.emoji ?? (site ? '🏗️' : t.emoji)),
            people.length
              ? h(
                  'span',
                  { class: 'map-pins' },
                  people.slice(0, 2).map((p) => h('span', { class: 'map-who', title: p.name }, `${p.name.slice(0, 2)}${m.movement === 'marche' ? ARROW[p.facing ?? 'n'] : ''}`)),
                  people.length > 2 ? h('span', { class: 'map-who more' }, `+${people.length - 2}`) : null,
                )
              : null,
            coming.length ? h('span', { class: 'map-pin going' }, '🧭') : null,
          ),
        );
      }
    }
    // Légende des régions : couleur, nom, joueurs présents.
    const inZone = (zid: string) => (live.players ?? []).filter((p) => {
      const [px, py] = (p.pos ?? `${m.origin.x},${m.origin.y}`).split(',').map(Number);
      return zoneAt(m, px!, py!)?.id === zid;
    });
    const legend = m.zones?.length
      ? h(
          'div',
          { class: 'map-zones' },
          m.zones.map((z) => {
            const who = inZone(z.id);
            return h(
              'button',
              { class: `map-zone-chip${brush === z.id ? ' on' : ''}`, style: `border-color:${zoneColor(m, z.id)};background:${zoneColor(m, z.id)}33`, title: who.map((p) => p.name).join(', ') || 'Personne', onclick: () => editable && ((brush = brush === z.id ? '' : z.id), drawGrid()) },
              `${z.emoji ?? '🗺️'} ${z.name}`,
              h('span', { class: 'muted small' }, ` · 🧍 ${who.length}`),
            );
          }),
          editable ? h('button', { class: `map-zone-chip${brush === '-' ? ' on' : ''}`, style: 'border-color:#555;background:#050505', onclick: () => ((brush = brush === '-' ? '' : '-'), drawGrid()) }, '⛰️ Frontière') : null,
          editable ? h('span', { class: 'muted small' }, brush ? ' 🖌️ Pinceau actif : clique ou glisse sur la carte pour peindre. Reclique sur la région pour arrêter.' : ' Clique une région pour la peindre sur la carte.') : null,
        )
      : null;
    clear(gridBox, legend, h('div', { class: 'map-grid', style: `grid-template-columns: 28px repeat(${m.width}, 40px)` }, cells));
  };

  const drawTile = () => {
    if (!selected) return clear(tileBox, h('p', { class: 'muted' }, 'Clique sur une case pour la régler.'));
    const { x, y } = selected;
    const t = terrainAt(m, x, y);
    const fixed = m.tiles?.find((f) => f.x === x && f.y === y);
    const site = live.sites?.[`${x},${y}`];
    const bId = builtAt(x, y);
    const fix = (): FixedTileDef => {
      m.tiles ??= [];
      let f = m.tiles.find((ff) => ff.x === x && ff.y === y);
      if (!f) m.tiles.push((f = { x, y, terrain: t.id }));
      return f;
    };
    const k = `${x},${y}`;
    const present = (live.players ?? []).filter((p) => (p.pos ?? `${m.origin.x},${m.origin.y}`) === k);
    const coming = (live.players ?? []).filter((p) => p.trip && p.trip.kind !== 'investigate' && p.trip.tile === k);
    clear(
      tileBox,
      h('h3', null, `${coord(x, y)} · ${t.emoji} ${fixed?.name ?? t.name}`),
      present.length || coming.length
        ? h(
            'div',
            { class: 'map-people' },
            present.map((p) => h('div', null, `🧍 ${p.name}`, p.trip ? h('span', { class: 'muted small' }, ` · ${tripLabel(p.trip)}`) : null)),
            coming.map((p) => h('div', { class: 'muted' }, `🧭 ${p.name} arrive · ${tripLabel(p.trip!)}`)),
          )
        : null,
      h(
        'p',
        { class: 'muted small' },
        m.zones?.length ? (zoneAt(m, x, y) ? `Zone : ${zoneAt(m, x, y)!.emoji ?? ''} ${zoneAt(m, x, y)!.name}. ` : 'Frontière (hors zone, infranchissable). ') : '',
        fixed ? 'Case placée à la main.' : 'Case tirée au hasard (selon le poids des terrains et la graine).',
        m.origin.x === x && m.origin.y === y ? ' ⭐ Case de départ.' : '',
      ),
      editable
        ? h(
            'div',
            { class: 'form' },
            selectField('Terrain', fixed?.terrain ?? t.id, m.terrains.map((tt) => ({ value: tt.id, label: `${tt.emoji} ${tt.name}` })), (v) => ((fix().terrain = v), changed(), drawGrid(), drawTile())),
            h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Nom propre (facultatif)'), h('input', { value: fixed?.name ?? '', placeholder: 'Le Gué aux Saules', oninput: (e: Event) => ((fix().name = (e.target as HTMLInputElement).value || undefined), changed()) })),
            h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Description (facultatif)'), h('textarea', { rows: 2, oninput: (e: Event) => ((fix().description = (e.target as HTMLTextAreaElement).value || undefined), changed()) }, fixed?.description ?? '')),
            selectField('Bâtiment déjà présent', fixed?.building ?? '', w.buildings.filter((b) => !m.plans?.some((p) => p.building === b.id)).map((b) => ({ value: b.id, label: `${b.emoji ?? ''} ${b.name}` })), (v) => ((fix().building = v || undefined), changed(), drawGrid()), { allowEmpty: 'Aucun' }),
            h(
              'div',
              { class: 'actions' },
              h('button', { class: 'btn small', onclick: () => ((m.origin = { x, y }), changed(), drawGrid(), drawTile()) }, '⭐ Case de départ ici'),
              fixed ? h('button', { class: 'btn small ghost', onclick: () => ((m.tiles = m.tiles!.filter((f) => f !== fixed)), changed(), drawGrid(), drawTile()) }, 'Rendre au hasard') : null,
            ),
          )
        : null,
      bId ? h('p', null, `🏠 Construit : ${w.buildings.find((b) => b.id === bId)?.name ?? bId}`) : null,
      site
        ? h(
            'div',
            null,
            h('p', null, `🏗️ Chantier : ${w.buildings.find((b) => b.id === site.plan)?.name ?? site.plan}`),
            manager
              ? h(
                  'button',
                  {
                    class: 'btn small',
                    onclick: async () => {
                      if (!(await confirmDialog('Terminer le chantier', 'Le bâtiment sera construit tout de suite et ses salons créés sur Discord.', 'Terminer', 'primary'))) return;
                      await intervene({ kind: 'finish', x, y });
                    },
                  },
                  '✅ Terminer ce chantier',
                )
              : null,
          )
        : null,
      manager && live.players?.length
        ? h(
            'div',
            { class: 'actions' },
            selectField(null, viewer, live.players.map((p) => ({ value: p.id, label: p.name })), (v) => (viewer = v), { allowEmpty: 'Révéler à…' }),
            h('button', { class: 'btn small', onclick: () => (viewer ? void intervene({ kind: 'reveal', player: viewer, x, y, radius: 0 }) : toast('Choisis un joueur.', 'error')) }, 'Révéler cette case'),
            h('button', { class: 'btn small', onclick: () => (viewer ? void intervene({ kind: 'reveal', player: viewer, x, y, radius: 1 }) : toast('Choisis un joueur.', 'error')) }, 'Révéler 3×3'),
            h(
              'button',
              {
                class: 'btn small',
                title: 'Secours : le joueur est replacé ici ; s’il change de région, le bot lui donne le rôle de la région et l’emmène dans son salon',
                onclick: async () => {
                  if (!viewer) return toast('Choisis un joueur.', 'error');
                  try {
                    toast((await post(`/api/servers/${s.id}/players/${viewer}/place`, { x, y })).summary);
                    live = await get(`/api/servers/${s.id}/map`);
                    drawGrid();
                    drawTile();
                    drawLive();
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  }
                },
              },
              '📍 Placer ici',
            ),
          )
        : null,
    );
  };

  const intervene = async (body: Record<string, unknown>) => {
    try {
      const r = await post(`/api/servers/${s.id}/map/intervention`, body);
      toast(r.summary);
      live = await get(`/api/servers/${s.id}/map`);
      drawGrid();
      drawTile();
      drawLive();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  // Réglages.
  const settings = h(
    'section',
    { class: 'block' },
    h('h2', null, 'Réglages'),
    h(
      'div',
      { class: 'row-fields' },
      field(m, 'width', { label: 'Colonnes', type: 'number', min: 3, max: 52 }, () => (changed(), drawGrid())),
      field(m, 'height', { label: 'Lignes', type: 'number', min: 3, max: 99 }, () => (changed(), drawGrid())),
      field(m, 'seed', { label: 'Graine (même graine = même carte)', type: 'number' }, () => (changed(), drawGrid())),
      editable ? h('button', { class: 'btn small', onclick: () => ((m.seed = Math.floor(Math.random() * 100000)), changed(), redraw()) }, '🎲 Nouvelle carte') : null,
    ),
    h(
      'div',
      { class: 'row-fields' },
      selectField(
        'Déplacement des joueurs',
        m.movement ?? 'boussole',
        [
          { value: 'marche', label: '👣 Marche : avancer, gauche, droite, reculer (instantané, un salon par région)' },
          { value: 'boussole', label: '🧭 Boussole : explorer une case voisine prend du temps' },
        ],
        (v) => ((m.movement = v === 'marche' ? 'marche' : undefined), changed(), redraw()),
      ),
      m.movement === 'marche' ? null : field(m, 'travelSecPerTile', { label: 'Trajet : secondes par case de distance', type: 'number', min: 0 }, changed),
      m.movement === 'marche' ? field(m as unknown as Record<string, unknown>, 'stepSec', { label: 'Marche : secondes par pas (0 = instantané ; la fouille dure alors sa durée)', type: 'number', min: 0 }, changed) : null,
      field(m as unknown as Record<string, unknown>, 'nearRadius', { label: 'Lieux visibles seulement de près : à combien de cases (vide = toute la région ; 0 = sur la case)', type: 'number', min: 0, max: 5 }, changed),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: !!m.book, onchange: (e: Event) => ((m.book = (e.target as HTMLInputElement).checked ? { maxEntries: 300 } : undefined), changed(), redraw()) }),
        'Livre du village (les joueurs décrivent les lieux et écrivent les indications)',
      ),
      m.book ? field(m.book, 'maxEntries', { label: 'Pages au maximum (les plus anciennes s’effacent)', type: 'number', min: 10 }, changed) : null,
    ),
  );

  // Terrains.
  const terrainsBox = h('div', { class: 'offers' });
  const drawTerrains = () =>
    clear(
      terrainsBox,
      m.terrains.map((t) => terrainEditor(w, m, t, changed, () => ((m.terrains = m.terrains.filter((x) => x !== t)), changed(), drawTerrains(), drawGrid()))),
      editable ? h('button', { class: 'btn small', onclick: () => (m.terrains.push({ id: uniqueId('terrain', m.terrains.map((x) => x.id)), name: 'Nouveau terrain', emoji: '🟩', weight: 10, exploreSec: 120 }), changed(), drawTerrains()) }, '+ Nouveau terrain') : null,
    );

  // Zones.
  const zoneBox = h('div', { class: 'offers' });
  const drawZones = () =>
    clear(
      zoneBox,
      m.zones?.length
        ? h(
            'div',
            { class: 'row-fields' },
            selectField('Terrain des frontières (hors zone)', m.zoneBorder ?? '', m.terrains.filter((t) => t.blocked).map((t) => ({ value: t.id, label: `${t.emoji} ${t.name}` })), (v) => ((m.zoneBorder = v || undefined), changed(), drawGrid()), { allowEmpty: 'Premier terrain infranchissable' }),
          )
        : null,
      (m.zones ?? []).map((z) => zoneEditor(w, m, z, () => (changed(), drawGrid()), () => ((m.zones = m.zones!.filter((x) => x !== z)), m.zones.length || delete m.zones, changed(), drawZones(), drawGrid()))),
      editable
        ? h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                const first = !m.zones?.length;
                (m.zones ??= []).push({
                  id: uniqueId('zone', m.zones.map((z) => z.id)),
                  name: first ? 'La Vallée' : 'Nouvelle zone',
                  emoji: first ? '🌾' : '🗺️',
                  // La première zone couvre toute la carte : on la découpe ensuite.
                  areas: first ? [{ x: 0, y: 0, w: m.width, h: m.height }] : [{ x: 0, y: 0, w: 3, h: 3 }],
                });
                changed();
                drawZones();
                drawGrid();
              },
            },
            '+ Nouvelle zone',
          )
        : null,
    );

  // Passages.
  const passBox = h('div', { class: 'offers' });
  const drawPassages = () =>
    clear(
      passBox,
      (m.passages ?? []).map((p) => passageEditor(w, m, p, changed, () => ((m.passages = m.passages!.filter((x) => x !== p)), changed(), drawPassages(), drawGrid()))),
      editable
        ? h('button', { class: 'btn small', onclick: () => ((m.passages ??= []).push({ id: uniqueId('passage', (m.passages ?? []).map((x) => x.id)), name: 'Sentier caché', emoji: '🚪', from: { ...m.origin }, to: { x: m.origin.x, y: Math.max(0, m.origin.y - 2) }, hidden: true, chance: 25 }), changed(), drawPassages()) }, '+ Nouveau passage')
        : null,
    );

  // Plans.
  const planBox = h('div', { class: 'offers' });
  const drawPlans = () =>
    clear(
      planBox,
      (m.plans ?? []).map((p) => planEditor(w, m, p, changed, () => ((m.plans = m.plans!.filter((x) => x !== p)), changed(), drawPlans()))),
      editable
        ? h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                const free = w.buildings.find((b) => !m.plans?.some((p) => p.building === b.id) && !m.tiles?.some((t) => t.building === b.id));
                if (!free) return toast('Crée d’abord le bâtiment à construire (page Bâtiments).', 'error');
                (m.plans ??= []).push({ building: free.id, terrains: m.terrains.filter((t) => t.buildable).map((t) => t.id).slice(0, 1), costs: {} });
                changed();
                drawPlans();
              },
            },
            '+ Nouveau plan',
          )
        : null,
    );

  // En direct : Livre du village, chantiers, joueurs.
  const liveBox = h('div');
  const drawLive = () => {
    if (!live.map) return clear(liveBox, h('p', { class: 'muted' }, 'Publie le monde pour suivre la carte en direct.'));
    clear(
      liveBox,
      h(
        'div',
        { class: 'sup-detail-grid' },
        h(
          'div',
          null,
          h('h3', null, `📖 Livre du village (${live.book?.length ?? 0})`),
          live.book?.length
            ? h(
                'ul',
                { class: 'plain' },
                [...live.book].reverse().map((e) =>
                  h(
                    'li',
                    null,
                    h('b', null, `${coord(e.x, e.y)} · ${e.title}`),
                    h('span', { class: 'muted small' }, ` — ${e.authorName}, ${ago(e.at)}`),
                    h('div', { class: 'small' }, e.text),
                    manager ? h('button', { class: 'btn small ghost', onclick: () => void intervene({ kind: 'book.remove', entry: e.id }) }, 'Retirer') : null,
                  ),
                ),
              )
            : h('p', { class: 'muted' }, 'Aucune page pour l’instant.'),
        ),
        h(
          'div',
          null,
          h('h3', null, '🧭 Joueurs'),
          h(
            'ul',
            { class: 'plain' },
            (live.players ?? []).map((p) => {
              const pos = p.pos ? p.pos.split(',').map(Number) : [m.origin.x, m.origin.y];
              return h(
                'li',
                null,
                h('button', { class: 'link', title: 'Voir sa case sur la carte', onclick: () => ((selected = { x: pos[0]!, y: pos[1]! }), drawGrid(), drawTile(), gridBox.scrollIntoView({ behavior: 'smooth', block: 'center' })) }, `🧍 ${p.name}`),
                ` · à ${coord(pos[0]!, pos[1]!)}${m.zones?.length ? ` (${zoneAt(m, pos[0]!, pos[1]!)?.name ?? 'frontière'})` : ''} · ${p.seen.length} case(s) connue(s)`,
                p.trip ? h('span', { class: 'muted small' }, ` · ${tripLabel(p.trip)}`) : null,
                manager && m.zones?.length
                  ? h(
                      'button',
                      {
                        class: 'btn small ghost',
                        title: 'Secours : lui redonner le rôle de sa région et l’emmener dans le salon de sa région',
                        onclick: async () => {
                          try {
                            toast(`${p.name} : ${(await post(`/api/servers/${s.id}/players/${p.id}/resync`, {})).summary}`);
                          } catch (e) {
                            toast((e as Error).message, 'error');
                          }
                        },
                      },
                      '🔄 Remettre dans sa région',
                    )
                  : null,
              );
            }),
          ),
          h('h3', null, '🏗️ Chantiers'),
          Object.keys(live.sites ?? {}).length
            ? h(
                'ul',
                { class: 'plain' },
                Object.entries(live.sites!).map(([k, st]) => {
                  const [x, y] = k.split(',').map(Number);
                  const plan = m.plans?.find((p) => p.building === st.plan);
                  const total = plan ? Object.values(plan.costs).reduce((a, b) => a + b, 0) : 1;
                  const done = plan ? Object.entries(plan.costs).reduce((a, [i, n]) => a + Math.min(n, st.progress[i] ?? 0), 0) : 0;
                  return h('li', null, `${coord(x!, y!)} · ${w.buildings.find((b) => b.id === st.plan)?.name ?? st.plan} · ${Math.floor((done / total) * 100)} %`);
                }),
              )
            : h('p', { class: 'muted' }, 'Aucun chantier.'),
        ),
      ),
    );
  };

  drawGrid();
  drawTile();
  drawTerrains();
  drawZones();
  drawPassages();
  drawPlans();
  drawLive();
  // Positions des joueurs en direct : rafraîchies toutes les 3 secondes (sans toucher à ce que l'on est en train de saisir).
  const poll = (activePoll = setInterval(() => {
    if (!live.map || !main.querySelector('.map-page')) return clearInterval(poll);
    void get<Live>(`/api/servers/${s.id}/map`)
      .then((d) => {
        live = d;
        drawGrid();
        drawLive();
        const editing = document.activeElement && tileBox.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
        if (!editing) drawTile();
      })
      .catch(() => {});
  }, 3_000));
  clear(
    main,
    h(
      'div',
      { class: 'page map-page' },
      head,
      settings,
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'La carte'),
        h(
          'div',
          { class: 'map-legend muted small' },
          '⭐ bordure verte : départ · bordure claire : case fixée à la main · pointillés : passage · 🏗️ chantier · pastille : joueurs présents · 🧭 joueurs en route. ',
          live.players?.length
            ? selectField(null, viewer, live.players.map((p) => ({ value: p.id, label: `Brouillard de ${p.name}` })), (v) => ((viewer = v), drawGrid()), { allowEmpty: 'Tout voir' })
            : null,
        ),
        h('div', { class: 'map-layout' }, gridBox, tileBox),
      ),
      h('section', { class: 'block' }, h('h2', null, 'Terrains'), h('p', { class: 'muted' }, 'Le poids règle la part de chaque terrain sur la carte tirée au hasard. Un terrain infranchissable se voit mais ne s’explore pas : seul un passage permet d’aller au-delà.'), terrainsBox),
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Zones'),
        h('p', { class: 'muted' }, m.movement === 'marche'
          ? 'Les régions de la carte (peins-les directement sur la grille). Deux régions qui se touchent communiquent par leur lisière (« Entrer dans la forêt ») ; une case hors de toute région est une frontière infranchissable. Chaque région a son salon : en y entrant, le joueur y est déplacé et ne voit plus que les salons de la région.'
          : 'Des régions fermées, chacune avec ses terrains et son rôle. Une case hors de toute zone est une frontière infranchissable. On ne change de zone que par un passage, et dans une zone on n’a accès qu’à ses bâtiments (pense à y placer un point d’arrivée avec un bâtiment pour explorer). Sans zone, toute la carte est ouverte.'),
        zoneBox,
      ),
      h('section', { class: 'block' }, h('h2', null, 'Passages'), h('p', { class: 'muted' }, 'Pont, porte, sentier secret… Un passage caché se découvre en fouillant sa case de départ.'), passBox),
      h('section', { class: 'block' }, h('h2', null, 'Bâtiments à construire'), h('p', { class: 'muted' }, 'Un bâtiment cité ici n’existe qu’une fois construit sur la carte : ses salons Discord sont alors créés. Crée d’abord le bâtiment dans la page Bâtiments.'), planBox),
      h('section', { class: 'block' }, h('h2', null, 'En direct'), liveBox),
    ),
  );
  return () => (clearInterval(poll), window.removeEventListener('mouseup', stopPaint));
}

function terrainEditor(w: WorldDef, m: MapDef, t: TerrainDef, changed: () => void, remove: () => void) {
  const inv = () => (t.investigate ??= { durationSec: 300, cooldownSec: 3600, loot: [] });
  const lootBox = h('div');
  const drawLoot = () =>
    clear(
      lootBox,
      t.investigate
        ? h(
            'table',
            { class: 'grid compact' },
            h('thead', null, h('tr', null, h('th', null, 'Objet'), h('th', null, 'Chance %'), h('th', null, 'Min'), h('th', null, 'Max'), h('th'))),
            h(
              'tbody',
              null,
              (t.investigate.loot ?? []).map((l) =>
                h(
                  'tr',
                  null,
                  h('td', null, selectField(null, l.item, opts.items(w), (v) => ((l.item = v), changed()))),
                  h('td', null, field(l, 'chance', { type: 'number', min: 0, max: 100 }, changed)),
                  h('td', null, field(l, 'min', { type: 'number', min: 0 }, changed)),
                  h('td', null, field(l, 'max', { type: 'number', min: 0 }, changed)),
                  h('td', null, h('button', { class: 'btn small ghost', onclick: () => ((t.investigate!.loot = t.investigate!.loot!.filter((x) => x !== l)), changed(), drawLoot()) }, '✕')),
                ),
              ),
            ),
          )
        : null,
      t.investigate && w.items.length ? h('button', { class: 'btn small', onclick: () => ((inv().loot ??= []).push({ item: w.items[0]!.id, chance: 50, min: 1, max: 2 }), changed(), drawLoot()) }, '+ Butin') : null,
    );
  drawLoot();
  const encBox = h('div', { class: 'offers' });
  const drawEnc = () =>
    clear(
      encBox,
      (t.encounters ?? []).map((e) => encounterEditor(w, e, changed, () => ((t.encounters = t.encounters!.filter((x) => x !== e)), changed(), drawEnc()))),
      h('button', { class: 'btn small', onclick: () => ((t.encounters ??= []).push({ id: uniqueId('rencontre', (t.encounters ?? []).map((x) => x.id)), name: 'Un coffre', emoji: '🧰', on: 'investigate', chance: 10, once: true, text: 'Tu trouves un vieux coffre.', actions: [] }), changed(), drawEnc()) }, '+ Rencontre ou trésor'),
    );
  drawEnc();
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${t.emoji} ${t.name}`, h('span', { class: 'muted small' }, ` · poids ${t.weight}${t.blocked ? ' · infranchissable' : ''}${t.buildable ? ' · constructible' : ''}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(t, 'name', { label: 'Nom' }, changed), field(t, 'emoji', { label: 'Emoji' }, changed), field(t, 'weight', { label: 'Poids (0 = seulement à la main)', type: 'number', min: 0 }, changed), field(t, 'exploreSec', { label: 'Exploration (s, hors trajet)', type: 'number', min: 0 }, changed)),
      h('div', { class: 'row-fields' }, field(t as unknown as Record<string, unknown>, 'steps', { label: 'Marche : pas pour traverser la case (forêt : 4)', type: 'number', min: 1, max: 10 }, changed), field(t as unknown as Record<string, unknown>, 'stepSec', { label: 'Marche : secondes par pas (vide = réglage de la carte)', type: 'number', min: 0 }, changed)),
      field(t, 'description', { label: 'Description (montrée quand on y est)', type: 'textarea' }, changed),
      h(
        'div',
        { class: 'row-fields' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!t.blocked, onchange: (e: Event) => ((t.blocked = (e.target as HTMLInputElement).checked || undefined), changed()) }), 'Infranchissable'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!t.buildable, onchange: (e: Event) => ((t.buildable = (e.target as HTMLInputElement).checked || undefined), changed()) }), 'Constructible'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!t.investigate, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? inv() : delete t.investigate, changed(), drawLoot()) }), 'On peut y fouiller'),
      ),
      h('div', { class: 'sup-detail-grid' }, h('div', null, h('b', null, 'Coûts de l’exploration'), effectsEditor(w, (t.exploreCosts ??= []), changed)), h('div', null, h('b', null, 'Gains de l’exploration'), effectsEditor(w, (t.exploreActions ??= []), changed))),
      t.investigate
        ? h(
            'div',
            null,
            h('h4', null, '🔎 Fouille'),
            h('div', { class: 'row-fields' }, field(t.investigate, 'durationSec', { label: 'Durée (s)', type: 'number', min: 0 }, changed), field(t.investigate, 'cooldownSec', { label: 'Délai avant de refouiller (s)', type: 'number', min: 0 }, changed)),
            h('div', { class: 'sup-detail-grid' }, h('div', null, h('b', null, 'Coûts'), effectsEditor(w, (t.investigate.costs ??= []), changed)), h('div', null, h('b', null, 'Gains sûrs'), effectsEditor(w, (t.investigate.actions ??= []), changed))),
            h('b', null, 'Butin au hasard (chaque ligne tirée séparément)'),
            lootBox,
          )
        : null,
      h('h4', null, '✨ Rencontres et trésors'),
      encBox,
      m.terrains.length > 1 ? h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer ce terrain') : null,
    ),
  );
}

function encounterEditor(w: WorldDef, e: EncounterDef, changed: () => void, remove: () => void) {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${e.emoji ?? '✨'} ${e.name}`, h('span', { class: 'muted small' }, ` · ${e.on === 'explore' ? 'à l’exploration' : 'à la fouille'} · ${e.chance} %${e.once ? ' · une fois' : ''}`)),
    h(
      'div',
      { class: 'form' },
      h(
        'div',
        { class: 'row-fields' },
        field(e, 'name', { label: 'Nom' }, changed),
        field(e, 'emoji', { label: 'Emoji' }, changed),
        selectField('Quand', e.on, [{ value: 'explore', label: 'À l’exploration' }, { value: 'investigate', label: 'À la fouille' }], (v) => ((e.on = v as EncounterDef['on']), changed())),
        field(e, 'chance', { label: 'Chance %', type: 'number', min: 0, max: 100 }, changed),
      ),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!e.once, onchange: (ev: Event) => ((e.once = (ev.target as HTMLInputElement).checked || undefined), changed()) }), 'Une seule fois par joueur et par case (trésor)'),
      h('b', null, 'Texte'),
      textEditor(w, undefined, () => e.text, (v) => ((e.text = v), changed())),
      h('b', null, 'Effets'),
      effectsEditor(w, e.actions, changed),
      h('b', null, 'Seulement si…'),
      conditionEditor(w, undefined, e.when, (c) => ((e.when = c), changed())),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer'),
    ),
  );
}

function zoneEditor(w: WorldDef, m: MapDef, z: ZoneDef, changed: () => void, remove: () => void) {
  const weights = h('div');
  const drawW = () =>
    clear(
      weights,
      h('b', null, 'Terrains de la zone (poids ; vide = poids généraux)'),
      h(
        'div',
        { class: 'row-fields' },
        m.terrains.map((t) =>
          h(
            'label',
            { class: 'field small' },
            h('span', { class: 'field-label' }, `${t.emoji} ${t.name}`),
            h('input', {
              type: 'number',
              min: 0,
              value: z.terrains?.[t.id] ?? '',
              placeholder: '0',
              oninput: (e: Event) => {
                const v = Number((e.target as HTMLInputElement).value);
                z.terrains ??= {};
                if (v > 0) z.terrains[t.id] = v;
                else delete z.terrains[t.id];
                if (!Object.keys(z.terrains).length) delete z.terrains;
                changed();
              },
            }),
          ),
        ),
      ),
    );
  drawW();
  return h(
    'details',
    { class: 'card', style: `border-left: 4px solid ${zoneColor(m, z.id)}` },
    h('summary', null, `${z.emoji ?? '🗺️'} ${z.name}`, h('span', { class: 'muted small' }, ` · ${areasText(z)}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(z, 'name', { label: 'Nom' }, changed), field(z, 'emoji', { label: 'Emoji' }, changed)),
      field(z, 'description', { label: 'Description (son rôle : bois, mines, pêche…)', type: 'textarea' }, changed),
      h(
        'div',
        { class: 'row-fields' },
        h(
          'label',
          { class: 'field wide' },
          h('span', { class: 'field-label' }, 'Cases couvertes (rectangles, ex. « A1:E5, F3:G4 »)'),
          h('input', {
            value: areasText(z),
            onchange: (e: Event) => {
              const a = parseAreas((e.target as HTMLInputElement).value);
              if (!a?.length) return toast('Rectangles invalides : « A1:E5 » (coin haut-gauche : coin bas-droit), séparés par des virgules.', 'error');
              z.areas = a;
              changed();
            },
          }),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Point d’arrivée (repère, ex. C4)'),
          h('input', {
            value: z.home ? coord(z.home.x, z.home.y) : '',
            placeholder: 'C4',
            onchange: (e: Event) => {
              const v = (e.target as HTMLInputElement).value.trim();
              if (!v) return (delete z.home, changed());
              const c = parseCoord(v);
              if (!c) return toast('Case invalide (ex. C4).', 'error');
              z.home = c;
              changed();
            },
          }),
        ),
      ),
      h(
        'div',
        { class: 'row-fields' },
        selectField('Salon de la région (on y est emmené en entrant)', z.building ?? '', w.buildings.filter((b) => !m.plans?.some((p) => p.building === b.id)).map((b) => ({ value: b.id, label: `${b.emoji ?? ''} ${b.name}` })), (v) => ((z.building = v || undefined), changed()), { allowEmpty: 'Aucun' }),
        field(z, 'enterLabel', { label: 'Bouton pour y entrer', placeholder: 'Entrer dans la forêt' }, changed),
        field(z, 'exitLabel', { label: 'Bouton pour en sortir', placeholder: 'Sortir de la forêt' }, changed),
      ),
      weights,
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer cette zone'),
    ),
  );
}

function coordField(label: string, t: TileRef, changed: () => void) {
  return h(
    'label',
    { class: 'field' },
    h('span', { class: 'field-label' }, label),
    h('input', {
      value: coord(t.x, t.y),
      placeholder: 'C4',
      onchange: (e: Event) => {
        const c = parseCoord((e.target as HTMLInputElement).value);
        if (!c) return toast('Case invalide : une lettre puis un nombre (ex. C4).', 'error');
        t.x = c.x;
        t.y = c.y;
        changed();
      },
    }),
  );
}

function passageEditor(w: WorldDef, _m: MapDef, p: PassageDef, changed: () => void, remove: () => void) {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${p.emoji ?? '🚪'} ${p.name}`, h('span', { class: 'muted small' }, ` · ${coord(p.from.x, p.from.y)} → ${coord(p.to.x, p.to.y)}${p.hidden ? ` · caché (${p.chance ?? 25} %)` : ' · visible'}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(p, 'name', { label: 'Nom' }, changed), field(p, 'emoji', { label: 'Emoji' }, changed), coordField('Départ (case)', p.from, changed), coordField('Arrivée (case)', p.to, changed)),
      h(
        'div',
        { class: 'row-fields' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!p.hidden, onchange: (e: Event) => ((p.hidden = (e.target as HTMLInputElement).checked || undefined), changed()) }), 'Caché (se découvre en fouillant la case de départ)'),
        field(p, 'chance', { label: 'Chance de découverte à chaque fouille (%)', type: 'number', min: 0, max: 100 }, changed),
      ),
      h(
        'div',
        { class: 'row-fields' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!p.twoWay, onchange: (e: Event) => ((p.twoWay = (e.target as HTMLInputElement).checked || undefined), changed()) }), 'Dans les deux sens (on peut revenir par là)'),
        field(p, 'travelSec', { label: 'Durée du trajet (s ; vide = selon la distance)', type: 'number', min: 0 }, changed),
      ),
      h('b', null, 'Texte de la découverte (facultatif)'),
      textEditor(w, undefined, () => p.text ?? '', (v) => ((p.text = v || undefined), changed())),
      h('b', null, 'Pour le découvrir, il faut… (passage caché)'),
      conditionEditor(w, undefined, p.when, (c) => ((p.when = c), changed())),
      h('b', null, 'Pour l’emprunter, il faut… (une corde, une clé, un niveau)'),
      conditionEditor(w, undefined, p.requires, (c) => ((p.requires = c), changed())),
      field(p, 'requiresText', { label: 'Message si la condition manque', placeholder: 'Il te faut une corde pour franchir le ravin.' }, changed),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer'),
    ),
  );
}

function planEditor(w: WorldDef, m: MapDef, p: PlanDef, changed: () => void, remove: () => void) {
  const b = w.buildings.find((x) => x.id === p.building);
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${b?.emoji ?? '🏠'} ${b?.name ?? p.building}`, h('span', { class: 'muted small' }, ` · ${Object.entries(p.costs).map(([i, n]) => `${n} ${w.items.find((x) => x.id === i)?.name ?? i}`).join(', ') || 'aucun coût'}`)),
    h(
      'div',
      { class: 'form' },
      selectField('Bâtiment construit', p.building, w.buildings.filter((x) => x.id === p.building || (!m.plans?.some((pp) => pp.building === x.id) && !m.tiles?.some((t) => t.building === x.id))).map((x) => ({ value: x.id, label: `${x.emoji ?? ''} ${x.name}` })), (v) => ((p.building = v), changed())),
      h('b', null, 'Terrains où il peut s’élever'),
      h(
        'div',
        { class: 'row-fields' },
        m.terrains.map((t) =>
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', checked: p.terrains.includes(t.id), onchange: (e: Event) => ((p.terrains = (e.target as HTMLInputElement).checked ? [...p.terrains, t.id] : p.terrains.filter((x) => x !== t.id)), changed()) }),
            `${t.emoji} ${t.name}${t.buildable ? '' : ' (pas constructible)'}`,
          ),
        ),
      ),
      ...(m.zones?.length
        ? [
            h('b', null, 'Régions où il peut s’élever (aucune cochée : partout)'),
            h(
              'div',
              { class: 'row-fields' },
              m.zones.map((z) =>
                h(
                  'label',
                  { class: 'check' },
                  h('input', { type: 'checkbox', checked: !!p.zones?.includes(z.id), onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; const next = on ? [...(p.zones ?? []), z.id] : (p.zones ?? []).filter((x) => x !== z.id); p.zones = next.length ? next : undefined; changed(); } }),
                  `${z.emoji ?? '🗺️'} ${z.name}`,
                ),
              ),
            ),
          ]
        : []),
      h('b', null, 'Matériaux à livrer (par tous les joueurs)'),
      qtyMapEditor(w, p.costs, changed, { qty: 'Quantité', add: '+ Matériau' }),
      field(p, 'description', { label: 'Description (facultatif)', type: 'textarea' }, changed),
      h('b', null, 'Ouvrir le chantier seulement si… (plan découvert, quête…)'),
      conditionEditor(w, undefined, p.when, (c) => (c ? (p.when = c) : delete p.when, changed())),
      h('b', null, 'Pour celui qui pose la dernière pierre'),
      effectsEditor(w, (p.onBuilt ??= []), changed),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer ce plan'),
    ),
  );
}
