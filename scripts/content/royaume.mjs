// Génère content/royaume-exploration/world.json : « Le Royaume — exploration ».
// Refonte du 6 décembre 2026 (cahier des charges de Louis) : un village prédéfini que l'on développe depuis la
// Place, quatre sorties améliorables (de simple chemin à porte monumentale) vers quatre régions, des points de
// collecte où bâtir autant de camps, mines, fermes, carrières et ports qu'il y a de bons emplacements, et des
// expéditions à la première personne qui font naître le monde au-delà de la carte (terres sauvages persistantes).
// Au quotidien, on circule par menus ; l'exploration pas à pas est réservée aux expéditions.
// Lancer : node scripts/content/royaume.mjs
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moreExpeditions } from './royaume-expeditions.mjs';
import { moreQuests } from './royaume-quests.mjs';

const out = join(dirname(fileURLToPath(import.meta.url)), '../../content/royaume-exploration/world.json');

// Mode test rapide (demandé par Louis le 3 décembre) : toutes les durées ramenées à environ 20 secondes
// (exploration d'une case voisine, fouille et son délai, travaux des bâtiments, prière). Mettre à false pour le vrai rythme.
const RAPIDE = true;

// ---------------------------------------------------------------------------
// Aides
// ---------------------------------------------------------------------------
const give = (item, qty = 1) => ({ type: 'item.give', item, qty });
const take = (item, qty = 1) => ({ type: 'item.take', item, qty });
const stat = (s, amount) => ({ type: 'stat.add', stat: s, amount });
const energy = (n) => stat('energie', -n);
const xp = (n) => stat('xp', n);
const go = (label, screen, o = {}) => ({ label, rule: { onSuccess: { goto: screen } }, ...o });
const buttons = (list) => ({ type: 'buttons', buttons: list });
const text = (t) => ({ type: 'text', text: t });
const box = (children, accent) => ({ type: 'container', children, ...(accent ? { accent } : {}) });
const widget = (w) => ({ type: 'widget', widget: w });
const notice = () => ({ type: 'notice' });
// Interfaces comme celles des lieux de la bêta (Louis, 4 décembre) : un en-tête (titre, ambiance, informations
// utiles), puis un menu en sections (titre, description, bouton), puis une rangée de boutons.
const header = (title, intro, info, accent) => box([text(`## ${title}\n*${intro}*`), text(info.join('\n'))], accent);
const section = (label, desc, button, screen, o = {}) => ({ type: 'section', text: `**${label}**\n${desc}`, button: { label: button, rule: { onSuccess: { goto: screen } }, ...o } });
const menu = (title, items, accent) => box([text(`### ${title}`), ...items.flatMap((x, i) => (i ? [{ type: 'separator' }, x] : [x]))], accent);
const INFO = {
  niveau: '🏰 **Niveau {building.level}** · {building.levelName}',
  bourse: '💰 **Votre bourse :** {player.stat.ecus} écus',
  endurance: '⚡ **Endurance :** {player.stat.energie}/100',
  sac: '🎒 **Sac :** {player.bag}',
  metier: '👷 **Métier :** {player.job}',
  region: '🗺️ **Région :** {player.zone}',
  meteo: '🌦️ **Météo :** {var.meteo.label}',
};
/** Couleur de chaque lieu (comme dans la bêta, chacun la sienne). */
const COLORS = { tannerie: 0x6b4226, tailleur: 0x7a4b8c, charpentier: 0x8b5a2b, carriere: 0x8a7f6a, camp: 0x7a5230, scierie: 0x9a6a2f, moulin: 0xc9a227, port: 0x2f6fa8, place: 0x0a6b45, 'camp-oree': 0x2f7a3a, refuge: 0x6b6b7a, cabane: 0x4a6b3a, ponton: 0x2f5fa8 };
const loot = (item, chance, min, max = min) => ({ item, chance, min, max });

/** Activité temporisée simple. */
function activity(id, name, emoji, o) {
  return {
    id,
    name,
    emoji,
    ...(o.description ? { description: o.description } : {}),
    durationSec: o.duration ?? 120,
    cooldownSec: o.cooldown ?? 0,
    costs: o.costs ?? [],
    ...(o.job ? { job: { id: o.job, xp: o.jobXp ?? 6 } } : {}),
    rolls: 1,
    results: o.results ?? [{ weight: 1, label: o.label ?? name, actions: o.actions ?? [] }],
    ...(o.when ? { when: o.when } : {}),
  };
}
/** Réservé à un niveau du bâtiment (amélioration). */
const atLevel = (building, value) => ({ type: 'buildingLevel', building, op: 'gte', value });

// ---------------------------------------------------------------------------
// Statistiques, objets, métiers
// ---------------------------------------------------------------------------
const stats = [
  { id: 'ecus', name: 'Écus', emoji: '💰', min: 0, initial: 0, kind: 'currency', unit: 'écus' },
  { id: 'xp', name: 'XP', emoji: '⭐', min: 0, initial: 0, kind: 'value', unit: 'XP' },
  { id: 'energie', name: 'Endurance', emoji: '⚡', min: 0, max: 100, initial: 100, kind: 'gauge', drift: { amount: 2, everySec: 60, restSec: 120 } },
];

