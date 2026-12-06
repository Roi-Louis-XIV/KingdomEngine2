/**
 * Petit monde de la refonte (village, sorties, régions, points de collecte, bâtiments reproductibles).
 *
 *        x: 0   1   2   3   4   5   6
 *  y=0   N   🌳A  N  [refuge] N  🌳B  N     région Nord (y 0–1)
 *  y=1   N   N   N   N   N   N   N
 *  y=2   ·   ·   v  [sortie N] v   ·   ·   village (x 2–4, y 2–4)
 *  y=3   ·   ·   v  [place]  [lot]  ·   ·
 *  y=4   ·   ·   v  [sortie S] v   ·   ·
 *  y=5   S   S   S   S   S   S   S          région Sud (y 5–6)
 *  y=6   S   S   S  [ponton] S   S   S      (grotte cachée en 3,5)
 */
import type { WorldDef } from '../src/index.ts';

type W = Record<string, unknown>;

export function mondeWorld(extra: { wild?: boolean } = {}): WorldDef {
  const screen = (id: string, widget: W) => ({ id, name: id, blocks: [{ type: 'notice' as const }, { type: 'widget' as const, widget }] });
  const lordship = { type: 'lordship', id: 'titre', name: 'Titre', currency: 'ecus', price: 500, tax: 5, maxPerPlayer: 3 };
  const w = {
    format: 'kingdom-world@1',
    id: 'test-monde',
    name: 'Test monde',
    settings: { maxActiveJobs: 1, bag: { capacity: 20 } },
    stats: [
      { id: 'ecus', name: 'Écus', kind: 'currency', initial: 1000, min: 0 },
      { id: 'xp', name: 'XP', kind: 'counter', initial: 0, min: 0 },
    ],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵' },
      { id: 'buche_chene', name: 'Bûche de chêne', emoji: '🪵' },
      { id: 'buche_bouleau', name: 'Bûche de bouleau', emoji: '🪵' },
      { id: 'pierre', name: 'Pierre', emoji: '🪨' },
      { id: 'cristal', name: 'Cristal', emoji: '💎' },
      { id: 'torche', name: 'Torche', emoji: '🔥' },
      { id: 'sac_cuir', name: 'Sac de cuir', emoji: '🎒', bagBonus: 10, bagSlot: 'sac', bulk: 0 },
      { id: 'charrette', name: 'Charrette simple', emoji: '🛒', bagBonus: 30, bagSlot: 'transport', bulk: 0 },
      { id: 'grande_charrette', name: 'Grande charrette', emoji: '🛒', bagBonus: 60, bagSlot: 'transport', bulk: 0 },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    map: {
      width: 7,
      height: 7,
      seed: 7,
      origin: { x: 3, y: 3 },
      movement: 'marche',
      village: 'village',
      terrains: [
        { id: 'plaine', name: 'Plaine', emoji: '🌾', weight: 1, buildable: true, investigate: { durationSec: 0, cooldownSec: 60, loot: [{ item: 'pierre', chance: 100, min: 1, max: 1 }] } },
        { id: 'foret', name: 'Forêt', emoji: '🌲', weight: 1, buildable: true, investigate: { durationSec: 0, cooldownSec: 60, loot: [] } },
        { id: 'colline', name: 'Colline', emoji: '⛰️', weight: 0, buildable: true, investigate: { durationSec: 0, cooldownSec: 60, loot: [] } },
        { id: 'montagne', name: 'Montagne', emoji: '🏔️', weight: 0, blocked: true },
        { id: 'mer', name: 'Mer', emoji: '🌊', weight: 0, blocked: true },
        { id: 'berge', name: 'Berge', emoji: '🏖️', weight: 0 },
        { id: 'riviere', name: 'Rivière', emoji: '🏞️', weight: 0, blocked: true },
      ],
      zones: [
        { id: 'village', name: 'Le Village', emoji: '🏘️', areas: [{ x: 2, y: 2, w: 3, h: 3 }], terrains: { plaine: 1 }, home: { x: 3, y: 3 }, building: 'place' },
        { id: 'nord', name: 'La Région Nord', emoji: '🌲', areas: [{ x: 0, y: 0, w: 7, h: 2 }], terrains: { plaine: 1, foret: 1 }, home: { x: 3, y: 0 }, building: 'refuge', wild: { elevation: 0.2 } },
        { id: 'sud', name: 'La Région Sud', emoji: '🌾', areas: [{ x: 0, y: 5, w: 7, h: 2 }], terrains: { plaine: 1 }, home: { x: 3, y: 6 }, building: 'ponton', wild: { elevation: -0.2, moisture: 0.2 } },
      ],
      tiles: [
        { x: 3, y: 3, terrain: 'plaine', name: 'Place du village', building: 'place' },
        { x: 3, y: 2, terrain: 'plaine', name: 'Sortie Nord', building: 'sortie-nord' },
        { x: 3, y: 4, terrain: 'plaine', name: 'Sortie Sud', building: 'sortie-sud' },
        { x: 4, y: 3, terrain: 'plaine', name: 'Le lot de la taverne' },
        { x: 3, y: 0, terrain: 'plaine', name: 'Le refuge', building: 'refuge' },
        { x: 3, y: 6, terrain: 'plaine', name: 'Le ponton', building: 'ponton' },
        { x: 1, y: 0, terrain: 'foret' },
        { x: 5, y: 0, terrain: 'foret' },
        { x: 3, y: 5, terrain: 'colline' },
      ],
      exits: [
        { id: 'nord', building: 'sortie-nord', to: 'nord', label: 'Prendre la route du nord' },
        { id: 'sud', building: 'sortie-sud', to: 'sud' },
      ],
      spots: [
        {
          id: 'chenes',
          name: 'Forêt de chênes',
          emoji: '🌳',
          x: 1,
          y: 0,
          kind: 'foret-chene',
          plans: ['camp'],
          yield: 1.5,
          produce: { buche: 'buche_chene' },
          gather: { label: 'Ramasser du bois', durationSec: 20, cooldownSec: 300, loot: [{ item: 'buche', chance: 100, min: 2, max: 2 }] },
        },
        { id: 'bouleaux', name: 'Forêt de bouleaux', emoji: '🌳', x: 5, y: 0, kind: 'foret-bouleau', plans: ['camp'], produce: { buche: 'buche_bouleau' } },
        {
          id: 'grotte',
          name: 'La grotte aux cristaux',
          emoji: '🕳️',
          x: 3,
          y: 5,
          hidden: true,
          chance: 100,
          secrets: [
            {
              id: 'galerie',
              name: 'La galerie obscure',
              emoji: '🔦',
              description: 'Une galerie s’enfonce dans le noir.',
              requires: { type: 'item', item: 'torche', op: 'gte', value: 1 },
              requiresText: 'Il fait trop noir : il te faut une torche.',
              durationSec: 10,
              costs: [{ type: 'item.take', item: 'torche', qty: 1 }],
              loot: [{ item: 'cristal', chance: 100, min: 1, max: 1 }],
              reveals: { spot: 'filon' },
            },
          ],
        },
        { id: 'filon', name: 'Le filon profond', emoji: '💎', x: 2, y: 5, hidden: true, chance: 0, gather: { durationSec: 0, cooldownSec: 60, loot: [{ item: 'cristal', chance: 100, min: 1, max: 1 }] } },
      ],
      plans: [
        { building: 'camp', terrains: [], atSpots: true, costs: { pierre: 1 } },
        { building: 'taverne', terrains: ['plaine'], zones: ['village'], costs: { pierre: 1 } },
      ],
      ...(extra.wild
        ? {
            wild: {
              radius: 60,
              scale: 5,
              sea: 'mer',
              coast: 'berge',
              river: 'riviere',
              biomes: [
                { terrain: 'montagne', elevation: [0.82, 1] },
                { terrain: 'colline', elevation: [0.62, 0.82] },
                { terrain: 'foret', moisture: [0.5, 1] },
                { terrain: 'plaine' },
              ],
              spotChance: 30,
              spots: [{ id: 'chenaie', name: 'Chênaie sauvage', emoji: '🌳', terrains: ['foret'], plans: ['camp'], produce: { buche: 'buche_chene' }, yieldRange: [0.8, 1.6] }],
            },
          }
        : {}),
    },
    buildings: [
      { id: 'place', name: 'Place du village', emoji: '⛲', modules: [], screens: [screen('accueil', { kind: 'nav' }), screen('carte', { kind: 'map' }), screen('expe', { kind: 'expedition' })], homeScreen: 'accueil' },
      {
        id: 'sortie-nord',
        name: 'Sortie Nord',
        emoji: '🚪',
        modules: [],
        screens: [screen('accueil', { kind: 'nav' })],
        homeScreen: 'accueil',
        levels: [
          { name: 'Porte en bois rudimentaire', costs: { buche: 2 } },
          { name: 'Porte en bois renforcée', costs: { buche: 4 } },
        ],
      },
      { id: 'sortie-sud', name: 'Sortie Sud', emoji: '🚪', modules: [], screens: [screen('accueil', { kind: 'nav' })], homeScreen: 'accueil' },
      { id: 'refuge', name: 'Le refuge', emoji: '🏕️', modules: [], screens: [screen('accueil', { kind: 'nav' }), screen('carte', { kind: 'map' }), screen('expe', { kind: 'expedition' })], homeScreen: 'accueil' },
      { id: 'ponton', name: 'Le ponton', emoji: '⚓', modules: [], screens: [screen('accueil', { kind: 'nav' }), screen('carte', { kind: 'map' }), screen('expe', { kind: 'expedition' })], homeScreen: 'accueil' },
      {
        id: 'camp',
        name: 'Camp de bûcherons',
        emoji: '🪓',
        repeatable: true,
        modules: [
          { type: 'inventory', id: 'stock', name: 'Stock', initial: { buche: 5 }, targets: {} },
          { type: 'activity', id: 'travaux', name: 'Travaux', activities: [{ id: 'abattre', name: 'Abattre', durationSec: 0, cooldownSec: 0, costs: [], rolls: 1, results: [{ weight: 1, label: 'Un arbre', actions: [{ type: 'item.give', item: 'buche', qty: 2 }] }] }] },
          lordship,
        ],
        screens: [
          { id: 'accueil', name: 'Accueil', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'activity.board', activity: 'travaux' } }] },
          { id: 'titre', name: 'Titre', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'titre' } }] },
        ],
        homeScreen: 'accueil',
      },
      { id: 'taverne', name: 'Taverne', emoji: '🍺', modules: [], screens: [{ id: 'accueil', name: 'Accueil', blocks: [{ type: 'text', text: 'La taverne' }] }], homeScreen: 'accueil' },
    ],
  };
  return w as unknown as WorldDef;
}

