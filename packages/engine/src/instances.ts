/**
 * Instances de bâtiments (refonte du monde, décembre 2026).
 *
 * Un bâtiment « reproductible » (`BuildingDef.repeatable`) est un **modèle** : il n'existe jamais lui-même. Chaque
 * chantier achevé d'après son plan crée une **instance** indépendante, avec son identifiant (`modèle~n`), son nom,
 * son emplacement et, s'il y en a un, son point de collecte. Tout l'état du moteur étant rangé par identifiant de
 * bâtiment (réserves, niveaux, propriétaires, commandes…), chaque instance a naturellement le sien.
 *
 * Le monde publié ne contient que les modèles. Le moteur « matérialise » les instances : il ajoute à sa copie du
 * monde une définition par instance (copie du modèle), si bien que le bot, les écrans et tous les modules les
 * traitent comme des bâtiments ordinaires (salons, ambiances, propriété…).
 */
import type { BuildingDef, Id, WorldDef } from './model.ts';
import type { WorldState } from './state.ts';

/** Modèle d'une instance (ou undefined pour un bâtiment ordinaire). */
export function templateOf(state: WorldState, buildingId: Id): Id | undefined {
  return state.map?.instances?.[buildingId]?.template;
}

/** Le bâtiment est un modèle reproductible (il n'a pas de salon : seules ses instances en ont). */
export const isTemplate = (world: WorldDef, buildingId: Id) => !!world.buildings.find((b) => b.id === buildingId)?.repeatable;

/** Instances construites d'un modèle, de la plus ancienne à la plus récente. */
export function instancesOf(state: WorldState, template: Id): Id[] {
  return Object.entries(state.map?.instances ?? {})
    .filter(([, i]) => i.template === template)
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id]) => id);
}

/** Identifiant d'une nouvelle instance : `modèle~n` (n croissant, jamais réutilisé). */
export function newInstanceId(state: WorldState, template: Id): Id {
  const ws = (state.map ??= {});
  ws.instanceSeq = (ws.instanceSeq ?? 0) + 1;
  let id = `${template}~${ws.instanceSeq}`;
  while (ws.instances?.[id] || ws.built?.[id]) id = `${template}~${++ws.instanceSeq}`;
  return id;
}

/**
 * Anciennes copies écrites dans le contenu (« camp-foret »…) devenues orphelines quand le modèle est passé
 * reproductible : elles deviennent des instances, sans changer d'identifiant (leur réserve, leur propriétaire et
 * leurs salons sont conservés).
 */
export function adoptLegacy(world: WorldDef, state: WorldState): void {
  const built = state.map?.built;
  if (!built) return;
  const templates = world.buildings.filter((b) => b.repeatable);
  for (const id of Object.keys(built)) {
    if (state.map!.instances?.[id] || world.buildings.some((b) => b.id === id && !b.repeatable)) continue;
    const t = templates.find((b) => id === b.id || id.startsWith(`${b.id}-`) || id.startsWith(`${b.id}~`));
    if (!t) continue;
    if (id === t.id) {
      // Le modèle lui-même avait été construit (avant qu'il soit reproductible) : il devient sa première instance.
      const nid = newInstanceId(state, t.id);
      built[nid] = built[id]!;
      delete built[id];
      renameKeys(state, id, nid);
      (state.map!.instances ??= {})[nid] = { template: t.id, name: t.name, at: built[nid]!.at, by: built[nid]!.by };
      continue;
    }
    (state.map!.instances ??= {})[id] = { template: t.id, name: t.name, at: built[id]!.at, by: built[id]!.by };
  }
}

/** Un bâtiment ordinaire devenu instance : son état (réserves, niveau, propriétaire…) suit le nouvel identifiant. */
function renameKeys(state: WorldState, from: Id, to: Id) {
  const prefix = `${from}/`;
  for (const rec of [state.inventories, state.objectives, state.stations, state.contracts ?? {}, state.ads ?? {}] as Record<string, unknown>[]) {
    for (const k of Object.keys(rec)) if (k.startsWith(prefix)) ((rec[`${to}/${k.slice(prefix.length)}`] = rec[k]), delete rec[k]);
  }
  for (const rec of [state.lords ?? {}, state.crown ?? {}, state.levels ?? {}, state.upgrades ?? {}] as Record<string, unknown>[]) if (from in rec) ((rec[to] = rec[from]), delete rec[from]);
}

/** Définition d'une instance : copie du modèle, avec son identifiant et son nom. */
export function instanceDef(template: BuildingDef, id: Id, name: string, spot?: string): BuildingDef {
  const def = structuredClone(template);
  def.id = id;
  def.name = name;
  delete def.repeatable;
  def.instanceOf = template.id;
  if (spot) def.spot = spot;
  return def;
}

/**
 * Monde « matérialisé » : le monde publié, plus une définition par instance construite. Les définitions déjà
 * créées sont réutilisées (`cache`) pour ne pas recopier les modèles à chaque transaction.
 */
export function materialize(base: WorldDef, state: WorldState, cache: Map<Id, BuildingDef>): WorldDef {
  const inst = state.map?.instances;
  if (!inst || !Object.keys(inst).length) return base;
  const extra: BuildingDef[] = [];
  for (const [id, i] of Object.entries(inst)) {
    const t = base.buildings.find((b) => b.id === i.template);
    if (!t || base.buildings.some((b) => b.id === id)) continue;
    let def = cache.get(id);
    if (!def || def.name !== i.name || def.instanceOf !== t.id || def.spot !== i.spot) {
      def = instanceDef(t, id, i.name, i.spot);
      cache.set(id, def);
    }
    extra.push(def);
  }
  return extra.length ? { ...base, buildings: [...base.buildings, ...extra] } : base;
}

/** Signature des instances (pour savoir s'il faut rematérialiser après une transaction). */
export function instancesKey(state: WorldState): string {
  const inst = state.map?.instances;
  return inst ? Object.entries(inst).map(([id, i]) => `${id}=${i.template}|${i.name}|${i.spot ?? ''}`).join(';') : '';
}