const food = (amount) => ({ effects: [stat('energie', amount)] });
const items = [
  // Objets de prestige (Louis, 4 décembre) : très chers, ils retirent de l'argent quand les bourses débordent.
  { id: 'blason', name: 'Blason familial', emoji: '🛡️', category: 'Prestige', description: 'Tes armoiries, peintes par l’héraldiste du Roi.', baseValue: 2000 },
  { id: 'banniere', name: 'Bannière brodée', emoji: '🚩', category: 'Prestige', description: 'Une bannière à tes couleurs, brodée de fil d’or.', baseValue: 5000 },
  { id: 'statue', name: 'Statue à ton effigie', emoji: '🗿', category: 'Prestige', description: 'Pour que le Royaume se souvienne de toi.', baseValue: 20000 },
  { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Ressources' },
  { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux' },
  { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Ressources' },
  { id: 'minerai', name: 'Minerai de fer', emoji: '⚫', category: 'Ressources' },
  { id: 'lingot', name: 'Lingot de fer', emoji: '🔩', category: 'Matériaux' },
    { id: 'farine', name: 'Sac de farine', emoji: '🥡', category: 'Matériaux' },
  { id: 'herbes', name: 'Herbes sauvages', emoji: '🌿', category: 'Ressources' },
  { id: 'plume', name: 'Plume', emoji: '🪶', category: 'Ressources' },
  { id: 'corde', name: 'Corde', emoji: '🪢', category: 'Outils' },
  { id: 'gemme', name: 'Gemme brute', emoji: '💎', category: 'Trésors' },
  { id: 'piece', name: 'Pièce ancienne', emoji: '🪙', category: 'Trésors' },
  { id: 'carte_tresor', name: 'Carte au trésor déchirée', emoji: '📜', category: 'Trésors' },
  { id: 'champignon', name: 'Champignon', emoji: '🍄', category: 'Vivres', consumable: food(5) },
  { id: 'baies', name: 'Baies', emoji: '🫐', category: 'Vivres', consumable: food(8) },
  { id: 'poisson', name: 'Poisson', emoji: '🐟', category: 'Vivres', consumable: food(10) },
  { id: 'pain', name: 'Pain', emoji: '🍞', category: 'Vivres', consumable: food(25) },
  { id: 'soupe', name: 'Soupe', emoji: '🥣', category: 'Vivres', consumable: food(35) },
  // Sac limité (Louis, 4 décembre) : de quoi l'agrandir.
  // Transport (refonte du 6 décembre) : un sac et une charrette à la fois ; seule la meilleure de chaque sorte compte.
  { id: 'sac', name: 'Sac de cuir', emoji: '🎒', category: 'Transport', description: 'Agrandit ton sac de 30 places.', baseValue: 40, bagBonus: 30, bagSlot: 'sac', bulk: 0 },
  { id: 'charrette_rudimentaire', name: 'Charrette rudimentaire', emoji: '🛒', category: 'Transport', description: 'Quatre planches et deux roues : +50 places. Une seule charrette compte à la fois.', baseValue: 80, bagBonus: 50, bagSlot: 'transport', bulk: 0 },
  { id: 'charrette', name: 'Charrette simple', emoji: '🛒', category: 'Transport', description: 'Une vraie caisse sur un essieu ferré : +100 places.', baseValue: 150, bagBonus: 100, bagSlot: 'transport', bulk: 0 },
  { id: 'charrette_renforcee', name: 'Charrette renforcée', emoji: '🛒', category: 'Transport', description: 'Chêne et ferrures : +250 places.', baseValue: 500, bagBonus: 250, bagSlot: 'transport', bulk: 0 },
  { id: 'grande_charrette', name: 'Grande charrette', emoji: '🛻', category: 'Transport', description: 'Chêne et bouleau, quatre roues : +500 places.', baseValue: 1200, bagBonus: 500, bagSlot: 'transport', bulk: 0 },
  { id: 'charrette_transport', name: 'Charrette de transport', emoji: '🚚', category: 'Transport', description: 'Le chariot des marchands, en sapin léger : +700 places.', baseValue: 2500, bagBonus: 700, bagSlot: 'transport', bulk: 0 },
  { id: 'charrette_prestige', name: 'Charrette de prestige', emoji: '👑', category: 'Transport', description: 'Bois précieux et dorures : +500 places, et tout le Royaume se retourne sur ton passage.', baseValue: 6000, bagBonus: 500, bagSlot: 'transport', bulk: 0 },
  // Essences de bois (refonte du 6 décembre) : chaque forêt donne la sienne ; le charpentier en a besoin.
  { id: 'bois_noble', name: 'Belle bûche', emoji: '🪵', category: 'Ressources', description: 'Un beau tronc d’une essence commune.' },
  { id: 'buche_chene', name: 'Bûche de chêne', emoji: '🪵', category: 'Ressources', description: 'Dur et lourd : le bois des charrettes solides.', baseValue: 5 },
  { id: 'buche_bouleau', name: 'Bûche de bouleau', emoji: '🪵', category: 'Ressources', description: 'Clair et souple.', baseValue: 4 },
  { id: 'buche_sapin', name: 'Bûche de sapin', emoji: '🪵', category: 'Ressources', description: 'Léger et droit.', baseValue: 4 },
  { id: 'planche_chene', name: 'Planche de chêne', emoji: '🟫', category: 'Matériaux', baseValue: 10 },
  { id: 'planche_bouleau', name: 'Planche de bouleau', emoji: '🟫', category: 'Matériaux', baseValue: 8 },
  { id: 'planche_sapin', name: 'Planche de sapin', emoji: '🟫', category: 'Matériaux', baseValue: 8 },
  // Carrières.
  { id: 'roche', name: 'Roche brute', emoji: '🪨', category: 'Ressources' },
  { id: 'argile', name: 'Argile', emoji: '🟤', category: 'Ressources', baseValue: 3 },
  { id: 'calcaire', name: 'Pierre de taille calcaire', emoji: '🧱', category: 'Matériaux', baseValue: 6 },
  // Expéditions : de la lumière pour les galeries obscures.
  { id: 'charbon', name: 'Charbon de bois', emoji: '⚫', category: 'Matériaux', baseValue: 3 },
  { id: 'torche', name: 'Torche', emoji: '🔥', category: 'Expédition', description: 'Elle éclaire une galerie obscure, le temps d’y descendre.', baseValue: 6 },
  { id: 'briquet', name: 'Briquet à silex', emoji: '🪨', category: 'Expédition', description: 'Pour allumer une torche, même sous terre.', baseValue: 30, tool: { maxDurability: 10 } },
];

// Recettes à découvrir (Louis, 4 décembre : pendant la bêta, personne ne savait comment fabriquer certains objets).
// Chacune s'apprend en lisant un parchemin trouvé en fouillant (surtout dans les ruines).
const knowledge = [
  { id: 'rec-soupe', name: 'Soupe du marais', emoji: '🥣', kind: 'recette', description: 'Herbes, champignons et poisson : la soupe qui redonne des forces.' },
  { id: 'rec-corde', name: 'Corde tressée', emoji: '🪢', kind: 'recette', description: 'Tresser des herbes solides, renforcées d’une plume.' },
];
const parchemin = (k) => ({ id: `parchemin-${k.id}`, name: k.kind === 'plan' ? k.name : `Recette : ${k.name}`, emoji: '📜', category: 'Parchemins', description: `À lire pour apprendre : ${k.name}.`, baseValue: 15, bulk: 0, consumable: { effects: [{ type: 'knowledge.learn', knowledge: k.id }] } });
items.push(...knowledge.map(parchemin));

// Stock de plans du colporteur : pas plus que d'emplacements sur la carte (un bâtiment par point de collecte :
// 5 forêts pour les camps et les maisons forestières, 3 carrières, 2 gisements visibles, 4 plaines). On ne bâtit
// pas sur les lieux découverts au loin (Louis : plus tard, une nouvelle place de village pour fonder une ville).
const PLAN_STOCK = { 'parchemin-plan-camp': 3, 'parchemin-plan-foret': 2, 'parchemin-plan-carriere': 3, 'parchemin-plan-mine': 2, 'parchemin-plan-ferme': 4, 'parchemin-plan-scierie': 1, 'parchemin-plan-charpentier': 1, 'parchemin-plan-tannerie': 1, 'parchemin-plan-tailleur': 1 };

// Plans de bâtiments (Louis, 6 décembre au soir) : un parchemin à avoir sur soi. Sans lui, le bâtiment n'apparaît pas
// parmi ceux qu'on peut bâtir ; ouvrir le chantier l'utilise. Les plans simples se vendent chez le colporteur, les
// autres se trouvent (expéditions, ruines, fouilles).
const PLAN_ITEMS = [
  ['camp', 'Plan du camp de bûcherons', 'Un abri, un billot et une cabane à outils.', 20],
  ['carriere', 'Plan de la carrière', 'Des gradins taillés dans la roche et un treuil.', 20],
  ['mine', 'Plan de la mine', 'Une galerie étayée, des rails et un puits d’aération.', 30],
  ['ferme', 'Plan de la ferme', 'Une grange, un poulailler et des champs clos.', 40],
  ['foret', 'Plan de la maison forestière', 'La cabane du garde, ses pépinières et ses ruches.', 40],
  ['scierie', 'Plan de la scierie', 'Une roue, une grande scie et un hangar à planches.', 60],
  ['charpentier', 'Plan de l’atelier du charpentier', 'Des établis, un tour et une cour pour les charrettes.', 75],
  ['tannerie', 'Plan de la tannerie', 'Des cuves, des séchoirs et un grand chevalet pour les peaux.', 60],
  ['tailleur', 'Plan de l’atelier du tailleur', 'Un rouet, un métier à tisser et une grande table de coupe.', 75],
  ['forge', 'Plan de la forge', 'Le foyer, le soufflet, l’enclume.', 100],
  ['moulin', 'Plan du moulin', 'Les ailes, la meule, le grenier.', 100],
  ['port', 'Plan du port de pêche', 'Un ponton sur pilotis et des séchoirs à filets.', 100],
  ['pont', 'Plan du pont', 'Des piles de pierre et un tablier de planches.', 120],
  ['taverne', 'Plan de la taverne', 'Une grande salle, une cave, un comptoir.', 120],
  ['eglise', 'Plan de l’église', 'Le grand œuvre : nef, clocher et vitraux.', 250],
];
const planItem = (b) => `parchemin-plan-${b}`;

// Sacs et vêtements (Louis, 6 décembre au soir) : la tannerie fait le cuir, l'atelier du tailleur la toile, le drap,
// les sacs et les vêtements. Lin et laine à la ferme, peaux à la maison forestière (collets) et en expédition.
// Les vêtements protègent en expédition : la cape du blizzard, les bottes des sangsues.
items.push(
  { id: 'peau', name: 'Peau de bête', emoji: '🟫', category: 'Matières premières', description: 'Une peau brute, à tanner.', baseValue: 6 },
  { id: 'laine', name: 'Laine', emoji: '🐑', category: 'Matières premières', description: 'Tondue à la ferme.', baseValue: 4 },
  { id: 'lin', name: 'Lin', emoji: '🌱', category: 'Matières premières', description: 'Des tiges de lin, à filer.', baseValue: 3 },
  { id: 'cuir', name: 'Cuir', emoji: '🟤', category: 'Matières premières', description: 'Une peau tannée, souple et solide.', baseValue: 15 },
  { id: 'cuir_epais', name: 'Cuir épais', emoji: '🟫', category: 'Matières premières', description: 'Plusieurs couches de cuir, pour ce qui doit durer.', baseValue: 45 },
  { id: 'laniere', name: 'Lanière de cuir', emoji: '➰', category: 'Matières premières', description: 'Pour coudre, attacher et porter.', baseValue: 4 },
  { id: 'fil', name: 'Fil de lin', emoji: '🧵', category: 'Matières premières', baseValue: 3 },
  { id: 'toile', name: 'Toile de lin', emoji: '🏳️', category: 'Matières premières', description: 'Une toile légère et solide.', baseValue: 14 },
  { id: 'drap', name: 'Drap de laine', emoji: '🧶', category: 'Matières premières', description: 'Un drap épais et chaud.', baseValue: 18 },
  { id: 'sac_toile', name: 'Besace de toile', emoji: '👝', category: 'Transport', description: 'Agrandit ton sac de 15 places (le meilleur sac seul compte).', baseValue: 30, bagBonus: 15, bagSlot: 'sac', bulk: 0 },
  { id: 'sac_voyage', name: 'Sac à dos du voyageur', emoji: '🎒', category: 'Transport', description: 'Agrandit ton sac de 50 places (le meilleur sac seul compte).', baseValue: 160, bagBonus: 50, bagSlot: 'sac', bulk: 0 },
  { id: 'grand_sac', name: 'Grand sac à dos d’expédition', emoji: '🎒', category: 'Transport', description: 'Agrandit ton sac de 80 places (le meilleur sac seul compte).', baseValue: 400, bagBonus: 80, bagSlot: 'sac', bulk: 0 },
  { id: 'cape', name: 'Cape de voyage', emoji: '🧥', category: 'Vêtements', description: 'Protège du vent et du froid en expédition.', baseValue: 70, equipment: { slot: 'dos', defense: 1 } },
  { id: 'bottes', name: 'Bottes de cuir', emoji: '🥾', category: 'Vêtements', description: 'Pour marcher dans la boue sans craindre les sangsues.', baseValue: 60, equipment: { slot: 'pieds', defense: 1 } },
  { id: 'gants', name: 'Gants de cuir', emoji: '🧤', category: 'Vêtements', description: 'Pour travailler sans s’écorcher les mains.', baseValue: 45, equipment: { slot: 'mains', defense: 1 } },
  { id: 'tunique', name: 'Tunique matelassée', emoji: '👕', category: 'Vêtements', description: 'Toile et drap cousus en couches.', baseValue: 80, equipment: { slot: 'armure', defense: 1 } },
);
items.push(...PLAN_ITEMS.map(([b, name, description, baseValue]) => ({ id: planItem(b), name, emoji: '📜', category: 'Plans', description: `${description} À avoir sur soi pour ouvrir le chantier : il est utilisé.`, baseValue, bulk: 0 })));
const knows = (id) => ({ type: 'knows', knowledge: id });

const jobs = [
  { id: 'bucheron', name: 'Bûcheron', emoji: '🪓', xpPerLevel: 120, maxLevel: 5 },
  { id: 'mineur', name: 'Mineur', emoji: '⛏️', xpPerLevel: 120, maxLevel: 5 },
  { id: 'fermier', name: 'Fermier', emoji: '🌾', xpPerLevel: 120, maxLevel: 5 },
  { id: 'pecheur', name: 'Pêcheur', emoji: '🎣', xpPerLevel: 120, maxLevel: 5 },
  { id: 'artisan', name: 'Artisan', emoji: '🔨', xpPerLevel: 120, maxLevel: 5 },
  { id: 'cuisinier', name: 'Cuisinier', emoji: '🧑‍🍳', xpPerLevel: 120, maxLevel: 5 },
  { id: 'charpentier', name: 'Charpentier', emoji: '🪚', xpPerLevel: 120, maxLevel: 5 },
  { id: 'tanneur', name: 'Tanneur', emoji: '🟤', xpPerLevel: 120, maxLevel: 5 },
  { id: 'tailleur', name: 'Tailleur', emoji: '🧵', xpPerLevel: 120, maxLevel: 5 },
];

// ---------------------------------------------------------------------------
// Carte
// ---------------------------------------------------------------------------
// Le Royaume : 21×21 cases. Le village (7×7) au centre, quatre régions autour, séparées par des haies et des
// fourrés ; au-delà du bord, les terres sauvages se génèrent au fil des expéditions.
const W = 21;
const H = 21;
const ORIGIN = { x: 10, y: 10 };

const terrains = [
  {
    id: 'plaine',
    name: 'Plaine',
    emoji: '🌾',
    description: 'Des herbes hautes à perte de vue, idéales pour bâtir ou cultiver.',
    weight: 28,
    buildable: true,
    exploreSec: 120,
    exploreCosts: [energy(4)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 240, cooldownSec: 1800, costs: [energy(5)], actions: [xp(2)], loot: [loot('gerbe', 50, 1, 3), loot('herbes', 35, 1, 2), loot('pierre', 55, 1, 3), loot('buche', 30, 1, 2)] },
    encounters: [
      { id: 'voyageur', name: 'Un voyageur', emoji: '🧳', on: 'investigate', chance: 8, text: 'Un voyageur égaré te paie pour le remettre sur la route.', actions: [stat('ecus', 10)] },
      { id: 'piece-plaine', name: 'Une pièce dans l’herbe', emoji: '🪙', on: 'investigate', chance: 6, once: true, text: 'Quelque chose brille entre deux touffes d’herbe.', actions: [give('piece')] },
    ],
  },
  {
    id: 'foret',
    name: 'Forêt',
    emoji: '🌲',
    description: 'De grands arbres serrés, du bois en abondance et des sentiers à peine marqués.',
    weight: 26,
    buildable: true,
    exploreSec: 180,
    exploreCosts: [energy(5)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 300, cooldownSec: 1800, costs: [energy(6)], actions: [xp(2)], loot: [loot('buche', 95, 3, 5), loot('pierre', 40, 1, 2), loot('champignon', 35, 1, 3), loot('baies', 30, 1, 3), loot('plume', 12, 1)] },
    encounters: [
      { id: 'loup', name: 'Un loup', emoji: '🐺', on: 'explore', chance: 10, text: 'Un loup te prend en chasse : tu t’en sors, épuisé·e.', actions: [energy(10)] },
      { id: 'coffre-foret', name: 'Un coffre sous les racines', emoji: '🧰', on: 'investigate', chance: 6, once: true, text: 'Entre les racines d’un vieux chêne, un coffre moussu.', actions: [give('piece', 2), stat('ecus', 15)] },
    ],
  },
  {
    id: 'colline',
    name: 'Colline',
    emoji: '⛰️',
    description: 'Des pentes rocheuses, des affleurements de fer et un vent qui porte loin.',
    weight: 14,
    buildable: true,
    exploreSec: 240,
    exploreCosts: [energy(6)],
    exploreActions: [xp(4)],
    investigate: { durationSec: 360, cooldownSec: 2400, costs: [energy(8)], actions: [xp(3)], loot: [loot('pierre', 95, 3, 5), loot('minerai', 45, 1, 2), loot('gemme', 3, 1), loot('parchemin-plan-forge', 4, 1)] },
    encounters: [{ id: 'eboulis', name: 'Un éboulis', emoji: '🪨', on: 'explore', chance: 8, text: 'Des pierres dévalent la pente : tu t’abrites de justesse.', actions: [energy(8)] }],
  },
  {
    id: 'berge',
    name: 'Berge',
    emoji: '🎣',
    description: 'Une rive calme où les poissons viennent mordre.',
    weight: 6,
    buildable: true,
    exploreSec: 150,
    exploreCosts: [energy(4)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 240, cooldownSec: 1500, costs: [energy(5)], actions: [xp(2)], loot: [loot('poisson', 65, 1, 3), loot('herbes', 20, 1), loot('parchemin-rec-corde', 5, 1), loot('parchemin-plan-port', 3, 1)] },
  },
  {
    id: 'marais',
    name: 'Marais',
    emoji: '🐸',
    description: 'Une eau stagnante, des herbes rares… et des lueurs étranges à la nuit tombée.',
    weight: 7,
    exploreSec: 240,
    exploreCosts: [energy(7)],
    exploreActions: [xp(4)],
    investigate: { durationSec: 300, cooldownSec: 2400, costs: [energy(7)], actions: [xp(3)], loot: [loot('herbes', 70, 2, 3), loot('champignon', 40, 1, 2), loot('parchemin-rec-soupe', 6, 1)] },
    encounters: [{ id: 'feu-follet', name: 'Un feu follet', emoji: '👻', on: 'explore', chance: 15, text: 'Une lueur t’égare dans la vase pendant de longues minutes.', actions: [energy(6)] }],
  },
  {
    id: 'ruines',
    name: 'Ruines',
    emoji: '🏚️',
    description: 'Les restes d’un ancien bourg. Quelqu’un vivait ici, bien avant le Royaume.',
    weight: 3,
    exploreSec: 300,
    exploreCosts: [energy(6)],
    exploreActions: [xp(6)],
    investigate: { durationSec: 600, cooldownSec: 7200, costs: [energy(10)], actions: [xp(5)], loot: [loot('piece', 50, 1, 3), loot('carte_tresor', 10, 1), loot('gemme', 8, 1), loot('parchemin-plan-moulin', 18, 1), loot('parchemin-plan-taverne', 15, 1), loot('parchemin-plan-forge', 15, 1), loot('parchemin-plan-port', 12, 1), loot('parchemin-plan-pont', 12, 1), loot('parchemin-plan-eglise', 8, 1), loot('parchemin-rec-soupe', 15, 1), loot('parchemin-rec-corde', 15, 1)] },
    encounters: [{ id: 'tresor-oublie', name: 'Un trésor oublié', emoji: '💰', on: 'investigate', chance: 20, once: true, text: 'Sous une dalle descellée, une bourse oubliée depuis des siècles.', actions: [stat('ecus', 50)] }],
  },
  {
    id: 'prairie',
    name: 'Prairie',
    emoji: '🌼',
    description: 'Une herbe grasse et fleurie, où paissent les troupeaux.',
    weight: 0,
    buildable: true,
    exploreSec: 120,
    exploreCosts: [energy(4)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 240, cooldownSec: 1800, costs: [energy(5)], actions: [xp(2)], loot: [loot('herbes', 60, 1, 3), loot('gerbe', 35, 1, 2), loot('baies', 25, 1, 2), loot('plume', 10, 1)] },
  },
  { id: 'mer', name: 'Mer', emoji: '🌊', description: 'L’horizon, à perte de vue. Il faudrait un bateau.', weight: 0, blocked: true },
  { id: 'fourres', name: 'Haies et fourrés', emoji: '🌿', description: 'Des haies épaisses et des ronces : on ne passe pas.', weight: 0, blocked: true },
  { id: 'gue', name: 'Gué', emoji: '🪨', description: 'Des pierres plates permettent de traverser la rivière à pied.', weight: 0, exploreSec: 150, exploreCosts: [energy(5)], exploreActions: [xp(5)] },
  { id: 'riviere', name: 'Rivière', emoji: '🌊', description: 'Un courant trop fort pour être traversé à la nage.', weight: 0, blocked: true },
  { id: 'montagne', name: 'Montagne', emoji: '🏔️', description: 'Des parois à pic. Impossible de passer… sauf peut-être par un col.', weight: 8, blocked: true },
  { id: 'lac', name: 'Lac', emoji: '🏞️', description: 'Un grand lac aux eaux sombres.', weight: 4, blocked: true },
];

// Régions (refonte du 6 décembre) : le village au centre (7×7), une région de chaque côté, chacune mêlant plusieurs
// terrains. On passe du village à une région par sa porte (salons vocaux) ; plus de passages secrets (Louis,
// 6 décembre au soir) : au-delà, ce sont les expéditions.
//        x 0 ────────────────────── 20
//   y 0  │        Région Nord         │   collines, chênes, gisements de fer ; montagnes au-delà
//   y 5  │__________ relais __________│
//   y 7  │ Ouest │  ┊ VILLAGE ┊ │ Est │   Ouest : chênes, bouleaux, lac, carrière ; Est : prairies, sapins, argile
//   y 13 │ (orée)│  ┊ (Place) ┊ │(halte)
//   y 15 │‾‾‾‾‾‾‾‾‾‾ ponton ‾‾‾‾‾‾‾‾‾‾│
//   y 20 │        Région Sud          │   plaine fertile, bouleaux, rivière, littoral ; la mer au-delà
const VILLAGE = { x: 7, y: 7, w: 7, h: 7 };
const zones = [
  { id: 'village', name: 'Le Village', emoji: '🏘️', description: 'La Place, ses maisons, et les terrains où bâtir le Royaume.', areas: [VILLAGE], terrains: { plaine: 1 }, home: ORIGIN, building: 'place', enterLabel: 'Rentrer au village' },
  { id: 'nord', name: 'La Région Nord', emoji: '⛰️', description: 'Plaines, forêts de chênes et collines rocheuses ; plus loin, les montagnes et leurs gisements.', areas: [{ x: 0, y: 0, w: 21, h: 6 }], terrains: { plaine: 25, foret: 30, colline: 35, montagne: 6, ruines: 2 }, home: { x: 10, y: 5 }, building: 'refuge', enterLabel: 'Monter vers le Nord', wild: { elevation: 0.35, moisture: 0 } },
  { id: 'sud', name: 'La Région Sud', emoji: '🌾', description: 'Une plaine fertile, des bouleaux, la rivière et le littoral ; plus loin, la mer.', areas: [{ x: 0, y: 15, w: 21, h: 6 }], terrains: { plaine: 40, foret: 20, berge: 25, marais: 6, ruines: 2 }, home: { x: 10, y: 15 }, building: 'ponton', enterLabel: 'Descendre vers le Sud', wild: { elevation: -0.4, moisture: 0.1 } },
  { id: 'est', name: 'La Région Est', emoji: '🌼', description: 'Des prairies, des collines et des forêts de sapins ; on y trouve de l’argile.', areas: [{ x: 15, y: 7, w: 6, h: 7 }], terrains: { prairie: 40, colline: 30, foret: 25, ruines: 2 }, home: { x: 15, y: 10 }, building: 'cabane', enterLabel: 'Partir vers l’Est', wild: { elevation: 0.1, moisture: -0.15 } },
  { id: 'ouest', name: 'La Région Ouest', emoji: '🌲', description: 'Forêts de chênes et de bouleaux, une plaine, un lac et une carrière de pierre.', areas: [{ x: 0, y: 7, w: 6, h: 7 }], terrains: { foret: 50, plaine: 25, colline: 10, ruines: 2 }, home: { x: 5, y: 10 }, building: 'camp-oree', enterLabel: 'Partir vers l’Ouest', wild: { elevation: 0, moisture: 0.3 } },
];

const tiles = [
  { ...ORIGIN, terrain: 'plaine', name: 'Place du village', description: 'Le cœur du Royaume : tout part d’ici.', building: 'place' },
  // Les sorties du village (bâtiments améliorables).
  { x: 10, y: 7, terrain: 'plaine', name: 'Sortie Nord', building: 'sortie-nord' },
  { x: 10, y: 13, terrain: 'plaine', name: 'Sortie Sud', building: 'sortie-sud' },
  { x: 13, y: 10, terrain: 'plaine', name: 'Sortie Est', building: 'sortie-est' },
  { x: 7, y: 10, terrain: 'plaine', name: 'Sortie Ouest', building: 'sortie-ouest' },
  // Les lots du village : chaque bâtiment a sa place prévue (organisation prédéfinie), à bâtir par les joueurs.
  { x: 9, y: 9, terrain: 'plaine', name: 'Le terrain de la taverne', description: 'Au coin de la Place, là où l’on se retrouvera le soir.' },
  { x: 11, y: 9, terrain: 'plaine', name: 'Le terrain de la forge', description: 'À l’écart des maisons, à cause des étincelles.' },
  { x: 9, y: 11, terrain: 'plaine', name: 'Le terrain de la scierie', description: 'Près de la sortie de l’Ouest, d’où vient le bois.' },
  { x: 11, y: 11, terrain: 'plaine', name: 'Le terrain du charpentier', description: 'À côté de la scierie, pour les planches.' },
  { x: 10, y: 8, terrain: 'plaine', name: 'Le terrain de l’église', description: 'Face à la Place : le grand œuvre du Royaume.' },
  { x: 8, y: 8, terrain: 'plaine', name: 'Le terrain du moulin', description: 'Sur la butte, là où le vent souffle.' },
  { x: 8, y: 12, terrain: 'plaine', name: 'Le terrain de la tannerie', description: 'Près de la Porte Sud et de l’eau, loin des maisons : à cause de l’odeur.' },
  { x: 12, y: 8, terrain: 'plaine', name: 'Le terrain du tailleur', description: 'Une maison claire, avec de grandes fenêtres pour coudre.' },
  // Les lieux d'arrivée des régions.
  { x: 10, y: 5, terrain: 'colline', name: 'Le relais du Nord', description: 'Un abri de pierre au pied des collines.', building: 'refuge' },
  { x: 10, y: 15, terrain: 'berge', name: 'Le ponton du Sud', description: 'Un ponton de bois sur la rivière.', building: 'ponton' },
  { x: 15, y: 10, terrain: 'prairie', name: 'La halte de l’Est', description: 'Une grange ouverte au milieu des prairies.', building: 'cabane' },
  { x: 5, y: 10, terrain: 'foret', name: 'Le camp de l’orée', description: 'Quelques tentes à l’orée des grandes forêts.', building: 'camp-oree' },
  // Le lot du pont (Région Sud), sur la rivière.
  { x: 8, y: 18, terrain: 'berge', name: 'Le vieux gué', description: 'La rivière y est large et peu profonde : on pourrait y jeter un pont.' },
  // Ruines à découvrir.
  { x: 1, y: 1, terrain: 'ruines', name: 'La tour de guet effondrée' },
  { x: 19, y: 19, terrain: 'ruines', name: 'Le temple englouti' },
  // La rivière du Sud.
  ...Array.from({ length: 21 }, (_, i) => i).filter((x) => ![3, 8, 10, 19].includes(x)).map((x) => ({ x, y: 17, terrain: 'riviere' })),
  { x: 3, y: 17, terrain: 'gue', name: 'Le gué des pêcheurs' },
  { x: 10, y: 17, terrain: 'gue', name: 'Les pierres du passeur' },
  { x: 19, y: 17, terrain: 'gue', name: 'Le gué du levant' },
  { x: 8, y: 17, terrain: 'berge', name: 'La berge du vieux gué' },
  // Le lac de l'Ouest.
  { x: 2, y: 10, terrain: 'lac', name: 'Le lac de l’Ouest' },
  { x: 2, y: 11, terrain: 'lac' },
  { x: 1, y: 10, terrain: 'lac' },
];

// Plus de passages secrets entre régions (Louis, 6 décembre au soir).
const passages = [];

// ---------------------------------------------------------------------------
// Repères des expéditions accomplies (pour les quêtes).
const EXPEDITION_DONE = ['nord-campement', 'nord-crocs', 'sud-epave', 'sud-marais', 'est-caravane', 'est-fort', 'ouest-chene', 'ouest-taniere'].map((id) => `expedition:done:${id}`);

// Points de collecte (refonte du 6 décembre)
// ---------------------------------------------------------------------------
// Chacun a sa récolte à la main, les bâtiments que l'on peut y bâtir, son rendement et ce qu'il donne : deux forêts
// de chênes n'ont pas le même rendement, une mine donne du fer ou du cuivre selon son gisement.
const GATHER = {
  foret: (extra = []) => ({ label: 'Ramasser du bois', emoji: '🪵', durationSec: 60, cooldownSec: 900, costs: [energy(4)], actions: [xp(1)], loot: [loot('buche', 100, 2, 3), loot('bois_noble', 40, 1), loot('champignon', 30, 1, 2), ...extra] }),
  colline: (extra = []) => ({ label: 'Ramasser des pierres', emoji: '🪨', durationSec: 60, cooldownSec: 900, costs: [energy(5)], actions: [xp(1)], loot: [loot('pierre', 100, 2, 3), loot('roche', 40, 1, 2), ...extra] }),
  plaine: (extra = []) => ({ label: 'Glaner', emoji: '🌾', durationSec: 60, cooldownSec: 900, costs: [energy(3)], actions: [xp(1)], loot: [loot('gerbe', 80, 1, 3), loot('herbes', 40, 1, 2), ...extra] }),
  eau: (extra = []) => ({ label: 'Pêcher à la ligne', emoji: '🎣', durationSec: 60, cooldownSec: 900, costs: [energy(4)], actions: [xp(1)], loot: [loot('poisson', 85, 1, 2), loot('herbes', 20, 1), ...extra] }),
};
const ESSENCE = { chene: { bois_noble: 'buche_chene' }, bouleau: { bois_noble: 'buche_bouleau' }, sapin: { bois_noble: 'buche_sapin' } };
const spots = [
  // Région Nord.
  { id: 'chenes-nord', name: 'Forêt de chênes du Nord', emoji: '🌳', x: 6, y: 3, kind: 'foret-chene', rarity: 'commun', description: 'De vieux chênes noueux, serrés comme une armée.', plans: ['camp', 'foret'], produce: ESSENCE.chene, gather: GATHER.foret() },
  { id: 'collines-nord', name: 'Collines rocheuses', emoji: '🪨', x: 14, y: 3, kind: 'carriere-pierre', rarity: 'commun', description: 'La roche affleure partout : de quoi tailler des pierres.', plans: ['carriere'], yield: 1.2, produce: { roche: 'pierre' }, gather: GATHER.colline() },
  {
    id: 'fer-nord',
    name: 'Gisement de fer',
    emoji: '⛏️',
    x: 17,
    y: 1,
    kind: 'gisement-fer',
    rarity: 'précieux',
    description: 'Des veines rouille courent dans la roche.',
    plans: ['mine'],
    produce: { minerai_cuivre: 'minerai', minerai_etain: 'minerai' },
    gather: GATHER.colline([loot('minerai', 35, 1)]),
    secrets: [
      {
        id: 'galerie-obscure',
        name: 'La galerie obscure',
        emoji: '🔦',
        description: 'Une vieille galerie s’enfonce dans le noir. Sans lumière, impossible d’avancer.',
        requires: { type: 'all', conditions: [{ type: 'item', item: 'torche', op: 'gte', value: 1 }, { type: 'tool', item: 'briquet' }] },
        requiresText: 'Il fait noir comme dans un four : il te faut une torche (charpentier) et un briquet pour l’allumer (colporteur).',
        durationSec: 120,
        costs: [take('torche'), { type: 'tool.wear', item: 'briquet', amount: 1 }, energy(8)],
        actions: [xp(10)],
        loot: [loot('minerai', 100, 2, 4), loot('minerai_argent', 40, 1, 2), loot(planItem('mine'), 25, 1)],
        text: 'Ta torche crépite. Au fond de la galerie, la roche scintille…',
        reveals: { spot: 'argent-nord' },
      },
    ],
  },
  { id: 'argent-nord', name: 'Filon d’argent profond', emoji: '🥈', x: 18, y: 1, kind: 'gisement-argent', rarity: 'rare', hidden: true, chance: 0, description: 'Tout au fond de la galerie obscure, un filon d’argent.', plans: ['mine'], produce: { minerai: 'minerai_argent', minerai_cuivre: 'minerai_argent', minerai_etain: 'minerai_argent' }, gather: { label: 'Détacher du minerai', emoji: '🥈', durationSec: 120, cooldownSec: 3600, costs: [energy(10)], loot: [loot('minerai_argent', 100, 1, 2)] } },
  { id: 'plaine-nord', name: 'Plaine du Nord', emoji: '🌾', x: 3, y: 4, kind: 'plaine', rarity: 'commun', description: 'Une terre caillouteuse : on y cultive, sans plus.', plans: ['ferme'], yield: 0.9, gather: GATHER.plaine() },
  // Région Sud.
  { id: 'plaine-sud', name: 'Plaine fertile du Sud', emoji: '🌾', x: 5, y: 19, kind: 'plaine-fertile', rarity: 'recherché', description: 'Une terre noire et grasse : le grenier du Royaume.', plans: ['ferme'], yield: 1.3, gather: GATHER.plaine([loot('gerbe', 40, 1, 2)]) },
  { id: 'bouleaux-sud', name: 'Forêt de bouleaux du Sud', emoji: '🌳', x: 14, y: 19, kind: 'foret-bouleau', rarity: 'commun', description: 'Des troncs blancs à perte de vue.', plans: ['camp', 'foret'], produce: ESSENCE.bouleau, gather: GATHER.foret() },
  { id: 'riviere-sud', name: 'Rivière poissonneuse', emoji: '🐟', x: 12, y: 18, kind: 'riviere', rarity: 'commun', description: 'Le courant ralentit ici : les poissons s’y attardent.', plans: ['port'], yield: 1.1, gather: GATHER.eau() },
  { id: 'littoral', name: 'Le littoral', emoji: '🏖️', x: 2, y: 20, kind: 'littoral', rarity: 'recherché', description: 'Le sable, les rochers et la mer au loin.', plans: ['port'], yield: 1.3, gather: GATHER.eau([loot('plume', 30, 1)]) },
  // Région Est.
  { id: 'prairie-est', name: 'Prairie de l’Est', emoji: '🌼', x: 17, y: 8, kind: 'prairie', rarity: 'commun', description: 'Une herbe grasse : orge et troupeaux.', plans: ['ferme'], produce: { gerbe: 'orge' }, gather: GATHER.plaine() },
  { id: 'sapins-est', name: 'Forêt de sapins', emoji: '🌲', x: 19, y: 11, kind: 'foret-sapin', rarity: 'commun', description: 'Des sapins droits comme des mâts.', plans: ['camp', 'foret'], produce: ESSENCE.sapin, gather: GATHER.foret() },
  { id: 'argile-est', name: 'Gisement d’argile', emoji: '🟤', x: 17, y: 12, kind: 'argiliere', rarity: 'commun', description: 'Une terre collante et rouge : de l’argile à foison.', plans: ['carriere'], produce: { roche: 'argile' }, gather: GATHER.colline([loot('argile', 70, 1, 2)]) },
  { id: 'cuivre-est', name: 'Collines de cuivre', emoji: '🟠', x: 20, y: 8, kind: 'gisement-cuivre', rarity: 'précieux', description: 'La roche verdit au soleil : du cuivre.', plans: ['mine'], produce: { minerai: 'minerai_cuivre' }, gather: GATHER.colline([loot('minerai_cuivre', 35, 1)]) },
  // Région Ouest.
  { id: 'chenes-ouest', name: 'Forêt de chênes de l’Ouest', emoji: '🌳', x: 1, y: 8, kind: 'foret-chene', rarity: 'recherché', description: 'Les plus beaux chênes du Royaume : un rendement remarquable.', plans: ['camp', 'foret'], yield: 1.25, produce: ESSENCE.chene, gather: GATHER.foret() },
  { id: 'bouleaux-ouest', name: 'Forêt de bouleaux de l’Ouest', emoji: '🌳', x: 1, y: 12, kind: 'foret-bouleau', rarity: 'commun', description: 'Un bois clair où chantent les oiseaux.', plans: ['camp', 'foret'], produce: ESSENCE.bouleau, gather: GATHER.foret([loot('plume', 20, 1)]) },
  { id: 'lac-ouest', name: 'Les rives du lac', emoji: '🏞️', x: 3, y: 10, kind: 'lac', rarity: 'commun', description: 'Un grand lac sombre et calme.', plans: ['port'], gather: GATHER.eau() },
  { id: 'carriere-ouest', name: 'Carrière de pierre', emoji: '🪨', x: 4, y: 12, kind: 'carriere-pierre', rarity: 'recherché', description: 'Une belle pierre grise, facile à tailler.', plans: ['carriere'], yield: 1.3, produce: { roche: 'pierre' }, gather: GATHER.colline() },
  { id: 'plaine-ouest', name: 'Plaine de l’Ouest', emoji: '🌾', x: 4, y: 8, kind: 'plaine', rarity: 'commun', description: 'Des champs coincés entre deux forêts.', plans: ['ferme'], gather: GATHER.plaine() },
];

// Terres sauvages (refonte du 6 décembre) : au-delà du bord, le monde se génère au fil des expéditions. Plus de
// montagnes au nord, la mer au sud, des forêts humides à l'ouest, des collines sèches à l'est.
const wild = {
  radius: 150,
  scale: 7,
  seaLevel: 0.25,
  sea: 'mer',
  coast: 'berge',
  river: 'riviere',
  riverWidth: 0.025,
  // Des gués par endroits (7 décembre) : sinon la rivière fermait les terres de l'Ouest à 9 cases de la porte.
  ford: 'gue',
  fordChance: 45,
  biomes: [
    { terrain: 'montagne', elevation: [0.8, 1] },
    { terrain: 'colline', elevation: [0.62, 0.8] },
    { terrain: 'marais', elevation: [0, 0.42], moisture: [0.72, 1] },
    { terrain: 'foret', moisture: [0.52, 1] },
    { terrain: 'prairie', moisture: [0.4, 0.52] },
    { terrain: 'plaine' },
  ],
  spotChance: 8,
  spots: [
    { id: 'chenaie', name: 'Chênaie sauvage', emoji: '🌳', kind: 'foret-chene', rarity: 'sauvage', terrains: ['foret'], weight: 3, plans: ['camp', 'foret'], produce: ESSENCE.chene, yieldRange: [0.8, 1.8], gather: GATHER.foret() },
    { id: 'boulaie', name: 'Boulaie sauvage', emoji: '🌳', kind: 'foret-bouleau', rarity: 'sauvage', terrains: ['foret'], weight: 3, plans: ['camp', 'foret'], produce: ESSENCE.bouleau, yieldRange: [0.8, 1.6], gather: GATHER.foret() },
    { id: 'sapiniere', name: 'Sapinière sauvage', emoji: '🌲', kind: 'foret-sapin', rarity: 'sauvage', terrains: ['foret', 'colline'], weight: 2, plans: ['camp', 'foret'], produce: ESSENCE.sapin, yieldRange: [0.8, 1.6], gather: GATHER.foret() },
    { id: 'filon-fer', name: 'Filon de fer', emoji: '⛏️', kind: 'gisement-fer', rarity: 'précieux', terrains: ['colline'], weight: 3, plans: ['mine'], produce: { minerai_cuivre: 'minerai', minerai_etain: 'minerai' }, yieldRange: [1, 2], gather: GATHER.colline([loot('minerai', 40, 1)]) },
    { id: 'filon-etain', name: 'Filon d’étain', emoji: '⚪', kind: 'gisement-etain', rarity: 'précieux', terrains: ['colline'], weight: 1.5, plans: ['mine'], produce: { minerai: 'minerai_etain', minerai_cuivre: 'minerai_etain' }, yieldRange: [0.9, 1.6], gather: GATHER.colline([loot('minerai_etain', 40, 1)]) },
    { id: 'filon-argent', name: 'Filon d’argent', emoji: '🥈', kind: 'gisement-argent', rarity: 'rare', terrains: ['colline'], weight: 0.5, plans: ['mine'], produce: { minerai: 'minerai_argent', minerai_cuivre: 'minerai_argent', minerai_etain: 'minerai_argent' }, yieldRange: [0.8, 1.4], gather: GATHER.colline([loot('minerai_argent', 30, 1)]) },
    { id: 'filon-or', name: 'Filon d’or', emoji: '🥇', kind: 'gisement-or', rarity: 'légendaire', terrains: ['colline'], weight: 0.15, plans: ['mine'], produce: { minerai: 'minerai_or', minerai_cuivre: 'minerai_or', minerai_etain: 'minerai_or' }, yieldRange: [0.7, 1.2], gather: GATHER.colline([loot('minerai_or', 20, 1)]) },
    { id: 'terres-fertiles', name: 'Terres très fertiles', emoji: '🌾', kind: 'plaine-fertile', rarity: 'recherché', terrains: ['plaine'], weight: 3, plans: ['ferme'], yieldRange: [1.2, 2], gather: GATHER.plaine() },
    { id: 'prairie-grasse', name: 'Prairie grasse', emoji: '🌼', kind: 'prairie', rarity: 'commun', terrains: ['prairie'], weight: 3, plans: ['ferme'], produce: { gerbe: 'orge' }, yieldRange: [1, 1.6], gather: GATHER.plaine() },
    { id: 'eaux-poissonneuses', name: 'Eaux poissonneuses', emoji: '🐟', kind: 'peche', rarity: 'recherché', terrains: ['berge'], weight: 3, plans: ['port'], yieldRange: [1, 1.8], gather: GATHER.eau() },
    { id: 'calcaire', name: 'Carrière de calcaire', emoji: '🧱', kind: 'carriere-calcaire', rarity: 'recherché', terrains: ['colline', 'plaine'], weight: 1.5, plans: ['carriere'], produce: { roche: 'calcaire' }, yieldRange: [1, 1.6], gather: GATHER.colline([loot('calcaire', 50, 1)]) },
    { id: 'argiliere', name: 'Argilière', emoji: '🟤', kind: 'argiliere', rarity: 'commun', terrains: ['marais', 'berge'], weight: 2, plans: ['carriere'], produce: { roche: 'argile' }, yieldRange: [1, 1.5], gather: GATHER.colline([loot('argile', 70, 1, 2)]) },
    {
      id: 'ruines-oubliees',
      name: 'Ruines oubliées',
      emoji: '🏚️',
      kind: 'ruines',
      rarity: 'mystérieux',
      terrains: ['plaine', 'foret', 'colline', 'prairie'],
      weight: 0.6,
      description: 'Des pierres taillées sous la mousse : quelqu’un vivait ici, bien avant le Royaume.',
      gather: { label: 'Fouiller les décombres', emoji: '🏚️', durationSec: 120, cooldownSec: 7200, costs: [energy(8)], actions: [xp(5)], loot: [loot('piece', 60, 1, 3), loot('parchemin-plan-moulin', 12, 1), loot('parchemin-plan-taverne', 10, 1), loot('parchemin-plan-forge', 10, 1), loot('parchemin-plan-port', 10, 1), loot('parchemin-plan-pont', 8, 1), loot('parchemin-plan-eglise', 6, 1), loot('carte_tresor', 8, 1)] },
      secrets: [
        {
          id: 'crypte',
          name: 'La crypte',
          emoji: '🕯️',
          description: 'Un escalier descend sous les dalles, dans le noir complet.',
          requires: { type: 'all', conditions: [{ type: 'item', item: 'torche', op: 'gte', value: 1 }, { type: 'tool', item: 'briquet' }] },
          requiresText: 'Il fait noir : il te faut une torche et un briquet.',
          durationSec: 180,
          costs: [take('torche'), { type: 'tool.wear', item: 'briquet', amount: 1 }, energy(10)],
          actions: [xp(20)],
          loot: [loot('gemme', 60, 1), loot('piece', 100, 3, 6), loot('parchemin-plan-eglise', 25, 1)],
          text: 'Des tombeaux de pierre, et dans une niche, un coffret oublié.',
          once: true,
        },
      ],
    },
  ],
};

// Lieux lointains (Louis, 6 décembre au soir) : on n'y bâtit pas. Chacun a une réserve commune et limitée, tirée à
// sa découverte : ce que les joueurs emportent n'y est plus, et des pillards qui rôdent en prennent une partie avec
// le temps. On peut les recroiser dans d'autres expéditions : il reste ce que personne n'a pris.
const WILD_STOCK = {
  chenaie: [loot('bois_noble', 100, 3, 6), loot('champignon', 100, 2, 5)],
  boulaie: [loot('bois_noble', 100, 3, 6), loot('champignon', 100, 2, 5)],
  sapiniere: [loot('bois_noble', 100, 3, 6), loot('champignon', 100, 2, 5)],
  'filon-fer': [loot('minerai', 100, 6, 12)],
  'filon-etain': [loot('minerai_etain', 100, 5, 10)],
  'filon-argent': [loot('minerai_argent', 100, 3, 6)],
  'filon-or': [loot('minerai_or', 100, 2, 4)],
  'terres-fertiles': [loot('gerbe', 100, 8, 16), loot('herbes', 100, 4, 8)],
  'prairie-grasse': [loot('gerbe', 100, 8, 16), loot('herbes', 100, 4, 8)],
  'eaux-poissonneuses': [loot('poisson', 100, 8, 15)],
  calcaire: [loot('calcaire', 100, 5, 10)],
  argiliere: [loot('argile', 100, 6, 12)],
  'ruines-oubliees': [loot('piece', 100, 6, 14), loot('parchemin-plan-moulin', 40, 1), loot('parchemin-plan-taverne', 30, 1), loot('parchemin-plan-forge', 30, 1), loot('parchemin-plan-port', 30, 1), loot('parchemin-plan-pont', 25, 1), loot('parchemin-plan-eglise', 15, 1), loot('carte_tresor', 30, 1)],
};
for (const s of wild.spots) {
  delete s.plans;
  if (WILD_STOCK[s.id]) s.stock = WILD_STOCK[s.id];
}
wild.pillage = { everyHours: 12, percent: 20 };

// ---------------------------------------------------------------------------
// Bâtiments
// ---------------------------------------------------------------------------
const ACCENT = 0x0a6b45;

/** Écrans communs : inventaire et échange. */
// Mes bâtiments (Louis, 4 décembre) : depuis l'inventaire, l'état des bâtiments que le joueur possède.
const ownedButton = { ...go('🏠 Mes bâtiments', 'proprietes'), visibleIf: { type: 'lord' } };
const propertiesScreen = (accent, back) => ({ id: 'proprietes', name: 'Mes bâtiments', blocks: [notice(), widget({ kind: 'player.properties', accent }), buttons([go('↩️ Mon inventaire', back), go('🔄 Actualiser', 'proprietes')])] });
function commonScreens(accent) {
  return [
    {
      id: 'inventaire',
      name: 'Mon inventaire',
      blocks: [
        widget({ kind: 'player.sheet', stats: ['ecus', 'energie', 'xp'], jobs: true, accent }),
        notice(),
        widget({ kind: 'player.consumables', title: '🎒 Mon inventaire', all: true, accent }),
        buttons([go('↩️ Retour', 'accueil'), go('🤝 Échanger', 'echange', { style: 'success' }), go('📚 Carnet de recettes', 'carnet'), ownedButton, go('🔄 Actualiser', 'inventaire')]),
      ],
    },
    propertiesScreen(accent, 'inventaire'),
    { id: 'carnet', name: 'Carnet de recettes', blocks: [notice(), widget({ kind: 'recipes.book', accent }), buttons([go('↩️ Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'carnet')])] },
    { id: 'echange', name: 'Échange', blocks: [notice(), widget({ kind: 'trade', trade: 'echange' }), buttons([go('↩️ Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'echange')])] },
  ];
}
const tradeModule = () => ({ type: 'trade', id: 'echange', name: 'Échange', emoji: '🤝', currency: 'ecus', expireSec: 60, screen: 'echange' });

/** Bâtiment à construire : un accueil, ses travaux, l'inventaire. */
function workshop(id, name, emoji, intro, acts, extra = {}) {
  const ACCENT = COLORS[id] ?? 0x0a6b45;
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    entrance: { text: intro, button: `Entrer : ${name}`, buttonEmoji: emoji },
    modules: [{ type: 'activity', id: 'travaux', name: `${emoji} Travaux`, activities: acts }, tradeModule(), ...(extra.modules ?? [])],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          header(`${emoji} ${name.toUpperCase()}`, intro, [INFO.niveau, `${INFO.bourse} · ${INFO.endurance}`, `${INFO.sac} · ${INFO.metier}`], ACCENT),
          notice(),
          widget({ kind: 'activity.board', activity: 'travaux', accent: ACCENT }),
          ...(extra.blocks ?? []),
          buttons([...(VILLAGE_BUILDINGS.includes(id) ? [] : [moveButton]), go('🎒 Mon inventaire', 'inventaire'), go('📚 Carnet de recettes', 'carnet'), go('🔨 Améliorer', 'ameliorer'), go('🔄 Actualiser', 'accueil')]),
          ...(extra.lifeButtons ? [buttons(extra.lifeButtons)] : []),
        ],
      },
      upgradeScreen(ACCENT),
      navScreen(ACCENT),
      ...commonScreens(ACCENT),
      ...(extra.screens ?? []),
    ],
    homeScreen: 'accueil',
    ...(extra.levels ? { levels: extra.levels } : {}),
    ...(extra.repeatable ? { repeatable: true } : {}),
  };
}
/** Écran « Se déplacer » (vie quotidienne) : où l'on est, et où aller d'ici, par menus. */
const navScreen = (accent, back = 'accueil') => ({ id: 'deplacer', name: 'Se déplacer', blocks: [notice(), widget({ kind: 'nav', accent }), buttons([go('↩️ Retour', back), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'deplacer')])] });
const moveButton = go('🧭 Se déplacer', 'deplacer', { style: 'primary' });
// Au village, pas de bouton « Se déplacer » (Louis, 6 décembre) : on change de salon vocal.
const VILLAGE_BUILDINGS = ['taverne', 'forge', 'scierie', 'charpentier', 'tannerie', 'tailleur', 'eglise', 'moulin'];
/** Écran « Améliorer » : chantier collectif vers le niveau suivant. */
const upgradeScreen = (accent) => ({ id: 'ameliorer', name: 'Améliorer', blocks: [notice(), widget({ kind: 'building.upgrade', accent }), buttons([go('↩️ Retour', 'accueil'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'ameliorer')])] });
/**
 * Vie du Royaume (Louis, 4 décembre) : seigneurie (titre acheté au Roi, part des ventes, impôt chaque jour),
 * commandes du lieu (réserve sous sa cible) et petites annonces.
 */
const lordship = (title, price, tax, inventory, supplier) => ({
  type: 'lordship', id: 'seigneurie', name: 'Titre de propriété', emoji: '👑', title, currency: 'ecus', price, tax, periodHours: 24, graceMissed: 1, maxPerPlayer: 1, forSaleDays: 7, crownDays: 14,
  ...(inventory ? { supplier: { name: supplier?.[0] ?? 'Le charretier', emoji: supplier?.[1] ?? '🐴', inventory, priceFactor: 2, maxPerDay: 50 } } : {}),
});
const contracts = (inventory) => ({ type: 'contracts', id: 'commandes', name: 'Commandes', emoji: '📜', inventory, currency: 'ecus', batch: 15, maxOpen: 3, bonusPercent: 25, holdMinutes: 120, expireHours: 48 });
function lifeScreens(accent, back, backLabel, o = {}) {
  const nav = (id) => buttons([go(backLabel, back), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', id)]);
  return [
    ...(o.lord === false ? [] : [{ id: 'seigneurie', name: 'Propriété', blocks: [notice(), widget({ kind: 'lordship.manor', lordship: 'seigneurie', accent }), nav('seigneurie')] }]),
    ...(o.contracts === false ? [] : [{ id: 'commandes', name: 'Commandes', blocks: [notice(), widget({ kind: 'contracts.board', contracts: 'commandes', accent }), nav('commandes')] }]),
    ...(o.ads ? [{ id: 'annonces', name: 'Petites annonces', blocks: [notice(), widget({ kind: 'ads.board', ads: 'annonces', accent }), nav('annonces')] }] : []),
  ];
}
/** Deux niveaux d'amélioration : travaux plus rapides et plus rentables. */
const workshopLevels = (l2, l3, max) => [
  { name: 'Agrandi', description: 'Plus d’outils, plus de bras : les travaux vont plus vite et rapportent plus.', costs: l2, speed: 0.75, yield: 1.25, ...(max ? { max: max(2) } : {}) },
  { name: 'Renommé', description: 'Le meilleur de la région : encore plus vite, encore plus.', costs: l3, speed: 0.6, yield: 1.5, ...(max ? { max: max(3) } : {}) },
];

// Bâtiments de collecte reproductibles (refonte du 6 décembre) : autant d'instances que de points de collecte
// où on les bâtit, chacune son stock, son propriétaire, son niveau. Leur titre de propriété porte le nom de
// l'instance (« Propriétaire de Camp de bûcherons — Forêt de chênes du Nord »).
const collectLife = (accent) => ({
  modules: [lordship(undefined, 8000, 80)],
  lifeButtons: [go('👑 Propriété', 'seigneurie')],
  screens: lifeScreens(accent, 'accueil', '↩️ Retour', { contracts: false }),
});
// Camp de bûcherons : couper du bois ; le bois de belle essence dépend de la forêt où il s'élève.
const camp = workshop('camp', 'Camp de bûcherons', '🪓', 'Quelques tentes, un billot et des haches plantées dans les souches : ici, on coupe du bois.', [
  activity('couper', 'Couper du bois', '🪓', {
    duration: 120,
    costs: [energy(5)],
    job: 'bucheron',
    results: [
      { weight: 70, label: '3 bûches', actions: [give('buche', 3)] },
      { weight: 30, label: '5 bûches', actions: [give('buche', 5)] },
    ],
  }),
  activity('essence', 'Abattre un bel arbre', '🌳', {
    duration: 180,
    costs: [energy(7)],
    job: 'bucheron',
    description: 'Le bois de la forêt où s’élève le camp (chêne, bouleau, sapin…)',
    results: [
      { weight: 70, label: '2 bûches de la forêt', actions: [give('bois_noble', 2)] },
      { weight: 30, label: '3 bûches de la forêt', actions: [give('bois_noble', 3)] },
    ],
  }),
  activity('grand-chene', 'Abattre un grand arbre', '🌲', {
    duration: 240,
    costs: [energy(10)],
    job: 'bucheron',
    when: atLevel('camp', 2),
    results: [
      { weight: 80, label: '8 bûches et 2 de la forêt', actions: [give('buche', 8), give('bois_noble', 2)] },
      { weight: 20, label: '8 bûches, 2 de la forêt et un nid de plumes', actions: [give('buche', 8), give('bois_noble', 2), give('plume', 2)] },
    ],
  }),
], { levels: workshopLevels({ buche: 40, pierre: 20 }, { planche: 100, pierre: 100 }), repeatable: true, ...collectLife(COLORS.camp) });
// Carrière : tailler la pierre ; ce qu'on en extrait dépend du gisement (pierre, argile, calcaire).
const carriere = workshop('carriere', 'Carrière', '⛏️', 'Des blocs taillés, de la poussière et le chant des burins.', [
  activity('tailler', 'Tailler la pierre', '🪨', {
    duration: 120,
    costs: [energy(6)],
    job: 'mineur',
    results: [
      { weight: 70, label: '3 pierres', actions: [give('pierre', 3)] },
      { weight: 30, label: '5 pierres', actions: [give('pierre', 5)] },
    ],
  }),
  activity('extraire', 'Extraire le gisement', '⛏️', { duration: 180, costs: [energy(8)], job: 'mineur', description: 'Ce que donne le gisement (pierre, argile, calcaire…)', results: [{ weight: 1, label: '3 blocs du gisement', actions: [give('roche', 3)] }] }),
  activity('front', 'Ouvrir un nouveau front', '💥', { duration: 300, costs: [energy(12)], job: 'mineur', when: atLevel('carriere', 2), results: [{ weight: 1, label: '8 blocs du gisement et des pierres', actions: [give('roche', 8), give('pierre', 4)] }] }),
], { levels: workshopLevels({ buche: 40, pierre: 40 }, { planche: 100, pierre: 150, lingot: 5 }), repeatable: true, ...collectLife(0x8a7f6a) });
const scierie = workshop('scierie', 'Scierie', '🪚', 'Le ronflement de la scie : ici, les bûches deviennent des planches.', [
  activity('scier', 'Scier des planches', '🪚', { duration: 120, costs: [energy(6), take('buche', 2)], job: 'artisan', actions: [give('planche', 2)], label: '2 planches', description: '2 bûches → 2 planches' }),
  activity('serie', 'Scier en série', '🪚', { duration: 240, costs: [energy(8), take('buche', 6)], job: 'artisan', actions: [give('planche', 8)], label: '8 planches', description: '6 bûches → 8 planches', when: atLevel('scierie', 2) }),
  activity('chene', 'Scier du chêne', '🌳', { duration: 150, costs: [energy(6), take('buche_chene', 2)], job: 'artisan', actions: [give('planche_chene', 2)], label: '2 planches de chêne', description: '2 bûches de chêne → 2 planches de chêne' }),
  activity('bouleau', 'Scier du bouleau', '🌳', { duration: 150, costs: [energy(6), take('buche_bouleau', 2)], job: 'artisan', actions: [give('planche_bouleau', 2)], label: '2 planches de bouleau', description: '2 bûches de bouleau → 2 planches de bouleau' }),
  activity('sapin', 'Scier du sapin', '🌲', { duration: 150, costs: [energy(6), take('buche_sapin', 2)], job: 'artisan', actions: [give('planche_sapin', 2)], label: '2 planches de sapin', description: '2 bûches de sapin → 2 planches de sapin' }),
], { levels: workshopLevels({ buche: 100, pierre: 50 }, { planche: 250, pierre: 200, lingot: 10 }) });
const moulin = workshop('moulin', 'Moulin', '🌀', 'Les ailes tournent au vent : farine et pain chaud.', [
  activity('moudre', 'Moudre le blé', '🌀', { duration: 90, costs: [energy(3), take('gerbe', 2)], job: 'fermier', actions: [give('farine', 1)], label: '1 sac de farine', description: '2 gerbes → 1 sac de farine' }),
  activity('cuire', 'Cuire du pain', '🍞', { duration: 150, costs: [energy(3), take('farine', 1), take('buche', 1)], job: 'cuisinier', actions: [give('pain', 3)], label: '3 pains', description: '1 farine + 1 bûche → 3 pains' }),
  activity('soupe', 'Cuire une soupe du marais', '🥣', { duration: 120, costs: [energy(3), take('herbes', 2), take('champignon', 2), take('poisson', 1)], job: 'cuisinier', actions: [give('soupe', 2)], label: '2 soupes', description: '2 herbes + 2 champignons + 1 poisson → 2 soupes', when: knows('rec-soupe') }),
  activity('fournee', 'Grande fournée', '🥖', { duration: 300, costs: [energy(6), take('farine', 3), take('buche', 2)], job: 'cuisinier', actions: [give('pain', 12)], label: '12 pains', description: '3 farines + 2 bûches → 12 pains', when: atLevel('moulin', 2) }),
], { levels: workshopLevels({ planche: 150, pierre: 150 }, { planche: 400, pierre: 400, lingot: 20 }) });
// Le charpentier (refonte du 6 décembre) : charrettes de plus en plus grandes, torches, charbon de bois. Les
// meilleures demandent de l'expérience (métier de charpentier), un atelier amélioré et des bois précis.
const lvlJob = (job, level) => ({ type: 'jobLevel', job, op: 'gte', value: level });
const both = (...conditions) => ({ type: 'all', conditions });
const charpentier = workshop('charpentier', 'Charpentier', '🪚', 'Des copeaux plein le sol et l’odeur du bois frais : ici naissent les charrettes du Royaume.', [
  activity('charbon', 'Faire du charbon de bois', '⚫', { duration: 120, costs: [energy(4), take('buche', 3)], job: 'charpentier', jobXp: 4, actions: [give('charbon', 2)], label: '2 charbons de bois', description: '3 bûches → 2 charbons' }),
  activity('torche', 'Fabriquer des torches', '🔥', { duration: 90, costs: [energy(3), take('buche', 1), take('charbon', 1)], job: 'charpentier', jobXp: 4, actions: [give('torche', 3)], label: '3 torches', description: '1 bûche + 1 charbon → 3 torches' }),
  activity('rudimentaire', 'Charrette rudimentaire', '🛒', { duration: 300, costs: [energy(10), take('buche', 20), take('planche', 10)], job: 'charpentier', jobXp: 15, actions: [give('charrette_rudimentaire')], label: 'une charrette rudimentaire (+50)', description: '20 bûches + 10 planches → +50 places' }),
  activity('simple', 'Charrette simple', '🛒', { duration: 450, costs: [energy(12), take('planche', 30), take('lingot', 2)], job: 'charpentier', jobXp: 25, actions: [give('charrette')], label: 'une charrette simple (+100)', description: '30 planches + 2 lingots → +100 places · charpentier niv. 2', when: lvlJob('charpentier', 2) }),
  activity('renforcee', 'Charrette renforcée', '🛒', { duration: 600, costs: [energy(15), take('planche_chene', 40), take('lingot', 6)], job: 'charpentier', jobXp: 40, actions: [give('charrette_renforcee')], label: 'une charrette renforcée (+250)', description: '40 planches de chêne + 6 lingots → +250 places · charpentier niv. 3, atelier agrandi', when: both(lvlJob('charpentier', 3), atLevel('charpentier', 2)) }),
  activity('grande', 'Grande charrette', '🛻', { duration: 900, costs: [energy(20), take('planche_chene', 60), take('planche_bouleau', 40), take('lingot', 12)], job: 'charpentier', jobXp: 60, actions: [give('grande_charrette')], label: 'une grande charrette (+500)', description: '60 planches de chêne + 40 de bouleau + 12 lingots → +500 places · charpentier niv. 4, atelier renommé', when: both(lvlJob('charpentier', 4), atLevel('charpentier', 3)) }),
  activity('transport', 'Charrette de transport', '🚚', { duration: 1200, costs: [energy(25), take('planche_sapin', 80), take('planche_chene', 60), take('lingot', 20), take('corde', 4)], job: 'charpentier', jobXp: 80, actions: [give('charrette_transport')], label: 'une charrette de transport (+700)', description: '80 planches de sapin + 60 de chêne + 20 lingots + 4 cordes → +700 places · charpentier niv. 5', when: both(lvlJob('charpentier', 5), atLevel('charpentier', 3)) }),
  activity('prestige', 'Charrette de prestige', '👑', { duration: 1200, costs: [energy(25), take('planche_chene', 50), take('lingot_or', 3), take('banniere', 1)], job: 'charpentier', jobXp: 80, actions: [give('charrette_prestige')], label: 'une charrette de prestige (+500)', description: '50 planches de chêne + 3 lingots d’or + 1 bannière → +500 places, et du panache · charpentier niv. 5', when: both(lvlJob('charpentier', 5), atLevel('charpentier', 3)) }),
], { levels: workshopLevels({ planche: 80, pierre: 40 }, { planche_chene: 120, pierre: 150, lingot: 15 }) });
// La tannerie et l'atelier du tailleur (Louis, 6 décembre au soir) : l'arbre des sacs et des vêtements.
const tannerie = workshop('tannerie', 'Tannerie', '🟤', 'Des peaux tendues sur des cadres, des cuves qui fument : ici, on fait le cuir.', [
  activity('tanner', 'Tanner des peaux', '🟤', { duration: 150, costs: [energy(5), take('peau', 2), take('herbes', 2)], job: 'tanneur', jobXp: 6, actions: [give('cuir', 2)], label: '2 cuirs', description: '2 peaux + 2 herbes → 2 cuirs' }),
  activity('lanieres', 'Découper des lanières', '➰', { duration: 60, costs: [energy(2), take('cuir', 1)], job: 'tanneur', jobXp: 3, actions: [give('laniere', 4)], label: '4 lanières', description: '1 cuir → 4 lanières' }),
  activity('gants', 'Coudre des gants', '🧤', { duration: 150, costs: [energy(4), take('cuir', 2), take('laniere', 1)], job: 'tanneur', jobXp: 8, actions: [give('gants')], label: 'des gants de cuir', description: '2 cuirs + 1 lanière' }),
  activity('bottes', 'Coudre des bottes', '🥾', { duration: 200, costs: [energy(5), take('cuir', 3), take('laniere', 2)], job: 'tanneur', jobXp: 10, actions: [give('bottes')], label: 'des bottes de cuir', description: '3 cuirs + 2 lanières' }),
  activity('sac', 'Coudre un sac de cuir', '🎒', { duration: 300, costs: [energy(6), take('cuir', 4), take('laniere', 4)], job: 'tanneur', jobXp: 15, actions: [give('sac')], label: 'un sac de cuir (+30)', description: '4 cuirs + 4 lanières (tanneur niveau 2)', when: lvlJob('tanneur', 2) }),
  activity('epais', 'Faire du cuir épais', '🟫', { duration: 300, costs: [energy(8), take('cuir', 3), take('charbon', 1)], job: 'tanneur', jobXp: 15, actions: [give('cuir_epais')], label: '1 cuir épais', description: '3 cuirs + 1 charbon de bois (tannerie niveau 2, tanneur niveau 3)', when: both(atLevel('tannerie', 2), lvlJob('tanneur', 3)) }),
], { levels: workshopLevels({ planche: 60, pierre: 40 }, { planche: 150, pierre: 150, lingot: 5 }) });
const tailleur = workshop('tailleur', 'Atelier du tailleur', '🧵', 'Le rouet ronronne, le métier à tisser claque : sacs et vêtements prennent forme.', [
  activity('filer', 'Filer le lin', '🧵', { duration: 90, costs: [energy(3), take('lin', 4)], job: 'tailleur', jobXp: 3, actions: [give('fil', 2)], label: '2 fils', description: '4 lins → 2 fils' }),
  activity('tisser', 'Tisser de la toile', '🏳️', { duration: 150, costs: [energy(4), take('fil', 4)], job: 'tailleur', jobXp: 6, actions: [give('toile')], label: '1 toile', description: '4 fils → 1 toile de lin' }),
  activity('drap', 'Fouler du drap de laine', '🧶', { duration: 150, costs: [energy(4), take('laine', 4)], job: 'tailleur', jobXp: 6, actions: [give('drap')], label: '1 drap', description: '4 laines → 1 drap de laine' }),
  activity('besace', 'Coudre une besace', '👝', { duration: 200, costs: [energy(5), take('toile', 2), take('laniere', 2)], job: 'tailleur', jobXp: 10, actions: [give('sac_toile')], label: 'une besace de toile (+15)', description: '2 toiles + 2 lanières' }),
  activity('voyage', 'Sac à dos du voyageur', '🎒', { duration: 600, costs: [energy(10), take('cuir', 6), take('toile', 3), take('laniere', 6)], job: 'tailleur', jobXp: 30, actions: [give('sac_voyage')], label: 'un sac à dos du voyageur (+50)', description: '6 cuirs + 3 toiles + 6 lanières (atelier niveau 2, tailleur niveau 4)', when: both(atLevel('tailleur', 2), lvlJob('tailleur', 4)) }),
  activity('expedition', 'Grand sac à dos d’expédition', '🎒', { duration: 900, costs: [energy(15), take('cuir_epais', 4), take('drap', 4), take('laniere', 8), take('lingot', 1)], job: 'tailleur', jobXp: 50, actions: [give('grand_sac')], label: 'un grand sac à dos d’expédition (+80)', description: '4 cuirs épais + 4 draps + 8 lanières + 1 lingot (atelier niveau 3, tailleur niveau 8)', when: both(atLevel('tailleur', 3), lvlJob('tailleur', 8)) }),
  activity('cape', 'Coudre une cape de voyage', '🧥', { duration: 240, costs: [energy(5), take('drap', 3), take('laniere', 1)], job: 'tailleur', jobXp: 12, actions: [give('cape')], label: 'une cape de voyage', description: '3 draps + 1 lanière' }),
  activity('tunique', 'Coudre une tunique matelassée', '👕', { duration: 300, costs: [energy(6), take('toile', 3), take('drap', 2)], job: 'tailleur', jobXp: 15, actions: [give('tunique')], label: 'une tunique matelassée', description: '3 toiles + 2 draps' }),
], { levels: workshopLevels({ planche: 80, pierre: 40 }, { planche: 200, pierre: 150, lingot: 10 }) });
const port = workshop('port', 'Port de pêche', '⚓', 'Un ponton de planches et des filets qui sèchent au soleil.', [
  activity('pecher', 'Pêcher depuis le ponton', '🎣', {
    duration: 150,
    costs: [energy(5)],
    job: 'pecheur',
    results: [
      { weight: 60, label: '2 poissons', actions: [give('poisson', 2)] },
      { weight: 35, label: '4 poissons', actions: [give('poisson', 4)] },
      { weight: 5, label: 'Une pièce ancienne au bout de l’hameçon !', actions: [give('piece', 1)] },
    ],
  }),
  activity('corde', 'Tresser une corde', '🪢', { duration: 90, costs: [energy(3), take('herbes', 3), take('plume', 1)], job: 'pecheur', actions: [give('corde', 1)], label: '1 corde', description: '3 herbes + 1 plume → 1 corde', when: knows('rec-corde') }),
  activity('large', 'Pêcher au large', '⛵', {
    duration: 300,
    costs: [energy(10)],
    job: 'pecheur',
    when: atLevel('port', 2),
    results: [
      { weight: 70, label: '8 poissons', actions: [give('poisson', 8)] },
      { weight: 25, label: '8 poissons et une plume de goéland', actions: [give('poisson', 8), give('plume', 1)] },
      { weight: 5, label: 'Un coffret remonté dans le filet !', actions: [give('piece', 2), give('gemme', 1)] },
    ],
  }),
], { levels: workshopLevels({ planche: 150, buche: 100 }, { planche: 400, pierre: 250, corde: 10 }), repeatable: true, ...collectLife(COLORS.port) });
/**
 * Salon d'expédition (Louis, 6 décembre, après-midi) : caché, on n'y arrive qu'en voyageant depuis une porte du
 * village (« Voyager vers les montagnes »). On y voit les explorations à faire dans cette direction et leurs
 * conditions (niveau, arme, vivres) ; partir lance la marche à la première personne, au-delà de la carte.
 */
function hub(id, name, emoji, intro) {
  const ACCENT = COLORS[id] ?? 0x0a6b45;
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    hidden: true,
    entrance: { text: intro, button: `Entrer : ${name}`, buttonEmoji: emoji },
    modules: [tradeModule()],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          text(`## ${emoji} ${name.toUpperCase()}\n*${intro}*\n-# ${INFO.endurance} · ${INFO.sac}`),
          notice(),
          widget({ kind: 'expedition', accent: ACCENT }),
          widget({ kind: 'nav', accent: ACCENT }),
          buttons([go('📜 Mes quêtes', 'quetes'), go('📖 Livre du village', 'livre'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
      { id: 'livre', name: 'Livre du village', blocks: [notice(), widget({ kind: 'map.book', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil')])] },
      ...commonScreens(ACCENT),
    ],
    homeScreen: 'accueil',
  };
}
const hubs = [
  hub('refuge', 'Expédition Nord', '🏔️', 'Le dernier abri avant les montagnes. Au-delà, des pentes que personne n’a cartographiées.'),
  hub('ponton', 'Expédition Sud', '⛵', 'Le dernier ponton avant la mer. Au-delà, des côtes inconnues.'),
  hub('cabane', 'Expédition Est', '🏜️', 'La dernière grange avant les collines lointaines. Au-delà, des plateaux sans fin.'),
  hub('camp-oree', 'Expédition Ouest', '🌲', 'Le dernier camp avant les grandes forêts. Au-delà, des bois que nul n’a traversés.'),
];

// Lieux naturels (Louis, 6 décembre, après-midi : « tout se fait par salon vocal ») : chaque point de collecte a
// son salon, que l'on voit depuis la porte de sa région. On y récolte, on y bâtit (camp, mine…) ; le bâtiment
// construit a son propre salon, visible depuis le lieu.
const NATURE_AMBIENCE = { foret: 'foret-calme', colline: 'mine-calme', plaine: 'ferme-calme', prairie: 'ferme-calme', berge: 'pont-calme' };
const terrainOfKind = (kind = '') => (kind.startsWith('foret') ? 'foret' : /gisement|carriere|argil/.test(kind) ? 'colline' : /riviere|littoral|lac|peche/.test(kind) ? 'berge' : kind.startsWith('prairie') ? 'prairie' : 'plaine');
function naturalPlace(id, name, emoji, description, terrain) {
  const ACCENT = 0x2f7a3a;
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    natural: true,
    entrance: { text: description, button: `Entrer : ${name}`, buttonEmoji: emoji },
    audio: { ambience: NATURE_AMBIENCE[terrain] ?? 'foret-calme', volume: 0.5 },
    modules: [tradeModule()],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          text(`## ${emoji} ${name.toUpperCase()}\n*${description}*\n-# ${INFO.endurance} · ${INFO.sac}`),
          notice(),
          widget({ kind: 'nav', accent: ACCENT }),
          buttons([go('🎒 Mon inventaire', 'inventaire'), go('📜 Mes quêtes', 'quetes'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
      ...commonScreens(ACCENT),
    ],
    homeScreen: 'accueil',
  };
}

// Les sorties du village (refonte du 6 décembre) : au départ de simples chemins, que l'on améliore par des
// chantiers collectifs, de la porte en bois rudimentaire à la porte monumentale (elles protégeront un jour le village).
const GATE_LEVELS = [
  { name: 'Porte en bois rudimentaire', description: 'Deux poteaux et une barrière : le village a une entrée.', costs: { buche: 40, pierre: 10 } },
  { name: 'Porte en bois renforcée', description: 'Des battants épais, ferrés aux gonds.', costs: { buche: 80, planche: 40, lingot: 2 } },
  { name: 'Porte fortifiée en bois', description: 'Une palissade, un chemin de ronde, une barre de chêne.', costs: { planche: 150, planche_chene: 40, lingot: 6 } },
  { name: 'Porte en pierre', description: 'Un arc de pierre taillée : on vient de loin pour la voir.', costs: { pierre: 300, calcaire: 40, planche: 100, lingot: 10 } },
  { name: 'Porte fortifiée en pierre', description: 'Une herse, des créneaux, des archères.', costs: { pierre: 600, calcaire: 120, lingot: 25, planche_chene: 100 } },
  { name: 'Porte monumentale avec tours', description: 'Deux tours et un blason sculpté : l’orgueil du Royaume.', costs: { pierre: 1200, calcaire: 300, lingot: 60, planche_chene: 200, gemme: 2 } },
];
function gate(id, name, emoji, intro) {
  const ACCENT = 0x6b5b3e;
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    entrance: { text: intro, button: `Aller à la ${name}`, buttonEmoji: emoji },
    modules: [tradeModule()],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          header(`${emoji} ${name.toUpperCase()}`, intro, [INFO.niveau, `${INFO.bourse} · ${INFO.endurance}`, INFO.sac], ACCENT),
          notice(),
          widget({ kind: 'nav', accent: ACCENT }),
          buttons([go('🔨 Améliorer la sortie', 'ameliorer'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      upgradeScreen(ACCENT),
      ...commonScreens(ACCENT),
    ],
    homeScreen: 'accueil',
    levels: GATE_LEVELS,
  };
}
const gates = [
  gate('sortie-nord', 'Sortie Nord', '🚪', 'Un chemin de terre file vers les collines du Nord.'),
  gate('sortie-sud', 'Sortie Sud', '🚪', 'Un chemin descend vers la rivière et les champs du Sud.'),
  gate('sortie-est', 'Sortie Est', '🚪', 'Un sentier s’enfonce dans les prairies de l’Est.'),
  gate('sortie-ouest', 'Sortie Ouest', '🚪', 'Une piste mène à l’orée des grandes forêts de l’Ouest.'),
];
const exits = [
  { id: 'nord', building: 'sortie-nord', to: 'nord', label: 'Prendre la route du Nord' },
  { id: 'sud', building: 'sortie-sud', to: 'sud', label: 'Prendre la route du Sud' },
  { id: 'est', building: 'sortie-est', to: 'est', label: 'Prendre la route de l’Est' },
  { id: 'ouest', building: 'sortie-ouest', to: 'ouest', label: 'Prendre la route de l’Ouest' },
];

// La Place du village : le seul lieu au départ.
const place = {
  id: 'place',
  name: 'Place du village',
  emoji: '⛲',
  accentColor: ACCENT,
  entrance: { text: 'Le cœur du Royaume : d’ici on va partout, par les rues du village et ses quatre sorties.', button: 'Entrer sur la Place', buttonEmoji: '⛲' },
  modules: [
    // La Monnaie royale : le métal à frapper (world.economy.mint).
    { type: 'inventory', id: 'coffre', name: 'Coffre de la Monnaie', emoji: '⚒️', max: 400, initial: { lingot: 20, minerai: 30 }, targets: { minerai_cuivre: 60, minerai_etain: 60, minerai: 90, lingot: 30, minerai_argent: 30, minerai_or: 15 } },
    { type: 'contracts', id: 'commandes-monnaie', name: 'Commandes de la Monnaie', emoji: '⚒️', inventory: 'coffre', currency: 'ecus', batch: 20, maxOpen: 4, bonusPercent: 25, holdMinutes: 120, expireHours: 48 },
    { type: 'inventory', id: 'reserve', name: 'Réserve du village', emoji: '📦', max: 80, initial: { pain: 30, corde: 4, buche: 20, pierre: 20, sac: 3, briquet: 5, blason: 10, banniere: 5, statue: 2, ...PLAN_STOCK }, targets: { buche: 60, pierre: 60, minerai: 30, gerbe: 40, herbes: 30, champignon: 30, baies: 30, poisson: 30, plume: 20, planche: 40, lingot: 20, piece: 10, gemme: 5, pain: 40, corde: 10 } },
    {
      type: 'shop',
      id: 'colporteur',
      name: 'Le colporteur',
      emoji: '🛒',
      inventory: 'reserve',
      currency: 'ecus',
      offers: [
        { id: 'pain', name: 'Pain', emoji: '🍞', category: 'Vivres', stockItem: 'pain', price: 6, effects: [], takeaway: { item: 'pain', surcharge: 0 } },
        { id: 'corde', name: 'Corde', emoji: '🪢', category: 'Outils', stockItem: 'corde', price: 20, effects: [], takeaway: { item: 'corde', surcharge: 0 } },
        { id: 'briquet', name: 'Briquet à silex', emoji: '🪨', category: 'Expédition', stockItem: 'briquet', price: 30, effects: [], takeaway: { item: 'briquet', surcharge: 0 } },
        { id: 'sac', name: 'Sac de cuir (+30 places)', emoji: '🎒', category: 'Outils', stockItem: 'sac', price: 40, effects: [], takeaway: { item: 'sac', surcharge: 0 } },
        { id: 'charrette', name: 'Charrette simple (+100 places)', emoji: '🛒', category: 'Outils', stockItem: 'charrette', price: 150, effects: [], takeaway: { item: 'charrette', surcharge: 0 }, when: atLevel('place', 2) },
        { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Matériaux', stockItem: 'buche', price: 4, effects: [], takeaway: { item: 'buche', surcharge: 0 } },
        { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Matériaux', stockItem: 'pierre', price: 4, effects: [], takeaway: { item: 'pierre', surcharge: 0 } },
        { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux', stockItem: 'planche', price: 8, effects: [], takeaway: { item: 'planche', surcharge: 0 } },
        ...[['camp', 60, '🪓'], ['carriere', 60, '🪨'], ['mine', 90, '⛏️'], ['ferme', 120, '🌾'], ['foret', 120, '🌳'], ['scierie', 180, '🪚'], ['charpentier', 220, '🛠️'], ['tannerie', 180, '🟤'], ['tailleur', 220, '🧵']].map(([b, price, emoji]) => ({ id: planItem(b), name: PLAN_ITEMS.find((x) => x[0] === b)[1], emoji, category: 'Plans', stockItem: planItem(b), price, effects: [], takeaway: { item: planItem(b), surcharge: 0 } })),
        { id: 'blason', name: 'Blason familial', emoji: '🛡️', category: 'Prestige', stockItem: 'blason', price: 2000, effects: [], takeaway: { item: 'blason', surcharge: 0 } },
        { id: 'banniere', name: 'Bannière brodée', emoji: '🚩', category: 'Prestige', stockItem: 'banniere', price: 5000, effects: [], takeaway: { item: 'banniere', surcharge: 0 } },
        { id: 'statue', name: 'Statue à ton effigie', emoji: '🗿', category: 'Prestige', stockItem: 'statue', price: 20000, effects: [], takeaway: { item: 'statue', surcharge: 0 } },
      ],
    },
    {
      type: 'buyback',
      id: 'comptoir',
      name: 'Le comptoir du village',
      inventory: 'reserve',
      currency: 'ecus',
      prices: { buche: 2, pierre: 2, minerai: 4, gerbe: 2, herbes: 2, champignon: 3, baies: 2, poisson: 3, plume: 3, planche: 5, lingot: 15, piece: 20, gemme: 60, carte_tresor: 25 },
      emptyFactor: 1.5,
      tiers: [{ maxRatio: 0.25, factor: 1.3 }, { maxRatio: 0.5, factor: 1.15 }, { maxRatio: 0.8, factor: 1 }],
      aboveFactor: 0.8,
      quantities: [1, 5, 10],
    },
    tradeModule(),
    { type: 'stalls', id: 'echoppes', name: 'Les échoppes', emoji: '🏪', currency: 'ecus', buildCost: { buche: 10, pierre: 5 }, buildPrice: 20, capacity: 100, maxListings: 3, taxPercent: 5, excludeCategories: ['Titres'],
      // Agrandir son échoppe : plus d'objets en vente, plus de place ; chaque niveau coûte bien plus que le précédent.
      levels: [
        { name: 'Étal couvert', costs: { planche: 15, pierre: 15 }, price: 60, capacity: 200, maxListings: 6 },
        { name: 'Boutique', costs: { planche: 50, pierre: 50, lingot: 5 }, price: 200, capacity: 400, maxListings: 10 },
        { name: 'Comptoir de marchand', costs: { planche: 150, pierre: 150, lingot: 20 }, price: 600, capacity: 800, maxListings: 15 },
      ] },
    // Vie du Royaume (Louis, 4 décembre) : commandes du village, petites annonces, seigneur de la Place.
    { type: 'contracts', id: 'commandes', name: 'Commandes du village', emoji: '📜', inventory: 'reserve', currency: 'ecus', batch: 20, maxOpen: 4, bonusPercent: 25, holdMinutes: 120, expireHours: 48 },
    { type: 'ads', id: 'annonces', name: 'Petites annonces', emoji: '📌', currency: 'ecus', maxPerPlayer: 3, durationHours: 72, excludeCategories: ['Titres'] },
  ],
  screens: [
    {
      id: 'accueil',
      name: 'Accueil',
      blocks: [
        header(
          '⛲ PLACE DU VILLAGE',
          'Une fontaine, quelques maisons, et des terrains qui attendent leurs bâtisseurs. Quatre sorties mènent aux régions ; au-delà, l’inconnu.',
          ['👑 **Roi du Royaume :** {king.name}', INFO.niveau, `${INFO.bourse} · ${INFO.endurance}`, `${INFO.sac} · ${INFO.meteo}`],
          COLORS.place,
        ),
        notice(),
        widget({ kind: 'nav', accent: COLORS.place }),
        menu(
          '📋 Sur la Place',
          [
            section('📜 Quêtes', 'Les quêtes du Royaume, communes à tous, et ta quête personnelle', 'Mes quêtes', 'quetes'),
            section('🏪 Marché et annonces', 'Le colporteur, le comptoir, les échoppes, les annonces et les commandes', 'Marché', 'marche'),
            section('🏛️ La Monnaie royale', 'Le Trésor de la Couronne, le métal à frapper, la presse', 'Monnaie', 'monnaie'),
          ],
          COLORS.place,
        ),
        buttons([go('🎒 Mon inventaire', 'inventaire'), go('📖 Livre du village', 'livre'), go('📦 Réserve', 'stock'), go('🔨 Améliorer la Place', 'ameliorer'), go('🔄 Actualiser', 'accueil')]),
        // La salle du trône : le bouton n'apparaît qu'au Roi.
        buttons([{ ...go('👑 Salle du trône', 'trone', { style: 'primary' }), visibleIf: { type: 'king' } }]),
      ],
    },
    {
      id: 'marche',
      name: 'Marché et annonces',
      blocks: [
        notice(),
        menu(
          '🏪 Marché et annonces',
          [
            section('🛒 Le colporteur', 'Pain, cordes, matériaux, sac de cuir, briquet… pris dans la réserve du village', 'Acheter', 'colporteur'),
            section('💰 Le comptoir', 'Vends tes ressources au village : il paie mieux ce qui manque', 'Vendre', 'vendre'),
            section('🏪 Les échoppes', 'Les étals des habitants : ranger ses affaires, vendre, acheter aux autres', 'Échoppes', 'echoppes'),
            section('📌 Petites annonces', 'Je cherche, je vends : on te répond même quand tu n’es pas là', 'Annonces', 'annonces'),
            section('📜 Commandes du village', 'La réserve manque de quelque chose ? Livre-le et sois payé', 'Commandes', 'commandes'),
          ],
          COLORS.place,
        ),
        buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')]),
      ],
    },
    { id: 'trone', name: 'Salle du trône', blocks: [notice(), widget({ kind: 'crown.throne', accent: 0xe0b04f }), buttons([go('↩️ Place', 'accueil'), go('🏛️ La Monnaie', 'monnaie'), go('🔄 Actualiser', 'trone')])] },
    upgradeScreen(ACCENT),
    ...lifeScreens(ACCENT, 'accueil', '↩️ Place', { ads: true, lord: false }),
    { id: 'monnaie', name: 'La Monnaie royale', blocks: [notice(), widget({ kind: 'economy.mint', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('⚒️ Apporter du métal', 'monnaie-commandes', { style: 'success' }), go('🔄 Actualiser', 'monnaie')])] },
    { id: 'monnaie-commandes', name: 'Commandes de la Monnaie', blocks: [notice(), widget({ kind: 'contracts.board', contracts: 'commandes-monnaie', accent: ACCENT }), buttons([go('↩️ La Monnaie', 'monnaie'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'monnaie-commandes')])] },
    // Échoppes des joueurs (Louis, 4 décembre) : chacun bâtit la sienne, y range ses affaires et vend aux autres.
    { id: 'echoppes', name: 'Les échoppes', blocks: [notice(), widget({ kind: 'stalls.market', stalls: 'echoppes', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'echoppes')])] },
    { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
    { id: 'stock', name: 'Stock', blocks: [notice(), widget({ kind: 'inventory.stock', views: [{ label: 'Réserve du village', emoji: '📦', inventory: 'reserve', buyback: 'comptoir' }] }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'stock')])] },
    { id: 'livre', name: 'Livre du village', blocks: [notice(), widget({ kind: 'map.book', accent: ACCENT }), buttons([go('↩️ Place', 'accueil')])] },
    { id: 'colporteur', name: 'Le colporteur', blocks: [notice(), widget({ kind: 'shop.catalog', shop: 'colporteur', checkoutScreen: 'colporteur-achat', accent: ACCENT, filters: false }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    { id: 'colporteur-achat', name: 'Achat', blocks: [widget({ kind: 'shop.checkout', backScreen: 'colporteur', prompt: '« Bonne route, voyageur ! »', accent: ACCENT }), notice()] },
    { id: 'vendre', name: 'Vendre', blocks: [notice(), widget({ kind: 'buyback.sell', buyback: 'comptoir', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    ...commonScreens(ACCENT),
  ],
  homeScreen: 'accueil',
  // Améliorer la Place : une réserve plus grande, la charrette chez le colporteur.
  levels: [
    { name: 'Place pavée', description: 'Des pavés, un grand entrepôt : la réserve contient bien plus, et le colporteur vend des charrettes.', costs: { pierre: 150, planche: 60 }, max: { reserve: 150 } },
    { name: 'Grand marché', description: 'Le cœur marchand du Royaume : une réserve immense.', costs: { pierre: 500, planche: 300, lingot: 30 }, max: { reserve: 300 } },
  ],
};

// ---------------------------------------------------------------------------
// Les lieux de la bêta « La Nuit de la Sainte Pelle » (demandé par Louis le 3 décembre)
// ---------------------------------------------------------------------------
// Repris tels quels depuis content/sainte-pelle/world.json (régénérer d'abord scripts/content/sainte-pelle.mjs).
// Leurs conditions dépendent des variables du scénario : ces variables sont figées sur un « jour calme »
// (aucun événement ne les change), donc pas de tempête, d'incendie, de messe ni de finale. Ils deviennent des
// bâtiments à construire sur la carte. Leurs sons sont ceux de la Médiathèque du serveur.
const beta = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../content/sainte-pelle/world.json'), 'utf8'));
const CALME = { t: 5, acte: 'veille', phase: 'calme', meteo: 'soleil', monde: 'ouvert', apocalypse: 'non' };
const betaVariables = beta.variables.map((v) => (v.id in CALME ? { ...v, initial: CALME[v.id] } : v));
const BETA_LIEUX = ['taverne', 'mine', 'forge', 'foret', 'ferme', 'pont', 'eglise'];
// Titres de propriété des lieux qui vendent (Louis, 4 décembre) : achetés à la Couronne, impôt de 1 % du prix par
// jour ; la Place reste au Roi. Fournisseur (PNJ) : livre chaque jour ce que le propriétaire commande, au prix fort.
const LORDS = {
  taverne: ['Propriétaire de la Taverne', 25000, 250, ['Le brasseur ambulant', '🛒']],
  forge: ['Propriétaire de la Forge', 20000, 200, ['Le marchand de fer', '⚒️']],
  pont: ['Propriétaire du Pont', 12000, 120],
  // Bâtiments de collecte reproductibles : le titre porte le nom de chaque instance.
  mine: [undefined, 10000, 100],
  foret: [undefined, 10000, 100],
  ferme: [undefined, 10000, 100],
};
// Refonte du 6 décembre : la mine, la ferme et la forêt deviennent des modèles reproductibles (une par point de
// collecte) ; leurs personnages habitent la première bâtie.
const REPEATABLE = ['mine', 'ferme', 'foret'];
// Les lieux de la bêta n'acceptent qu'un métier à la fois (« Devenir forgeron »… seulement sans métier) : le monde fait de même.
const betaBuildings = beta.buildings
  .filter((b) => BETA_LIEUX.includes(b.id))
  .map((b) => {
    // Stock max : le double de ce que le lieu vise (au moins 60), agrandi par les niveaux.
    const base = Object.fromEntries(b.modules.filter((m) => m.type === 'inventory').map((m) => [m.id, Math.max(60, 2 * Math.max(0, ...Object.values(m.targets ?? {}), ...Object.values(m.initial ?? {})))]));
    const home = b.screens.find((s) => s.id === b.homeScreen);
    const rows = home.blocks.filter((x) => x.type === 'buttons');
    rows.at(-1).buttons.push(go('🔨 Améliorer', 'ameliorer'));
    // Commandes : la réserve qui a des cibles (la taverne : sa grande réserve ; les autres : leur étal).
    const stock = b.modules.filter((m) => m.type === 'inventory' && Object.keys(m.targets ?? {}).length).sort((x, y) => Object.keys(y.targets).length - Object.keys(x.targets).length)[0];
    const lord = LORDS[b.id];
    // Se déplacer (vie quotidienne, par menus) : en tête de la rangée des commandes et de la propriété.
    const life = [...(VILLAGE_BUILDINGS.includes(b.id) ? [] : [moveButton]), ...(stock ? [go('📜 Commandes', 'commandes')] : []), ...(lord ? [go('👑 Propriété', 'seigneurie')] : [])];
    const i = home.blocks.indexOf(rows.at(-1));
    if (life.length) home.blocks.splice(i + 1, 0, buttons(life));
    const accent = b.accentColor ?? ACCENT;
    const inv = b.screens.find((s) => s.id === 'inventaire');
    const invRow = inv?.blocks.filter((x) => x.type === 'buttons').at(-1);
    if (invRow) invRow.buttons.splice(invRow.buttons.length - 1, 0, ownedButton);
    if (inv) b.screens.push(propertiesScreen(accent, 'inventaire'));
    return {
      ...b,
      modules: [...b.modules.map((m) => (m.type === 'inventory' ? { ...m, max: base[m.id] } : m)), ...(stock ? [contracts(stock.id)] : []), ...(lord ? [lordship(lord[0], lord[1], lord[2], stock?.id, lord[3])] : [])],
      ...(REPEATABLE.includes(b.id) ? { repeatable: true } : {}),
      screens: [...b.screens, navScreen(accent, b.homeScreen), { ...upgradeScreen(accent), blocks: [notice(), widget({ kind: 'building.upgrade', accent }), buttons([go('↩️ Retour', b.homeScreen), go('🔄 Actualiser', 'ameliorer')])] }, ...lifeScreens(accent, b.homeScreen, '↩️ Retour', { lord: !!lord, contracts: !!stock })],
      levels: workshopLevels({ planche: 60, pierre: 60 }, { planche: 200, pierre: 200, lingot: 15 }, (lvl) => Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v * lvl]))),
    };
  });
// Personnages : chacun dans son lieu, Maëlis sur la Place (Louis, 5 décembre) ; personne ne se déplace.
const betaCharacters = (beta.characters ?? []).filter((c) => BETA_LIEUX.includes(c.home) || c.home === 'place').map(({ moves, ...c }) => c);

// Ambiances (Louis, 5 décembre) : celles « calmes » de la bêta, la même pour tous les lieux du même genre,
// bien plus douces (settings.ambienceVolume) — le volume trop fort était l'une des principales remarques des testeurs.
const AMBIENCE = {
  place: 'place-calme',
  taverne: 'taverne-calme',
  mine: 'mine-calme',
  refuge: 'mine-calme', // col de montagne : la roche
  forge: 'forge-calme',
  foret: 'foret-calme',
  'camp-oree': 'foret-calme',
  camp: 'foret-calme',
  scierie: 'foret-calme',
  ferme: 'ferme-calme',
  moulin: 'ferme-calme',
  pont: 'pont-calme',
  port: 'pont-calme',
  ponton: 'pont-calme',
  cabane: 'pont-calme', // marais : l'eau
  eglise: 'eglise-calme',
  carriere: 'mine-calme',
  charpentier: 'forge-calme',
  tannerie: 'ferme-calme',
  tailleur: 'place-calme',
  'sortie-nord': 'place-calme',
  'sortie-sud': 'place-calme',
  'sortie-est': 'place-calme',
  'sortie-ouest': 'place-calme',
};
const betaAudio = Object.fromEntries((beta.buildings ?? []).map((b) => [b.id, b.audio ?? {}]));
// La musique du lieu reste (Edgar en joue quand on la lui demande), mais plus de moments de musique au hasard.
const withAudio = (b) => {
  if (!AMBIENCE[b.id]) return b;
  const old = betaAudio[b.id] ?? {};
  return { ...b, audio: { ambience: AMBIENCE[b.id], ...(old.welcome ? { welcome: old.welcome } : {}), ...(old.music ? { music: old.music } : {}), volume: 0.5 } };
};

// Coûts (Louis, 4 décembre) : seuls le camp de bûcherons et la mine sont bon marché (ils donnent les matières
// premières) ; ensuite, chaque palier de construction et d'amélioration coûte bien plus que le précédent.
// Refonte du 6 décembre : les bâtiments de collecte se bâtissent sur les points de collecte (autant que de bons
// emplacements) ; ceux du village, sur leur terrain réservé (organisation prédéfinie du village).
const lot = (x, y) => [{ x, y }];
const plans = [
  // Bon marché : les matières premières, sur les points de collecte.
  { building: 'camp', terrains: [], atSpots: true, costs: { buche: 6, pierre: 2 }, onBuilt: [xp(15)], item: planItem('camp') },
  { building: 'mine', terrains: [], atSpots: true, costs: { buche: 8, pierre: 3 }, onBuilt: [xp(15)], item: planItem('mine') },
  { building: 'carriere', terrains: [], atSpots: true, costs: { buche: 8, pierre: 2 }, onBuilt: [xp(15)], item: planItem('carriere') },
  // Premier palier : quelques dizaines de matériaux.
  { building: 'foret', terrains: [], atSpots: true, costs: { buche: 30, pierre: 12 }, onBuilt: [xp(25)], item: planItem('foret') },
  { building: 'ferme', terrains: [], atSpots: true, costs: { buche: 30, pierre: 15, gerbe: 10 }, onBuilt: [xp(25)], item: planItem('ferme') },
  { building: 'scierie', terrains: [], at: lot(9, 11), costs: { buche: 40, pierre: 20 }, onBuilt: [xp(30)], item: planItem('scierie') },
  { building: 'tannerie', terrains: [], at: lot(8, 12), costs: { buche: 40, planche: 20, pierre: 20 }, onBuilt: [xp(40)], item: planItem('tannerie') },
  { building: 'tailleur', terrains: [], at: lot(12, 8), costs: { planche: 40, pierre: 20 }, onBuilt: [xp(40)], item: planItem('tailleur') },
  { building: 'charpentier', terrains: [], at: lot(11, 11), costs: { buche: 50, planche: 30, pierre: 20 }, onBuilt: [xp(40)], when: { type: 'built', building: 'scierie' }, item: planItem('charpentier') },
  // Deuxième palier : planches, minerai, et le plan à trouver.
  { building: 'forge', terrains: [], at: lot(11, 9), costs: { pierre: 80, buche: 50, minerai: 20 }, onBuilt: [xp(50)], item: planItem('forge') },
  { building: 'moulin', terrains: [], at: lot(8, 8), costs: { planche: 60, pierre: 80, gerbe: 30 }, onBuilt: [xp(50)], item: planItem('moulin') },
  { building: 'port', terrains: [], atSpots: true, costs: { planche: 70, buche: 60, corde: 3 }, onBuilt: [xp(50)], item: planItem('port') },
  { building: 'pont', terrains: [], at: lot(8, 18), costs: { planche: 80, pierre: 100, corde: 4 }, onBuilt: [xp(60)], item: planItem('pont') },
  { building: 'taverne', terrains: [], at: lot(9, 9), costs: { planche: 100, pierre: 80, buche: 60 }, onBuilt: [xp(60)], item: planItem('taverne') },
  // Le grand œuvre.
  { building: 'eglise', terrains: [], at: lot(10, 8), costs: { pierre: 300, planche: 200, lingot: 20, gemme: 3 }, onBuilt: [xp(150)], item: planItem('eglise') },
];

// ---------------------------------------------------------------------------
// Quêtes
// ---------------------------------------------------------------------------
/** Quête du Royaume : accomplie dès que le bâtiment est construit ; récompense selon son rang dans le parcours. */
const royal = (id, name, emoji, building, after, description, tier = after.length ? 2 : 1) => ({
  id,
  name,
  emoji,
  after,
  description,
  goal: { type: 'built', building },
  site: building,
  rewards: tier === 1 ? [stat('ecus', 15), xp(15)] : tier === 2 ? [stat('ecus', 25), xp(25)] : [stat('ecus', 60), xp(60)],
  success: `🏰 **Quête du Royaume accomplie : ${emoji} ${name}** ! Chaque habitant peut venir chercher sa part au panneau des quêtes.`,
});
const count = (id, label, tags, target) => ({ id, kind: 'count', label, tags: Array.isArray(tags) ? tags : [tags], target });
const q = (id, name, giver, difficulty, steps, o = {}) => ({ id, name, giver, difficulty, steps, rewards: o.rewards ?? [], ...(o.description ? { description: o.description } : {}), ...(o.featured ? { featured: true } : {}), ...(difficulty === 3 ? { unique: true } : {}) });

const quests = {
  xpStat: 'xp',
  offers: 4,
  rerollMinutes: 30,
  levels: [
    { name: 'Vagabond', emoji: '🥾', minXp: 0, weights: [70, 30, 0] },
    { name: 'Éclaireur', emoji: '🧭', minXp: 150, weights: [30, 50, 20] },
    { name: 'Pionnier', emoji: '🏕️', minXp: 400, weights: [10, 40, 50] },
    { name: 'Bâtisseur', emoji: '🏰', minXp: 900, weights: [0, 40, 60] },
  ],
  rewards: { 1: [stat('ecus', 15), xp(10)], 2: [stat('ecus', 30), xp(25)], 3: [stat('ecus', 60), xp(50)] },
  quests: [
    q('q01', 'Premiers pas hors du village', 'Le Roi', 1, [count('recolter', 'Récolter 3 fois sur un point de collecte', 'spot:gather', 3)], { featured: true, description: 'Rejoins une porte du village en vocal, puis le salon d’une forêt, d’une plaine ou d’une colline, et Récolte.' }),
    q('q02', 'Une page dans le Livre', 'Le Roi', 1, [count('livre', 'Décrire un lieu dans le Livre du village', 'map:book', 1)], { featured: true, description: 'Explore un lieu, puis « Décrire ce lieu » : nom et indications pour y aller.' }),
    q('q03', 'Fouiller les environs', 'Le Roi', 1, [count('fouiller', 'Fouiller 3 fois en expédition', 'map:investigate', 3)], { description: 'En expédition : depuis une porte du village, voyage jusqu’au salon d’expédition, pars, puis 🔎 « Fouiller les environs » sur l’écran de marche.' }),
    q('q04', 'Du bois pour l’hiver', 'Le Roi', 1, [count('foret', 'Fouiller 2 fois une forêt en expédition', 'map:investigate:foret', 2)], { description: 'Les grandes forêts sont au-delà de la Porte Ouest. En expédition : depuis une porte du village, voyage jusqu’au salon d’expédition, pars, puis 🔎 « Fouiller les environs » sur l’écran de marche.' }),
    q('q05', 'Les pieds dans l’eau', 'Le Roi', 1, [count('berge', 'Fouiller une berge en expédition', 'map:investigate:berge', 1)], { description: 'Les berges longent la mer, au-delà de la Porte Sud. En expédition : depuis une porte du village, voyage jusqu’au salon d’expédition, pars, puis 🔎 « Fouiller les environs » sur l’écran de marche.' }),
    q('q06', 'Un coup de main', 'Le Roi', 1, [count('echange', 'Conclure un échange avec un autre habitant', 'trade', 1)]),
    q('q07', 'Cartographe', 'Le Roi', 2, [count('explorer', 'Explorer 10 lieux', 'map:explore', 10)]),
    q('q08', 'La première pierre', 'Le Roi', 2, [count('chantier', 'Ouvrir un chantier sur la carte', 'map:site', 1)]),
    q('q09', 'Porteur de pierres', 'Le Roi', 2, [count('livrer', 'Livrer 20 matériaux sur un chantier', 'map:deliver', 20)]),
    q('q10', 'Les brumes du marais', 'Le Roi', 2, [count('marais', 'Explorer un marais', 'map:explore:marais', 1)]),
    q('q11', 'Le chroniqueur', 'Le Roi', 2, [count('livre', 'Écrire 3 pages dans le Livre du village', 'map:book', 3)]),
    q('q12', 'Chercheur de trésors', 'Le Roi', 3, [count('ruines', 'Fouiller des ruines oubliées', ['spot:gather:ruines-oubliees', 'map:investigate:ruines'], 1)], { description: 'Des ruines oubliées se cachent dans les terres au-delà des portes : en expédition, fouille les environs pour les trouver, puis « Fouiller les décombres ».', rewards: [give('gemme')] }),
    q('q13', 'Le campement des mineurs', 'Le Roi', 2, [count('campement', 'Atteindre le campement des mineurs (Expédition Nord)', 'expedition:done:nord-campement', 1)], { description: 'Porte Nord → « Voyager vers les montagnes » → Le campement des mineurs. Emporte deux vivres.' }),
    q('q15', 'La route de l’Ouest', 'Le Roi', 1, [count('ouest', 'Rejoindre la Région Ouest', 'map:zone:ouest', 1)], { description: 'Rejoins le salon vocal de la Sortie Ouest.' }),
    q('q16', 'Fouineur', 'Le Roi', 1, [count('fouiller', 'Fouiller 5 fois', 'map:investigate', 5)], { description: 'Branchages, cailloux, et parfois mieux. En expédition : depuis une porte du village, voyage jusqu’au salon d’expédition, pars, puis 🔎 « Fouiller les environs » sur l’écran de marche.' }),
    q('q17', 'Main-d’œuvre', 'Le Roi', 1, [count('livrer', 'Livrer 5 matériaux sur un chantier', 'map:deliver', 5)], { description: 'Rejoins un chantier des quêtes du Royaume et livre-lui ce qu’il attend.' }),
    q('q18', 'Les quatre routes', 'Le Roi', 2, [count('sud', 'Rejoindre la Région Sud', 'map:zone:sud', 1), count('est', 'Rejoindre la Région Est', 'map:zone:est', 1), count('nord', 'Rejoindre la Région Nord', 'map:zone:nord', 1)], { description: 'Chaque porte du village mène à une région : rejoins les trois autres salons de porte.' }),
    q('q19', 'L’épave de la crique', 'Le Roi', 2, [count('epave', 'Atteindre l’épave de la crique (Expédition Sud)', 'expedition:done:sud-epave', 1)], { description: 'Porte Sud → « Voyager vers la mer » → L’épave de la crique.' }),
    q('q20', 'Grand explorateur', 'Le Roi', 3, [count('expeditions', 'Accomplir 3 expéditions différentes', EXPEDITION_DONE, 3)], { description: 'Chaque porte du village mène à un salon d’expédition : à toi de les accomplir.' }),
    q('q29', 'Au-delà de la carte', 'Le Roi', 2, [count('sauvage', 'Explorer 5 lieux des terres inconnues', 'map:wild', 5)], { description: 'Depuis une porte, voyage jusqu’au salon d’expédition et pars : au-delà des limites, le monde se dessine sous tes pas.' }),
    q('q30', 'Découvreur', 'Le Roi', 3, [count('point', 'Découvrir un point de collecte', 'map:spot', 1)], { description: 'En expédition, fouille les terres inconnues : forêts, filons et terres fertiles s’y cachent.' }),
    q('q31', 'Lumière sous la roche', 'Le Roi', 3, [count('galerie', 'Explorer la galerie obscure du gisement de fer', 'spot:secret:galerie-obscure', 1)], { description: 'Il te faut une torche (charpentier) et un briquet (colporteur). Région Nord → Gisement de fer.', rewards: [give('gemme')] }),
    q('q32', 'Les bonnes essences', 'Le Roi', 2, [count('essence', 'Abattre 3 beaux arbres dans un camp de bûcherons', 'activity:camp/essence', 3)], { description: 'Chaque forêt a son bois : chêne, bouleau, sapin. Le charpentier en aura besoin.' }),
    q('q21', 'Pignon sur place', 'Le Roi', 2, [count('echoppe', 'Bâtir son échoppe sur la Place', 'stall:build', 1)], { description: 'Place du village → 🏪 Les échoppes : bâtis la tienne, range-y tes affaires.' }),
    q('q22', 'Le sens du commerce', 'Le Roi', 2, [count('vendre', 'Vendre 10 objets dans son échoppe', 'stall:sell', 10)], { description: 'Mets en vente ce que tu trouves : les autres t’achètent même quand tu n’es pas là.' }),
    q('q23', 'Le bon fournisseur', 'Le Roi', 1, [count('commande', 'Remplir une commande', 'contract:done', 1)], { description: 'Place du village → 📜 Commandes du village : accepte une commande, livre-la depuis ton sac.' }),
    q('q24', 'Avis à la population', 'Le Roi', 1, [count('annonce', 'Publier une petite annonce', 'ad:post', 1)], { description: 'Place du village → 📌 Petites annonces : « je cherche » ou « je vends ».' }),
    q('q25', 'Au service du village', 'Le Roi', 2, [count('livrer', 'Livrer 40 objets aux commandes', 'contract:deliver', 40)], { description: 'Les commandes des lieux paient chaque livraison, et une prime à qui les termine.' }),
    q('q26', 'Répondre à l’appel', 'Le Roi', 2, [count('repondre', 'Répondre à 5 objets de petites annonces', 'ad:fill', 5)], { description: 'Fournis ce que les autres cherchent, ou achète ce qu’ils vendent.' }),
    q('q27', 'Propriétaire terrien', 'Le Roi', 3, [count('titre', 'Acheter un bâtiment', 'lord:claim', 1)], { description: 'Chaque lieu qui vend a son titre de propriété (👑 Propriété) : toutes les ventes pour toi, la paie et l’impôt du Roi à ta charge.' }),
    q('q28', 'La presse de la Couronne', 'Le Roi', 2, [count('presse', 'Livrer 10 matériaux pour réparer la presse', 'mint:repair', 10)], { description: 'Quand la presse de la Monnaie casse, plus une pièce n’est frappée : Place du village → 🏛️ La Monnaie royale.' }),
    // Plus de quêtes (Louis, 6 décembre au soir). Débutant : les lieux, les récoltes, les premiers travaux.
    q('q33', 'Le tour des portes', 'Maëlis', 1, [count('nord', 'Rejoindre la Sortie Nord', 'place:sortie-nord', 1), count('sud', 'Rejoindre la Sortie Sud', 'place:sortie-sud', 1), count('est', 'Rejoindre la Sortie Est', 'place:sortie-est', 1), count('ouest', 'Rejoindre la Sortie Ouest', 'place:sortie-ouest', 1)], { description: 'Fais le tour du village : rejoins le salon vocal de chacune des quatre portes.' }),
    q('q34', 'Le bruit de la cognée', 'Sylvain', 1, [count('couper', 'Couper du bois dans un camp de bûcherons', 'activity:camp/couper', 3)], { description: 'Un camp de bûcherons se bâtit sur une forêt : entre dans son salon et lance « Couper du bois ».' }),
    q('q35', 'Tailleur de pierre', 'Roland', 1, [count('tailler', 'Tailler de la pierre dans une carrière', ['activity:carriere/tailler', 'activity:carriere/extraire'], 3)], { description: 'Les collines du Nord et la carrière de l’Ouest attendent leur carrière.' }),
    q('q36', 'Pêcheur du dimanche', 'Le Roi', 1, [count('eau', 'Récolter au bord de l’eau (lac, rivière, littoral)', ['spot:gather:lac', 'spot:gather:riviere', 'spot:gather:littoral'], 3)], { description: 'Le lac de l’Ouest, la rivière et le littoral du Sud : prends ta canne.' }),
    q('q37', 'Les blés d’or', 'Agathe', 1, [count('plaine', 'Récolter dans une plaine ou une prairie', ['spot:gather:plaine', 'spot:gather:plaine-fertile', 'spot:gather:prairie'], 3)], { description: 'Les plaines du Nord, du Sud et de l’Ouest, la prairie de l’Est : il y a de quoi faire.' }),
    q('q38', 'Une assiette chez Edgar', 'Edgar', 1, [count('manger', 'Commander un plat à la taverne', 'shop:taverne/carte', 1)], { description: 'Rien de tel qu’un plat chaud après une journée dehors : à la taverne, regarde la carte.' }),
    q('q39', 'Avant le départ', 'Le Roi', 1, [count('partir', 'Partir en expédition', 'expedition:start', 1)], { description: 'Depuis une porte, voyage jusqu’au salon d’expédition. Emporte des vivres, puis Partir.' }),
    q('q40', 'Les quatre bois', 'Sylvain', 1, [count('chenes', 'Récolter dans une forêt de chênes', 'spot:gather:foret-chene', 1), count('bouleaux', 'Récolter dans une forêt de bouleaux', 'spot:gather:foret-bouleau', 1), count('sapins', 'Récolter dans la forêt de sapins de l’Est', 'spot:gather:foret-sapin', 1)], { description: 'Chênes au Nord et à l’Ouest, bouleaux au Sud et à l’Ouest, sapins à l’Est.' }),
    // Intermédiaire : les expéditions faciles, les ateliers, la vie du village.
    q('q41', 'Le chêne millénaire', 'Sylvain', 2, [count('chene', 'Atteindre le chêne millénaire (Expédition Ouest)', 'expedition:done:ouest-chene', 1)], { description: 'Porte Ouest → « Voyager vers les grandes forêts » → Le chêne millénaire.' }),
    q('q42', 'La caravane perdue', 'Maëlis', 2, [count('caravane', 'Retrouver la caravane perdue (Expédition Est)', 'expedition:done:est-caravane', 1)], { description: 'Porte Est → « Voyager vers les collines lointaines » → La caravane perdue. Trois vivres.' }),
    q('q43', 'Mauvaises rencontres', 'Le Roi', 2, [count('rencontres', 'Faire 3 rencontres en expédition', 'expedition:encounter', 3)], { description: 'Hors des limites, on croise de tout : bêtes, voyageurs, intempéries.' }),
    q('q44', 'Scieur de long', 'Le Roi', 2, [count('scier', 'Scier des planches à la scierie', ['activity:scierie/scier', 'activity:scierie/serie', 'activity:scierie/chene', 'activity:scierie/bouleau', 'activity:scierie/sapin'], 4)], { description: 'La scierie se bâtit au village : les bûches y deviennent des planches.' }),
    q('q45', 'Lumière et chaleur', 'Le Roi', 2, [count('torche', 'Fabriquer des torches chez le charpentier', 'activity:charpentier/torche', 2), count('charbon', 'Faire du charbon de bois', 'activity:charpentier/charbon', 1)], { description: 'Les expéditions vers les Crocs demandent une torche.' }),
    q('q46', 'Aux champs', 'Agathe', 2, [count('champs', 'Travailler aux champs ou à la basse-cour de la ferme', ['activity:ferme/moisson', 'activity:ferme/orge', 'activity:ferme/houblon', 'activity:ferme/vendange', 'activity:ferme/oeufs', 'activity:ferme/volaille', 'activity:ferme/legumes', 'activity:ferme/fromage'], 4)], { description: 'Une ferme se bâtit sur une plaine : moisson, œufs, légumes…' }),
    q('q47', 'Au fond de la mine', 'Roland', 2, [count('minerai', 'Extraire du minerai à la mine', ['activity:mine/minerai', 'activity:mine/cuivre', 'activity:mine/etain'], 3)], { description: 'Une mine se bâtit sur un gisement : fer au Nord, cuivre à l’Est.' }),
    q('q48', 'Le coup de dés', 'Edgar', 2, [count('des', 'Gagner une partie de dés à la taverne', 'dice:taverne/des:win', 1)], { description: '« Une petite partie ? » Edgar ne refuse jamais.' }),
    q('q49', 'Une porte digne de ce nom', 'Le Roi', 2, [count('porte', 'Livrer 15 matériaux pour renforcer une porte du village', 'upgrade:deliver', 15)], { description: 'Chaque porte s’améliore en six niveaux, du bois rudimentaire à la porte monumentale.' }),
    q('q50', 'Fruits de mer', 'Le Roi', 2, [count('peche', 'Pêcher au port', ['activity:port/pecher', 'activity:port/large'], 3)], { description: 'Un port se bâtit sur une rivière, un lac ou le littoral.' }),
    q('q51', 'Le bon voisin', 'Maëlis', 2, [count('commandes', 'Remplir 3 commandes', 'contract:done', 3)], { description: 'Place du village → 📜 Commandes : chacune paie, et la prime va à qui la termine.' }),
    // Difficile : les grandes expéditions, les armes, les charrettes.
    q('q52', 'Les marais salants', 'Le Roi', 3, [count('marais', 'Atteindre la cabane des sauniers (Expédition Sud)', 'expedition:done:sud-marais', 1)], { description: 'Porte Sud → « Voyager vers la mer » → Les marais salants. Il faut une corde et quatre vivres.' }),
    q('q53', 'L’ancien fort', 'Le Roi', 3, [count('fort', 'Atteindre l’ancien fort (Expédition Est)', 'expedition:done:est-fort', 1)], { description: 'Des pillards rôdent sur les plateaux : n’y va pas sans arme.', rewards: [give('lingot', 2)] }),
    q('q54', 'Le filon des Crocs', 'Roland', 3, [count('crocs', 'Atteindre le filon des Crocs (Expédition Nord)', 'expedition:done:nord-crocs', 1)], { description: 'Tout là-haut, dans le froid : une arme, une torche, cinq vivres.', rewards: [give('minerai_argent', 2)] }),
    q('q55', 'La bête de l’Ouest', 'Sylvain', 3, [count('taniere', 'Trouver la tanière du grand loup (Expédition Ouest)', 'expedition:done:ouest-taniere', 1), count('loup', 'Tenir tête au grand loup', 'expedition:encounter:grand-loup:won', 1)], { description: 'Les bûcherons n’en dorment plus. Il te faudra une arme pour lui faire face.', rewards: [give('gemme')] }),
    q('q56', 'Les quatre horizons', 'Le Roi', 3, [count('nord', 'Une expédition du Nord', ['expedition:done:nord-campement', 'expedition:done:nord-crocs'], 1), count('sud', 'Une expédition du Sud', ['expedition:done:sud-epave', 'expedition:done:sud-marais'], 1), count('est', 'Une expédition de l’Est', ['expedition:done:est-caravane', 'expedition:done:est-fort'], 1), count('ouest', 'Une expédition de l’Ouest', ['expedition:done:ouest-chene', 'expedition:done:ouest-taniere'], 1)], { description: 'Accomplis une expédition par porte du village.', rewards: [give('carte_tresor')] }),
    q('q57', 'Armé jusqu’aux dents', 'Wagner', 3, [count('arme', 'Forger une arme', ['activity:forge/epee_courte', 'activity:forge/epee_longue', 'activity:forge/hache_guerre', 'activity:forge/marteau_guerre', 'activity:forge/dague', 'activity:forge/lame_dragon'], 1)], { description: 'La forge du Dragon Noir, une fois bâtie, forge les armes qu’il faut pour les grandes expéditions.' }),
    q('q58', 'Le charroi', 'Le Roi', 3, [count('charrette', 'Fabriquer une charrette chez le charpentier', ['rudimentaire', 'simple', 'renforcee', 'grande', 'transport', 'prestige'].map((c) => `activity:charpentier/${c}`), 1)], { description: 'Plus de place dans le sac, pour rapporter davantage des expéditions.' }),
    q('q59', 'Sans trembler', 'Le Roi', 3, [count('victoires', 'Repousser 2 dangers en expédition (loups, pillards…)', ['loups', 'pillards', 'grand-loup'].map((e) => `expedition:encounter:${e}:won`), 2)], { description: 'Une arme dans le sac, et les loups comme les pillards reculent.' }),
    q('q60', 'Arpenteur des terres inconnues', 'Le Roi', 3, [count('sauvage', 'Explorer 30 lieux des terres inconnues', 'map:wild', 30)], { description: 'Expédition après expédition, tu connais les terres au-delà des portes mieux que personne.', rewards: [give('carte_tresor')] }),
    q('q61', 'L’odeur de la tannerie', 'Agathe', 2, [count('tanner', 'Tanner des peaux', 'activity:tannerie/tanner', 3)], { description: 'Des peaux (collets de la maison forestière, chasse en expédition) et des herbes : la tannerie en fait du cuir.' }),
    q('q62', 'Une besace pour la route', 'Maëlis', 2, [count('besace', 'Coudre une besace de toile', 'activity:tailleur/besace', 1)], { description: 'Lin de la ferme → fil → toile, chez le tailleur ; lanières à la tannerie.' }),
    q('q63', 'Bien couvert', 'Le Roi', 2, [count('vetements', 'Fabriquer 2 vêtements', ['activity:tailleur/cape', 'activity:tailleur/tunique', 'activity:tannerie/gants', 'activity:tannerie/bottes'], 2)], { description: 'La cape protège du blizzard, les bottes des sangsues.' }),
    q('q64', 'Le grand voyageur', 'Le Roi', 3, [count('sac', 'Coudre un sac à dos du voyageur', ['activity:tailleur/voyage', 'activity:tailleur/expedition'], 1)], { description: 'Un atelier du tailleur amélioré, et de l’expérience de tailleur.', rewards: [give('laniere', 6)] }),
    q('q14', 'Bâtisseur du Royaume', 'Le Roi', 3, [count('construire', 'Poser la dernière pierre d’un bâtiment', plans.map((p) => `map:build:${p.building}`), 1)]),
  ],
  // Quêtes du Royaume (Louis, 4 décembre) : communes à tous, en parcours de construction. Accomplies dès que le
  // bâtiment est construit ; chaque habitant récupère sa part au panneau des quêtes.
  royal: [
    royal('r-camp', 'Le camp de bûcherons', '🪓', 'camp', [], 'Sortez par l’Ouest ou le Nord, choisissez une forêt (chênes, bouleaux, sapins…) et ouvrez-y un chantier (🏗️) : bûches et pierres. Chaque forêt peut avoir son camp.'),
    royal('r-foret', 'La Forêt de Sylvain', '🌳', 'foret', ['r-camp'], 'Un vrai domaine forestier, sur une autre forêt : encore du bois et de la pierre.'),
    royal('r-mine', 'La mine', '⛏️', 'mine', [], 'Un gisement de fer au Nord, de cuivre à l’Est : la mine donne le minerai de son gisement.'),
    royal('r-ferme', 'La ferme', '🌾', 'ferme', ['r-camp'], 'La plaine fertile du Sud rend le mieux ; la prairie de l’Est donne de l’orge. Du bois, de la pierre et quelques gerbes.'),
    royal('r-scierie', 'La scierie', '🪚', 'scierie', ['r-foret'], 'Sur son terrain du village (Place → 🏗️ Lots à bâtir) : avec elle, les bûches deviennent des planches.'),
    royal('r-charpentier', 'Le charpentier', '🪚', 'charpentier', ['r-scierie'], 'Sur son terrain du village : charrettes, torches et charbon de bois.'),
    royal('r-tannerie', 'La tannerie', '🟤', 'tannerie', ['r-scierie'], 'Sur son terrain du village, près de la Porte Sud : cuir, lanières, gants, bottes et sacs de cuir.'),
    royal('r-tailleur', 'L’atelier du tailleur', '🧵', 'tailleur', ['r-tannerie'], 'Sur son terrain du village : toile, drap, sacs et vêtements.'),
    royal('r-forge', 'La forge', '🔨', 'forge', ['r-mine', 'r-scierie'], 'Il faut d’abord trouver le plan de la forge (ruines, collines). Puis pierre, bois et un peu de minerai de la mine.'),
    royal('r-moulin', 'Le moulin', '🌀', 'moulin', ['r-ferme', 'r-scierie'], 'Il faut d’abord trouver le plan du moulin (ruines). Puis planches de la scierie, pierre et gerbes de la ferme.'),
    royal('r-taverne', 'La taverne', '🍺', 'taverne', ['r-scierie'], 'Il faut d’abord trouver le plan de la taverne (ruines). Un toit pour se retrouver : planches, pierre et bois.'),
    royal('r-port', 'Le port de pêche', '⚓', 'port', ['r-scierie'], 'Il faut d’abord trouver le plan du port (ruines, berges). Sur une rivière, un lac ou le littoral : planches, bois et une corde.'),
    royal('r-pont', 'Le pont', '🌉', 'pont', ['r-scierie'], 'Il faut d’abord trouver le plan du pont (ruines). Région Sud, au vieux gué : planches, pierre et une corde.'),
    royal('r-eglise', 'L’église', '⛪', 'eglise', ['r-moulin', 'r-forge', 'r-taverne'], 'Le grand œuvre : il faut le plan de l’église (ruines, rare), beaucoup de pierre, des planches… et une gemme trouvée dans les collines ou les ruines.', 3),
  ],
};

// ---------------------------------------------------------------------------
// Monde
// ---------------------------------------------------------------------------
const world = {
  format: 'kingdom-world@1',
  id: 'royaume-exploration',
  name: 'Le Royaume — exploration',
  description: 'Monde ouvert en continu : un village prédéfini à développer depuis la Place, quatre sorties améliorables vers quatre régions et leurs points de collecte, et des expéditions qui font naître le monde au-delà de la carte.',
  settings: {
    bag: { capacity: 60 }, maxActiveJobs: 1, maxActivities: 1, hideAboveLevel: true, voiceVolume: beta.settings.voiceVolume ?? 0.6, ambienceVolume: 0.09, timezone: 'Europe/Paris' },
  // Ce qui vient de la bêta l'emporte ; on ajoute ce qui n'existe que dans l'exploration.
  stats: [...beta.stats, ...stats.filter((x) => !beta.stats.some((y) => y.id === x.id))],
  items: [...beta.items, ...items.filter((x) => !beta.items.some((y) => y.id === x.id))],
  modifiers: beta.modifiers,
  jobs: [...beta.jobs, ...jobs.filter((x) => !beta.jobs.some((y) => y.id === x.id))],
  variables: betaVariables,
  newPlayer: { items: { ...(beta.newPlayer?.items ?? {}), pain: 2 } },
  characters: betaCharacters,
  quests,
  onboarding: {
    enabled: true,
    channelName: '📜・serment',
    title: '📜 Le serment du Royaume',
    text: 'Voyageur, avant d’entrer dans le Royaume, jure :\n\n• de respecter les habitants, leurs biens et leurs écrits ;\n• de ne pas tricher ni profiter des failles du monde ;\n• d’écrire dans le Livre du village des indications honnêtes ;\n• de prêter la main aux chantiers du Royaume.\n\nEn cliquant ci-dessous, tu deviens habitant.',
    button: 'Je le jure',
    buttonEmoji: '✋',
    roleName: '🛡️ Habitant du Royaume',
    confirmation: '✋ **Serment prêté !** Rejoins le salon vocal de la **Place du village**, puis 🧭 **Explorer** : le Royaume ne demande qu’à grandir.',
    actions: [stat('ecus', 50), give('pain', 3)],
  },
  knowledge,
  // Économie de la Couronne (Louis, 4 décembre) : la Couronne est la banque. Elle frappe chaque jour selon les
  // habitants actifs, avec le métal du coffre de la Monnaie ; sa presse casse parfois (les habitants la réparent).
  // Elle paie les dépenses des lieux sans propriétaire et encaisse leurs ventes, les impôts et les titres.
  economy: {
    currency: 'ecus',
    startTreasury: 5000,
    mintPerActive: 100,
    crownPays: true,
    wealthTax: { above: 5000, percent: 2 },
    upkeepPercentPerLevel: 50,
    mint: {
      building: 'place',
      inventory: 'coffre',
      // Chaque métal vaut plus ou moins à la frappe (Louis, 4 décembre) ; le métal courant part en premier,
      // l'or et l'argent restent en réserve tant qu'il en reste.
      recipes: [
        { inputs: { minerai_cuivre: 1 }, coins: 6 },
        { inputs: { minerai_etain: 1 }, coins: 6 },
        { inputs: { minerai: 1 }, coins: 8 },
        { inputs: { lingot_bronze: 1 }, coins: 50 },
        { inputs: { lingot: 1 }, coins: 60 },
        { inputs: { minerai_argent: 1 }, coins: 20 },
        { inputs: { lingot_argent: 1 }, coins: 140 },
        { inputs: { minerai_or: 1 }, coins: 40 },
        { inputs: { lingot_or: 1 }, coins: 300 },
      ],
      breakChance: 0.08,
      repair: { planche: 20, buche: 30, lingot: 5 },
      repairRewards: [stat('ecus', 3), xp(2)],
    },
  },
  // Gazette du Royaume (Louis, 4 décembre) : chaque soir dans le salon « la-gazette-du-royaume », créé automatiquement.
  gazette: {
    hour: 19,
    minute: 30,
    intro: '*Oyez, oyez, habitants du Royaume ! Voici ce qui s’est dit et fait en ce {date}.*',
    outro: '-# La gazette paraît chaque soir à 19 h 30. Vos exploits feront peut-être la une de demain !',
    channel: 'la-gazette-du-royaume',
  },
  map: { width: W, height: H, seed: 2026, origin: ORIGIN, movement: 'marche', deliverRewards: [stat('ecus', 1), xp(1)], reserve: { building: 'place', inventory: 'reserve' }, travelSecPerTile: 30, viewRadius: 4, nearRadius: 1, book: { maxEntries: 500 }, zones, zoneBorder: 'fourres', terrains, tiles, passages, plans, spots, wild, village: 'village', exits },
  buildings: [place, ...gates, ...hubs, camp, carriere, scierie, charpentier, tannerie, tailleur, moulin, port, ...betaBuildings].map(withAudio),
};

// Déplacements par salon vocal (Louis, 6 décembre, après-midi). Plus de déplacement par menus : le joueur est là
// où il est en vocal. Depuis une porte, on voit les salons du village et ceux des lieux naturels de sa région ; on
// peut « voyager » vers le salon d'expédition de cette direction, caché tant qu'on n'y est pas.
{
  world.map.navigation = 'salons';
  // La récompense d'une quête se récupère dans « Mon inventaire », avec ce qu'elle a rapporté (Louis, 6 décembre au soir).
  world.quests.claimInInventory = true;
  const place = (sp) => `lieu-${sp.id}`;
  const ZONE_OF = (x, y) => zones.find((z) => z.id !== 'village' && z.areas.some((a) => x >= a.x && y >= a.y && x < a.x + a.w && y < a.y + a.h))?.id;
  // Un salon par point de collecte placé à la main (les points cachés n'apparaissent qu'une fois découverts).
  for (const sp of spots) {
    const terrain = terrainOfKind(sp.kind);
    world.buildings.push(naturalPlace(place(sp), sp.name, sp.emoji ?? '📍', sp.description ?? sp.name, terrain));
    world.map.tiles = world.map.tiles.filter((t) => !(t.x === sp.x && t.y === sp.y));
    world.map.tiles.push({ x: sp.x, y: sp.y, terrain, name: sp.name, building: place(sp) });
  }
  // Le vieux gué (Région Sud) : un lieu naturel sans récolte, où bâtir le pont.
  world.buildings.push(naturalPlace('lieu-vieux-gue', 'Le vieux gué', '🌉', 'La rivière y est large et peu profonde : on pourrait y jeter un pont.', 'berge'));
  world.map.tiles = world.map.tiles.filter((t) => !(t.x === 8 && t.y === 18));
  world.map.tiles.push({ x: 8, y: 18, terrain: 'berge', name: 'Le vieux gué', building: 'lieu-vieux-gue' });
  const regionPlaces = (z) => [...spots.filter((sp) => ZONE_OF(sp.x, sp.y) === z).map(place), ...(z === 'sud' ? ['lieu-vieux-gue', 'pont'] : [])];
  const GATE = { nord: 'sortie-nord', sud: 'sortie-sud', est: 'sortie-est', ouest: 'sortie-ouest' };
  const HUB = { nord: 'refuge', sud: 'ponton', est: 'cabane', ouest: 'camp-oree' };
  const TRAVEL = { nord: ['Voyager vers les montagnes', '🏔️'], sud: ['Voyager vers la mer', '⛵'], est: ['Voyager vers les collines lointaines', '🏜️'], ouest: ['Voyager vers les grandes forêts', '🌲'] };
  const VILLAGE_IDS = ['place', 'taverne', 'forge', 'scierie', 'charpentier', 'tannerie', 'tailleur', 'eglise', 'moulin', ...Object.values(GATE)];
  const by = (id) => world.buildings.find((b) => b.id === id);
  // Au village, on voit tout le village et ses quatre portes.
  for (const id of VILLAGE_IDS) if (by(id)) by(id).links = VILLAGE_IDS.filter((x) => x !== id);
  for (const [z, gate] of Object.entries(GATE)) {
    const g = by(gate);
    g.links = [...VILLAGE_IDS.filter((x) => x !== gate), ...regionPlaces(z)];
    g.travel = [{ to: HUB[z], label: TRAVEL[z][0], emoji: TRAVEL[z][1] }];
    // Les lieux de la région voient leur porte et leurs voisins.
    for (const id of regionPlaces(z)) if (by(id)) by(id).links = [gate, ...regionPlaces(z).filter((x) => x !== id)];
    by(HUB[z]).links = [gate];
  }
  // Expéditions (Louis, 6 décembre au soir : « une ou deux par région, pour valider le concept »). Chacune a un but
  // (un lieu à atteindre au-delà de la carte : la marche indique sa direction), des rencontres en chemin, et ses
  // conditions de départ : niveau du joueur, vivres emportés, parfois une arme ou une corde.
  const VIVRES = ['pain', 'soupe', 'poisson', 'baies', 'champignon', 'pain_emballe', 'gamelle_soupe', 'gamelle_ragout'].filter((i) => world.items.some((x) => x.id === i));
  const arme = { type: 'equipment', slot: 'arme' };
  const enc = (id, name, emoji, chance, text, actions, o = {}) => ({ id, name, emoji, chance, text, actions, ...o });
  const exp = (dir, id, name, emoji, description, objective, start, destination, o = {}) => ({
    id,
    name,
    emoji,
    description,
    objective,
    from: HUB[dir],
    start,
    destination,
    costs: [energy(o.energy ?? 10)],
    provisions: { items: VIVRES, qty: o.vivres ?? 2 },
    ...(o.level ? { minLevel: o.level } : {}),
    ...(o.arme || o.equipment?.length ? { equipment: [...(o.arme ? ['arme'] : []), ...(o.equipment ?? [])] } : {}),
    ...(o.items ? { items: o.items } : {}),
    encounters: o.encounters ?? [],
  });
  const shared = (x) => {
    // Le but d'une expédition : XP et écus pour chacun (la première fois) ; les objets, dans une réserve commune.
    const d = x.destination;
    d.stock = [...(d.stock ?? []), ...(d.actions ?? []).filter((a) => a.type === 'item.give').map((a) => loot(a.item, 100, a.qty, a.qty)), ...(d.loot ?? [])];
    d.actions = (d.actions ?? []).filter((a) => a.type !== 'item.give');
    delete d.loot;
    return x;
  };
  world.map.expeditions = [
    // ── Nord ──
    exp('nord', 'nord-campement', 'Le campement des mineurs', '⛺', 'Au-delà des collines, les anciens mineurs avaient un camp. Personne n’y est retourné depuis l’hiver noir.', 'Retrouver le campement abandonné des mineurs, quelque part au nord.', { x: 10, y: -1 },
      { x: 13, y: -9, name: 'Le campement des mineurs', emoji: '⛺', text: 'Des tentes déchirées, un foyer froid, et sous une bâche, les outils des mineurs.', actions: [xp(40), give('minerai', 6), give('torche', 2)], loot: [loot('pioche', 35, 1), loot('carte_tresor', 30, 1), loot('minerai_cuivre', 60, 2, 4), loot(planItem('forge'), 40, 1)] },
      { vivres: 2, encounters: [
        enc('chevres', 'Des chèvres sauvages', '🐐', 18, 'Un troupeau détale sur les rochers ; l’une d’elles s’est blessée. Tu rapportes de la viande et sa peau.', [give('viande', 1), give('peau', 1)]),
        enc('prospecteur', 'Un vieux prospecteur', '🧔', 14, '« Le camp ? Plus au nord. Tiens, tu en auras besoin. » Il te tend une torche.', [give('torche', 1)]),
        enc('eboulis', 'Un éboulis', '🪨', 14, 'Des pierres dévalent la pente : tu t’abrites de justesse.', [energy(8)]),
      ] }),
    exp('nord', 'nord-crocs', 'Le filon des Crocs', '🏔️', 'Tout là-haut, entre les pics qu’on appelle les Crocs, brille un filon que personne n’a jamais exploité.', 'Atteindre le filon des Crocs, loin au nord, dans les montagnes.', { x: 8, y: -3 },
      { x: 6, y: -22, name: 'Le filon des Crocs', emoji: '💎', text: 'La roche scintille sous le givre : argent, or, et une gemme grosse comme un œuf.', actions: [xp(120), give('minerai_argent', 3), give('minerai_or', 1)], loot: [loot('gemme', 60, 1), loot('diamant', 10, 1)] },
      { level: 3, arme: true, vivres: 5, energy: 20, items: { torche: 1 }, encounters: [
        enc('loups', 'Une meute de loups', '🐺', 30, 'Les loups encerclent ton campement ; ton arme au poing, tu les repousses. Leur chef s’enfuit en boitant.', [xp(15), give('viande', 2), give('peau', 2)], { when: arme, otherwise: { text: 'Sans arme, tu fuis à toutes jambes et laisses ton sac s’ouvrir dans la neige.', actions: [energy(20)] } }),
        enc('blizzard', 'Un blizzard', '🌨️', 18, 'Le vent glacé hurle, mais ta cape te protège : tu passes sans t’arrêter.', [], { when: { type: 'equipment', slot: 'dos' }, otherwise: { text: 'Le vent te plaque contre la roche ; tu attends qu’il passe, transi. Une cape de voyage t’aurait protégé.', actions: [energy(12)] } }),
      ] }),
    // ── Sud ──
    exp('sud', 'sud-epave', 'L’épave de la crique', '⚓', 'Les pêcheurs parlent d’un navire échoué dans une crique, au sud de la côte. Sa cale serait encore pleine.', 'Trouver l’épave échouée, au sud, le long de la côte.', { x: 6, y: 22 },
      { x: 3, y: 28, name: 'L’épave de la crique', emoji: '🚢', text: 'La coque éventrée gît sur le sable. Dans la cale : des cordages, du bois, une bourse oubliée.', actions: [xp(40), give('corde', 2), give('planche', 10), stat('ecus', 30)], loot: [loot('carte_tresor', 40, 1), loot('bouteille_vin', 50, 1, 2), loot(planItem('port'), 45, 1)] },
      { vivres: 2, encounters: [
        enc('pecheur', 'Un pêcheur solitaire', '🎣', 18, '« L’épave ? Suis la côte vers le sud. » Il partage sa pêche avec toi.', [give('poisson', 2)]),
        enc('maree', 'La marée monte', '🌊', 15, 'Les vagues te coupent la route ; tu fais un long détour par les rochers.', [energy(8)]),
      ] }),
    exp('sud', 'sud-marais', 'Les marais salants', '🐸', 'Au sud-est, une étendue d’eau et de roseaux où l’on se perd vite. Les herboristes y paient cher ce qu’on rapporte.', 'Traverser les marais jusqu’à la cabane des sauniers, loin au sud.', { x: 10, y: 21 },
      { x: 14, y: 31, name: 'La cabane des sauniers', emoji: '🛖', text: 'Une cabane sur pilotis, abandonnée. Des herbes séchées pendent au plafond, des nasses pleines dans l’eau.', actions: [xp(70), give('herbes', 6), give('ecrevisses', 4)], loot: [loot('anguille', 70, 1, 2), loot('gemme', 15, 1), loot(planItem('pont'), 40, 1), loot(planItem('port'), 25, 1)] },
      { level: 2, vivres: 4, items: { corde: 1 }, encounters: [
        enc('sangsues', 'Des sangsues', '🩸', 20, 'Tu traverses l’eau boueuse : tes bottes de cuir te protègent des sangsues.', [], { when: { type: 'equipment', slot: 'pieds' }, otherwise: { text: 'Tu sors de l’eau couvert de sangsues. Beurk. Des bottes t’auraient protégé.', actions: [energy(10)] } }),
        enc('feu-follet', 'Un feu follet', '✨', 12, 'Une lueur danse sur l’eau ; tu la suis… et trouves un éclat brillant dans la vase.', [give('eclat', 1)]),
      ] }),
    // ── Est ──
    exp('est', 'est-caravane', 'La caravane perdue', '🐪', 'Une caravane de marchands n’est jamais arrivée au village. Sa dernière halte était à l’est, dans les collines.', 'Retrouver la caravane perdue, à l’est, au-delà des collines.', { x: 22, y: 10 },
      { x: 31, y: 12, name: 'La caravane perdue', emoji: '🐪', text: 'Les chariots sont renversés, les bêtes envolées. Mais les caisses d’épices sont intactes.', actions: [xp(50), give('epices', 4), stat('ecus', 40)], loot: [loot('banniere', 30, 1), loot('carte_tresor', 25, 1), loot(planItem('taverne'), 40, 1)] },
      { vivres: 3, encounters: [
        enc('marchand', 'Un marchand ambulant', '🧳', 16, 'Il a vu la caravane passer, il y a des semaines. Il t’offre une gourde d’eau.', [give('gourde_eau', 1)]),
        enc('poussiere', 'Une tempête de poussière', '🌪️', 16, 'Le sable te fouette le visage ; tu avances à l’aveugle.', [energy(10)]),
      ] }),
    exp('est', 'est-fort', 'L’ancien fort', '🏰', 'Sur un plateau aride, un fort plus vieux que le Royaume. Des pillards s’y abriteraient.', 'Atteindre l’ancien fort, loin à l’est, sur les plateaux.', { x: 23, y: 8 },
      { x: 38, y: 9, name: 'L’ancien fort', emoji: '🏰', text: 'Les murs tiennent encore. Dans la salle d’armes : des lingots, et un parchemin roulé dans un étui de cuir.', actions: [xp(90), give('lingot', 4)], loot: [loot('parchemin-plan-eglise', 25, 1), loot('gemme', 40, 1), loot('epee_courte', 20, 1)] },
      { level: 2, arme: true, vivres: 4, energy: 15, encounters: [
        enc('pillards', 'Des pillards', '🗡️', 30, 'Trois pillards te barrent la route ; ton arme les fait reculer, et l’un d’eux lâche sa bourse en fuyant.', [xp(15), stat('ecus', 15)], { when: arme, otherwise: { text: 'Sans arme, tu leur abandonnes ta bourse.', actions: [stat('ecus', -20)] } }),
        enc('source', 'Une source', '💧', 15, 'Une source fraîche au pied d’un rocher : tu remplis ta gourde et reprends des forces.', [energy(-10)]),
      ] }),
    // ── Ouest ──
    exp('ouest', 'ouest-chene', 'Le chêne millénaire', '🌳', 'Au cœur des grandes forêts se dresse, dit-on, un chêne si vieux que le Royaume est né à son ombre.', 'Trouver le chêne millénaire, à l’ouest, au cœur des forêts.', { x: -1, y: 10 },
      { x: -5, y: 12, name: 'Le chêne millénaire', emoji: '🌳', text: 'Un tronc que dix hommes n’entoureraient pas. Le vent a abattu ses plus hautes branches : du chêne superbe.', actions: [xp(40), give('buche_chene', 10), give('bois_noble', 4)], loot: [loot('miel', 60, 1, 2), loot('plume', 50, 2, 4), loot(planItem('moulin'), 40, 1)] },
      { vivres: 2, encounters: [
        enc('biche', 'Une biche', '🦌', 16, 'Une biche boiteuse se laisse approcher, puis s’écroule. Tu rapportes de la viande et sa peau.', [give('viande', 1), give('peau', 1)]),
        enc('ruche', 'Une ruche sauvage', '🐝', 14, 'Tu voles un rayon de miel… et quelques piqûres.', [give('miel', 1), energy(5)]),
      ] }),
    exp('ouest', 'ouest-taniere', 'La tanière du grand loup', '🐺', 'Un loup énorme décime les troupeaux de l’Ouest. Les bûcherons disent qu’il a sa tanière loin dans les bois.', 'Trouver la tanière du grand loup, au fond des bois, à l’ouest.', { x: -1, y: 8 },
      { x: -9, y: 8, name: 'La tanière du grand loup', emoji: '🐺', text: 'Des os partout, et au fond, le trésor que le loup a accumulé : des bourses arrachées aux voyageurs.', actions: [xp(120), give('viande', 6), stat('ecus', 60)], loot: [loot('gemme', 50, 1), loot('carte_tresor', 30, 1)] },
      { level: 3, arme: true, vivres: 5, energy: 20, encounters: [
        enc('grand-loup', 'Le grand loup', '🐺', 35, 'Il bondit des fourrés ; tu lui fais face, arme levée, et il recule en grondant vers sa tanière.', [xp(20)], { when: arme, otherwise: { text: 'Il te renverse et te poursuit longtemps dans les bois.', actions: [energy(25)] } }),
        enc('brume', 'La brume', '🌫️', 15, 'Une brume épaisse tombe sur la forêt ; tu tournes en rond un moment.', [energy(8)]),
      ] }),
  ];
  world.map.expeditions.forEach(shared);
  // Une petite cinquantaine d'expéditions (Louis, 7 décembre) : les autres, sur les emplacements calculés par
  // royaume-sites.ts (cases atteignables à pied au-delà de chaque porte).
  const SITES = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'royaume-sites.json'), 'utf8'));
  world.map.expeditions.push(...moreExpeditions(SITES, world.map.expeditions.map((x) => x.destination), { exp, give, xp, stat, energy, loot }).map(shared));
}

// Métiers (Louis, 6 décembre) : la montée était bien trop rapide (Attila, bûcheron niveau maximum en 3 h de jeu).
// Désormais jusqu'au niveau 20, et chaque niveau coûte 20 % d'XP de plus que le précédent : 1 200 XP pour le
// niveau 2, 2 640 au total pour le 3, ~6 400 pour le 5, ~25 000 pour le 10, ~185 000 pour le 20. Les bonus des
// niveaux seront réglés plus tard en conséquence.
world.jobs = world.jobs.map((j) => ({ ...j, xpPerLevel: 1200, xpGrowth: 1.2, maxLevel: 20 }));

// Matières des sacs et vêtements : lin et laine à la ferme, peaux à la maison forestière.
{
  const acts = (b, m) => world.buildings.find((x) => x.id === b)?.modules.find((y) => y.id === m)?.activities;
  acts('ferme', 'champs')?.push(activity('lin', 'Récolter le lin', '🌱', { duration: 120, costs: [energy(5)], job: 'fermier', jobXp: 5, actions: [give('lin', 4)], label: '4 lins', description: 'Pour le fil et la toile du tailleur' }));
  acts('ferme', 'basse-cour')?.push(activity('tonte', 'Tondre les moutons', '🐑', { duration: 120, costs: [energy(5)], job: 'fermier', jobXp: 5, actions: [give('laine', 4)], label: '4 laines', description: 'Pour le drap du tailleur' }));
  acts('foret', 'sombre')?.push(activity('collets', 'Poser des collets', '🪤', { duration: 150, costs: [energy(5)], job: 'bucheron', jobXp: 5, results: [{ weight: 70, label: '2 peaux et de la viande', actions: [give('peau', 2), give('viande', 1)] }, { weight: 30, label: 'une peau', actions: [give('peau', 1)] }], description: 'Des peaux pour la tannerie' }));
}

// Marche pas à pas (Louis, 5 décembre) : traverser la carte doit prendre du temps. Une case de plaine se traverse
// en 2 pas, une colline en 3, une forêt ou un marais en 4 ; chaque pas dure 6 à 9 s selon le terrain.
// La fouille dure 20 s, sur place.
const MARCHE = { plaine: [2, 6], prairie: [2, 6], berge: [2, 6], ruines: [2, 6], gue: [2, 8], colline: [3, 8], foret: [4, 8], marais: [4, 9] };
world.map.stepSec = 6;
for (const t of world.map.terrains) {
  const [steps, sec] = MARCHE[t.id] ?? [];
  if (steps) Object.assign(t, { steps, stepSec: sec });
  if (t.investigate) t.investigate.durationSec = 20;
}

// Récoltes sans délai entre deux (Louis, 7 décembre : attendre 20 s de récolte puis encore 20 s, c'était trop). On
// récolte, puis on peut recommencer tout de suite ; la fouille d'une case en expédition garde son délai.
for (const s of [...world.map.spots, ...world.map.wild.spots]) if (s.gather) s.gather.cooldownSec = 0;

// Au moins 500 quêtes (Louis, 7 décembre), tirées de ce que le monde contient : de quoi faire vivre le jeu en
// attendant les quêtes de lore.
world.quests.quests.push(...moreQuests(world, world.quests.quests));

if (RAPIDE) {
  // Trajet : 5 s par case ; exploration : 15 s, donc 20 s pour une case voisine. Fouille, délai et travaux : 20 s.
  world.map.travelSecPerTile = 5;
  for (const t of world.map.terrains) {
    if (t.exploreSec !== undefined) t.exploreSec = 15;
    if (t.investigate) Object.assign(t.investigate, { durationSec: 20, cooldownSec: 20 });
  }
  // Travaux, recettes et productions de tous les lieux (y compris ceux de la bêta).
  const fast = (o) => {
    if (Array.isArray(o)) return o.forEach(fast);
    if (!o || typeof o !== 'object') return;
    for (const k of ['durationSec', 'cooldownSec']) if (typeof o[k] === 'number' && o[k] > 20) o[k] = 20;
    Object.values(o).forEach(fast);
  };
  for (const b of world.buildings) fast(b.modules);
  fast(world.map.spots);
  fast(world.map.wild.spots);
  world.description += ' (Mode test rapide : environ 20 secondes pour chaque action.)';
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(world, null, 2) + '\n');
console.log(`Monde écrit : ${out} (${world.buildings.length} bâtiments, carte ${W}×${H}, ${terrains.length} terrains, ${quests.quests.length} quêtes)`);