/**
 * Variante « par salon vocal » : la Place voit les portes et la taverne ; la Porte Nord voit le village et les deux
 * forêts du Nord (lieux naturels) ; le salon d'expédition du Nord (le refuge) est caché : on y va en voyageant.
 */
export function salonsWorld(): WorldDef {
  const w = mondeWorld({ wild: true }) as unknown as { map: Record<string, unknown>; buildings: Record<string, unknown>[]; items: Record<string, unknown>[]; quests?: unknown };
  const m = w.map as { navigation?: string; tiles: Record<string, unknown>[]; expeditions?: unknown[] };
  m.navigation = 'salons';
  w.items.push({ id: 'pain', name: 'Pain', emoji: '🍞', consumable: { effects: [] } }, { id: 'epee', name: 'Épée', emoji: '🗡️', equipment: { slot: 'arme', attack: 2 } });
  w.quests = { xpStat: 'xp', offers: 3, rerollMinutes: 30, quests: [], levels: [{ name: 'Vagabond', emoji: '🥾', minXp: 0, weights: [1, 0, 0] }, { name: 'Éclaireur', emoji: '🧭', minXp: 100, weights: [1, 0, 0] }] };
  const by = (id: string) => w.buildings.find((b) => b.id === id)!;
  by('place').links = ['sortie-nord', 'sortie-sud', 'taverne'];
  by('sortie-nord').links = ['place', 'sortie-sud', 'taverne', 'lieu-chenes', 'lieu-bouleaux', 'lieu-grotte'];
  by('sortie-nord').travel = [{ to: 'refuge', label: 'Voyager vers les montagnes', emoji: '🏔️' }];
  by('sortie-sud').links = ['place', 'sortie-nord', 'taverne'];
  by('refuge').hidden = true;
  by('refuge').links = ['sortie-nord'];
  by('refuge').homeScreen = 'expe';
  const lieu = (id: string, name: string, x: number, y: number, terrain: string) => {
    w.buildings.push({ id, name, emoji: '🌳', natural: true, links: ['sortie-nord', 'lieu-chenes', 'lieu-bouleaux'], modules: [], screens: [{ id: 'accueil', name: 'Accueil', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'nav' } }] }], homeScreen: 'accueil' });
    m.tiles = m.tiles.filter((t) => !(t.x === x && t.y === y));
    m.tiles.push({ x, y, terrain, building: id });
  };
  lieu('lieu-chenes', 'Forêt de chênes', 1, 0, 'foret');
  lieu('lieu-bouleaux', 'Forêt de bouleaux', 5, 0, 'foret');
  lieu('lieu-grotte', 'La grotte aux cristaux', 3, 5, 'colline');
  m.expeditions = [
    { id: 'contreforts', name: 'Les contreforts', emoji: '⛰️', from: 'refuge', start: { x: 3, y: -2 }, provisions: { items: ['pain'], qty: 2 },
      objective: 'Trouver le vieux cairn, au nord.',
      destination: { x: 3, y: -4, name: 'Le vieux cairn', emoji: '🗿', text: 'Un tas de pierres, et dessous une bourse.', actions: [{ type: 'item.give', item: 'pain', qty: 5 }] },
      encounters: [{ id: 'loup', name: 'Un loup', emoji: '🐺', chance: 100, when: { type: 'equipment', slot: 'arme' }, text: 'Ton épée le fait fuir.', actions: [{ type: 'stat.add', stat: 'xp', amount: 7 }], otherwise: { text: 'Sans arme, tu fuis.', actions: [{ type: 'stat.add', stat: 'xp', amount: 1 }] } }] },
    { id: 'cimes', name: 'Les cimes', emoji: '🏔️', from: 'refuge', start: { x: 3, y: -12 }, minLevel: 2, equipment: ['arme'], provisions: { items: ['pain'], qty: 3 } },
  ];
  return w as unknown as WorldDef;
}
