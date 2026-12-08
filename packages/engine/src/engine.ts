/**
 * Moteur d'exécution. Pur et synchrone : aucune dépendance à Discord, au réseau ou au disque.
 * Le même code tourne dans le bot et dans l'émulateur du Studio.
 *
 * Atomicité : chaque interaction travaille sur une copie de l'état, validée seulement si
 * toutes les actions réussissent. Comme les méthodes sont synchrones, deux interactions
 * ne peuvent jamais s'entrelacer.
 */
import type { Action, Block, ButtonDef, CharacterDef, Id, Rule, ScreenDef, SoundCase, WorldDef, BuildingDef } from './model.ts';
import type { RButton, RContainer, RenderedMessage, RTopLevel } from './components.ts';
import { DISCORD_LIMITS, countComponents, sanitizeRendered } from './components.ts';
import { createInitialState, newPlayer, syncStructure, type SessionState, type WorldState } from './state.ts';
import { adoptLegacy, instancesKey, instancesOf, isTemplate, materialize } from './instances.ts';
import { bindWild } from './wild.ts';
import { arriveAt, originBuilding, placeOf } from './places.ts';
import { type Ctx, type EngineEvent, RuleError, applyAction, describeChanges, evaluate, pickText, driftStats } from './rules.ts';
import { handleWidget, renderWidget, text, type WidgetEnv } from './widgets.ts';
import { DEFAULT_TZ, describeSchedule, nextRun, rollWeather } from './clock.ts';
import { adminQuest, checkRoyal, dropExpiredQuest, questVisit } from './quests.ts';
import { expireDiceDuels, incomingDiceDuel, rollingDiceDuel } from './diceduel.ts';
import { expireTrades, incomingTrade } from './trade.ts';
import { finishBuilding, repairPositions, zoneAt as zoneAtMap, buildingZone, isProximityBuilding, isUnbuilt, nearBuildings, placePlayer, playerZone, settleWalk, zoneDenied, type ModalRequest } from './map.ts';
import { expireDuels } from './combat.ts';
import { isOpen, postContract, tickContracts } from './contracts.ts';
import { tickAds } from './ads.ts';
import { tickLords } from './lords.ts';
import { composeGazette, gazetteNews, tickGazette } from './gazette.ts';
import { DECREES, type DecreeKey, decree, domains, hasDecree, rate } from './crown.ts';
import { breakPress, crownIn, crownOut, mintCapacity, mintCoins, moneySupply, pressBroken, tickEconomy } from './economy.ts';
import type { ContractState } from './state.ts';
import type { EventDef } from './model.ts';
import type { EventRunState } from './state.ts';

export type EventCommand = 'start' | 'stop' | 'pause' | 'resume' | 'restart';

export interface LiveStatus {
  timezone: string;
  now: number;
  weather: null | { variable: string; value: string; label: string; since: number; until: number; auto: boolean };
  events: {
    id: string;
    name: string;
    emoji: string;
    description: string;
    schedule: string;
    manual: boolean;
    status: EventRunState['status'];
    auto: boolean;
    elapsedMs: number;
    durationMs: number;
    startedAt: number | null;
    nextRunAt: number | null;
    runs: number;
    stepsDone: number;
    steps: { name: string; afterMinutes: number }[];
    lastError: string | null;
  }[];
}

export interface EngineOptions {
  now?: () => number;
  random?: () => number;
  newId?: () => string;
}

export interface InteractionResult {
  ok: boolean;
  /** Message de retour affiché au joueur (succès ou refus), utile pour le journal d'activité. */
  notice?: string;
  /** Effets externes déclenchés (audio…). */
  events?: EngineEvent[];
  /** Message destiné uniquement à l'auteur du clic (interface d'un autre joueur, session expirée…). */
  private?: string;
  message?: RenderedMessage;
  /**
   * Fenêtre de saisie à ouvrir (Livre du village…). Le texte saisi revient par `interact(customId, valeurs des champs dans l'ordre)`.
   */
  modal?: { customId: string; title: string; fields: ModalRequest['fields'] };
}

export interface View {
  message: RenderedMessage;
  /** Instant (ms) auquel l'affichage changera de lui-même (minuteur), sinon null. */
  wakeAt: number | null;
}

const SEP = '|';

export class Engine {
  /** Corrections faites par le filet de sécurité Discord (les tests vérifient qu'il n'y en a aucune). */
  static discordFixes: string[] = [];
  /** Monde publié (les modèles), et monde matérialisé (avec une définition par instance construite). */
  private readonly base: WorldDef;
  private runtime: WorldDef;
  private readonly instanceDefs = new Map<Id, BuildingDef>();
  private instancesSig = '';
  private state: WorldState;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly newId: () => string;

  constructor(world: WorldDef, state?: WorldState, opts: EngineOptions = {}) {
    this.base = world;
    this.runtime = world;
    this.state = state ? structuredClone(state) : createInitialState(world);
    adoptLegacy(world, this.state);
    this.syncInstances();
    bindWild(world.map, this.state);
    repairPositions(world, this.state);
    syncStructure(this.world, this.state);
    for (const id of Object.keys(this.state.players)) if (isInternal(id)) delete this.state.players[id];
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.newId = opts.newId ?? (() => globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 10));
  }

  /** Le monde tel que le jeu le voit : celui publié, plus les instances des bâtiments reproductibles. */
  get world(): WorldDef {
    return this.runtime;
  }

  /** Rematérialise les instances si elles ont changé (après chaque transaction). */
  private syncInstances() {
    const sig = instancesKey(this.state);
    if (sig === this.instancesSig) return;
    this.instancesSig = sig;
    this.runtime = materialize(this.base, this.state, this.instanceDefs);
  }

  /** Copie sérialisable de l'état (à persister après chaque interaction). */
  snapshot(): WorldState {
    return structuredClone(this.state);
  }

  /** Révision : augmente à chaque modification validée (utile pour rafraîchir les autres interfaces). */
  get revision(): number {
    return this.state.revision;
  }

  get variables(): Readonly<Record<Id, string | number>> {
    return this.state.variables;
  }

  player(id: Id) {
    return this.state.players[id];
  }

  // -------------------------------------------------------------------------
  // Transactions
  // -------------------------------------------------------------------------

  /** Exécute fn sur une copie ; valide si aucune exception. */
  private transact<T>(fn: (draft: WorldState) => T): T {
    const draft = structuredClone(this.state);
    const result = fn(draft);
    // Les annonces publiques de toute transaction (Studio compris) deviennent des nouvelles de la gazette.
    const evs = Array.isArray(result) ? result : (result as { events?: unknown } | undefined)?.events;
    if (Array.isArray(evs)) gazetteNews(this.world, draft, evs as EngineEvent[], this.now());
    draft.revision += 1;
    this.state = draft;
    this.syncInstances();
    bindWild(this.base.map, this.state);
    return result;
  }

  private building(id: Id | undefined): BuildingDef {
    if (id === undefined) return this.world.buildings[0] ?? NO_BUILDING;
    const b = this.world.buildings.find((x) => x.id === id);
    if (!b) throw new Error(`Bâtiment inconnu : ${id}`);
    return b;
  }

  private screen(b: BuildingDef, id: Id): ScreenDef {
    return b.screens.find((s) => s.id === id) ?? b.screens.find((s) => s.id === b.homeScreen) ?? b.screens[0]!;
  }

  private ctx(draft: WorldState, session: SessionState): Ctx {
    // Les identités internes (« __ambience__ »…) servent seulement à évaluer des conditions : jamais de vrai joueur.
    const player = isInternal(session.player) ? newPlayer(this.world) : (draft.players[session.player] ??= newPlayer(this.world));
    return {
      world: this.world,
      state: draft,
      playerId: session.player,
      player,
      building: this.building(session.building),
      now: this.now(),
      changes: [],
      events: [],
      notes: [],
      random: this.random,
    };
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  /** Ouvre l'interface d'un bâtiment pour un joueur (un message Discord). */
  openSession(playerId: Id, buildingId: Id, name?: string): { sessionId: Id; view: View } {
    const b = this.building(buildingId);
    const sessionId = this.transact((draft) => {
      draft.players[playerId] ??= newPlayer(this.world);
      const id = this.newId();
      const session: SessionState = { id, player: playerId, building: b.id, screen: b.homeScreen, ui: {}, createdAt: this.now(), ...(name ? { name } : {}) };
      draft.sessions[id] = session;
      // Entrer dans un lieu fait avancer les quêtes « visiter ».
      const ctx = this.ctx(draft, session);
      dropExpiredQuest(ctx);
      questVisit(ctx, b.id);
      if (ctx.notes?.length) session.notice = ctx.notes.join('\n\n');
      return id;
    });
    return { sessionId, view: this.view(sessionId) };
  }

  closeSession(sessionId: Id): void {
    if (this.state.sessions[sessionId]) this.transact((d) => void delete d.sessions[sessionId]);
  }

  /** Joueur et bâtiment d'une interface ouverte. */
  session(sessionId: Id): { player: Id; building: Id } | undefined {
    const s = this.state.sessions[sessionId];
    return s ? { player: s.player, building: s.building } : undefined;
  }

  /** Ferme toutes les interfaces d'un joueur dans un bâtiment (sortie du salon vocal). Renvoie les sessions fermées. */
  closeSessionsOf(playerId: Id, buildingId?: Id): Id[] {
    const ids = Object.values(this.state.sessions)
      .filter((s) => s.player === playerId && (!buildingId || s.building === buildingId))
      .map((s) => s.id);
    if (ids.length) this.transact((d) => ids.forEach((id) => delete d.sessions[id]));
    return ids;
  }

  /**
   * Intervention d'administration / de test : applique des actions à un joueur, de façon atomique.
   * buildingId n'est nécessaire que pour les actions visant un inventaire de bâtiment.
   */
  adminApply(playerId: Id, buildingId: Id | undefined, actions: Action[]): string {
    return this.transact((draft) => {
      draft.players[playerId] ??= newPlayer(this.world);
      const ctx = this.ctx(draft, { id: '', player: playerId, building: buildingId ?? this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: 0 });
      // Intervention du Studio : le sac plein ne bloque pas.
      ctx.overflow = 'ignore';
      for (const a of actions) applyAction(ctx, a);
      return describeChanges(ctx);
    });
  }

  /** Zones fermées : refus d'accès à ce bâtiment pour ce joueur (il est dans une autre zone), sinon undefined. */
  accessDenied(playerId: Id, buildingId: Id): string | undefined {
    return zoneDenied(this.world, this.state, playerId, buildingId);
  }

  /**
   * Salons par région (déplacement « marche » avec zones) : la région d'un bâtiment (undefined : visible de tous)
   * et celle où se trouve un joueur. Le bot donne à chacun le rôle de sa région, qui seul montre ses salons.
   */
  regionChannels(): boolean {
    // Par salon vocal, la visibilité vient des lieux liés, pas d'un rôle de région.
    return this.world.map?.movement === 'marche' && !!this.world.map.zones?.length && this.world.map.navigation !== 'salons';
  }
  zoneOfBuilding(buildingId: Id): Id | undefined {
    return buildingZone(this.world, this.state, buildingId);
  }
  zoneOfPlayer(playerId: Id): Id | undefined {
    return playerZone(this.world, this.state, playerId);
  }
  /**
   * Déplacements par salon vocal : le bot signale qu'un joueur a rejoint le salon vocal d'un lieu. Il y est ; les
   * salons visibles d'ici lui sont ouverts (événement player.near). Sans effet hors de ce mode.
   */
  arrive(playerId: Id, buildingId: Id): EngineEvent[] {
    if (this.world.map?.navigation !== 'salons' || !this.state.players[playerId] || !this.world.buildings.some((b) => b.id === buildingId)) return [];
    if (this.state.players[playerId]!.map?.at === buildingId) return [];
    return this.transact((draft) => {
      const ctx = this.ctx(draft, { id: '__voice__', player: playerId, building: buildingId, screen: '', ui: {}, createdAt: this.now() } as SessionState);
      arriveAt(ctx, buildingId);
      this.nearCheck(draft, playerId, ctx.events);
      return ctx.events;
    });
  }

  /** Lieu où se trouve un joueur (déplacements par salon vocal). */
  placeOf(playerId: Id): Id | undefined {
    return placeOf(this.world, this.state, playerId);
  }

  /** Région d'une case (terres sauvages comprises : la région la plus proche). */
  zoneAt(x: number, y: number): Id | undefined {
    return this.world.map ? zoneAtMap(this.world.map, x, y)?.id : undefined;
  }

  /** Lieux « de près » (map.nearRadius) : ceux à portée d'un joueur, et si un lieu suit cette règle. */
  nearOf(playerId: Id): Id[] {
    return nearBuildings(this.world, this.state, playerId);
  }
  isProximity(buildingId: Id): boolean {
    return isProximityBuilding(this.world, this.state, buildingId);
  }

  /** Après un déplacement : si les lieux à portée ont changé, le noter et prévenir le bot (événement player.near). */
  private nearCheck(draft: WorldState, playerId: Id, events: EngineEvent[]) {
    if ((this.world.map?.nearRadius === undefined && this.world.map?.navigation !== 'salons') || !draft.players[playerId]) return;
    const now = nearBuildings(this.world, draft, playerId);
    const pm = (draft.players[playerId]!.map ??= { seen: [] });
    if (JSON.stringify(pm.near ?? []) === JSON.stringify(now)) return;
    pm.near = now;
    events.push({ type: 'player.near', player: playerId, buildings: now });
  }

  /** Bâtiment d'un plan de la carte pas encore construit : il n'a ni salons ni interface. */
  isUnbuilt(buildingId: Id): boolean {
    return isUnbuilt(this.world, this.state, buildingId);
  }

  /** Studio : retirer une page du Livre du village. */
  adminBookRemove(entryId: Id): string {
    return this.transact((draft) => {
      const book = draft.map?.book ?? [];
      const i = book.findIndex((e) => e.id === entryId);
      if (i < 0) throw new RuleError('Entrée introuvable.');
      const [e] = book.splice(i, 1);
      return `Page retirée du Livre : ${e!.title} (${e!.authorName})`;
    });
  }

  /** Studio : révéler une case (et ses voisines si `radius`) à un joueur. */
  adminReveal(playerId: Id, x: number, y: number, radius = 0): string {
    return this.transact((draft) => {
      const m = this.world.map;
      if (!m) throw new RuleError('Aucune carte.');
      const p = (draft.players[playerId] ??= newPlayer(this.world));
      const pm = (p.map ??= { seen: [] });
      let n = 0;
      for (let dx = -radius; dx <= radius; dx++)
        for (let dy = -radius; dy <= radius; dy++) {
          const nx = x + dx;
          const ny = y + dy;
          const k = `${nx},${ny}`;
          if (nx < 0 || ny < 0 || nx >= m.width || ny >= m.height || pm.seen.includes(k)) continue;
          pm.seen.push(k);
          n++;
        }
      return `${n} case(s) révélée(s)`;
    });
  }

  /** Studio : fixer le niveau d'un bâtiment (le chantier d'amélioration en cours repart de zéro). */
  adminLevel(buildingId: Id, level: number): { summary: string; events: EngineEvent[] } {
    const b = this.world.buildings.find((x) => x.id === buildingId);
    if (!b) throw new RuleError('Bâtiment inconnu.');
    const max = (b.levels?.length ?? 0) + 1;
    if (!Number.isInteger(level) || level < 1 || level > max) throw new RuleError(`Niveau de 1 à ${max}.`);
    return this.transact((draft) => {
      (draft.levels ??= {})[b.id] = level;
      if (level === 1) delete draft.levels[b.id];
      delete draft.upgrades?.[b.id];
      const ctx = this.worldCtx(draft);
      if (this.world.quests?.royal?.length) checkRoyal(ctx);
      return { summary: `${b.name} : niveau ${level}`, events: ctx.events };
    });
  }

  /** Studio (secours) : replacer un joueur sur une case. Événement player.zone s'il change de région. */
  adminPlace(playerId: Id, x: number, y: number): { summary: string; events: EngineEvent[] } {
    if (!this.world.map) throw new RuleError('Aucune carte.');
    return this.transact((draft) => {
      draft.players[playerId] ??= newPlayer(this.world);
      const ctx = this.ctx(draft, { id: '__studio__', player: playerId, building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: this.now() } as SessionState);
      const summary = placePlayer(ctx, x, y);
      this.nearCheck(draft, playerId, ctx.events);
      return { summary, events: ctx.events };
    });
  }

  /**
   * Studio : réinitialiser le jeu en gardant l'inventaire de chacun. Tout le monde revient au lieu de départ ; plus
   * aucun bâtiment construit, chantier, découverte, quête, métier, propriété, échoppe ni annonce. Ce qui était rangé
   * dans une échoppe ou mis de côté pour une annonce revient dans le sac de son propriétaire. Gardés : les objets
   * (et l'usure des outils), l'argent (statistiques « monnaie ») si `keepMoney`, le serment, le Roi.
   */
  adminReset(opts: { keepMoney?: boolean } = {}): { summary: string; events: EngineEvent[] } {
    const keepMoney = opts.keepMoney !== false;
    return this.transact((draft) => {
      const removed = Object.keys(draft.map?.built ?? {});
      const fresh = createInitialState(this.base);
      const money = this.base.stats.filter((st) => st.kind === 'currency').map((st) => st.id);
      const players: WorldState['players'] = {};
      // Ce qui revient à chacun : rangé dans les échoppes, mis de côté pour les annonces.
      const back: Record<Id, Record<Id, number>> = {};
      const refund: Record<Id, number> = {};
      const giveBack = (pid: Id, item: Id, qty: number) => qty > 0 && ((back[pid] ??= {})[item] = (back[pid]![item] ?? 0) + qty);
      for (const stalls of Object.values(draft.stalls ?? {})) for (const [pid, st] of Object.entries(stalls)) for (const [i, n] of Object.entries(st.storage ?? {})) giveBack(pid, i, n);
      for (const list of Object.values(draft.ads ?? {}))
        for (const ad of list) {
          if (ad.collect) giveBack(ad.author, ad.item, ad.collect);
          if (ad.closed) continue;
          if (ad.kind === 'sell') giveBack(ad.author, ad.item, ad.qty - ad.filled);
          else refund[ad.author] = (refund[ad.author] ?? 0) + (ad.qty - ad.filled) * ad.unitPrice;
        }
      const currency = this.base.economy?.currency ?? money[0];
      for (const [pid, old] of Object.entries(draft.players)) {
        const p = newPlayer(this.base);
        p.items = { ...old.items };
        for (const [i, n] of Object.entries(back[pid] ?? {})) p.items[i] = (p.items[i] ?? 0) + n;
        p.tools = { ...old.tools };
        if (keepMoney) for (const st of money) if (old.stats[st] !== undefined) p.stats[st] = old.stats[st]!;
        if (currency && refund[pid]) p.stats[currency] = (p.stats[currency] ?? 0) + refund[pid]!;
        if (old.oathAt) p.oathAt = old.oathAt;
        if (old.lastActiveAt) p.lastActiveAt = old.lastActiveAt;
        players[pid] = p;
      }
      // La gazette du jour garde ce qui s'est passé avant la remise à zéro (et l'annonce de celle-ci).
      const next: WorldState = { ...fresh, players, revision: draft.revision, ...(draft.king ? { king: draft.king } : {}), ...(draft.decrees ? { decrees: draft.decrees } : {}), ...(draft.gazette ? { gazette: draft.gazette } : {}) };
      for (const k of Object.keys(draft) as (keyof WorldState)[]) delete (draft as unknown as Record<string, unknown>)[k];
      Object.assign(draft, next);
      const n = Object.keys(players).length;
      // Le bot referme les salons qui ne sont plus visibles et ramène chacun, en vocal, sur la Place.
      const origin = originBuilding(this.base);
      const events: EngineEvent[] = [];
      for (const pid of Object.keys(players)) {
        const list = nearBuildings(this.world, draft, pid);
        draft.players[pid]!.map = { seen: [], near: list };
        events.push({ type: 'player.near', player: pid, buildings: list } as EngineEvent);
        if (origin) events.push({ type: 'player.goto', player: pid, building: origin });
      }
      for (const id of removed) events.push({ type: 'building.removed', building: id });
      events.push({ type: 'announce', text: '🔄 **Le Royaume repart de zéro.** Chacun retrouve la Place du village, son sac et sa bourse ; tout le reste est à rebâtir.', source: 'Studio' });
      return { summary: `Jeu réinitialisé : ${n} joueur(s) à la Place, inventaires${keepMoney ? ' et argent' : ''} gardés, plus aucun bâtiment construit.`, events };
    });
  }

  /** Studio : terminer tout de suite le chantier d'une case (le bâtiment est construit). */
  adminFinishSite(x: number, y: number): { summary: string; events: EngineEvent[] } {
    return this.transact((draft) => {
      const k = `${x},${y}`;
      const site = draft.map?.sites?.[k];
      if (!site) throw new RuleError('Pas de chantier sur cette case.');
      delete draft.map!.sites![k];
      const plan = this.world.map?.plans?.find((p) => p.building === site.plan);
      if (!plan) throw new RuleError('Plan inconnu.');
      const ctx = this.ctx(draft, { id: '__studio__', player: site.by, building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: this.now() } as SessionState);
      draft.players[site.by] ??= newPlayer(this.world);
      ctx.player = draft.players[site.by]!;
      const built = finishBuilding(ctx, plan, { x, y }, site.by);
      checkRoyal(ctx);
      return { summary: `Chantier terminé par le Studio : ${built.name}`, events: ctx.events };
    });
  }

  /** Studio : ajouter (qty > 0) ou retirer (qty < 0) des objets dans une réserve de bâtiment. */
  adminStock(buildingId: Id, inventory: Id, item: Id, qty: number): string {
    return this.transact((draft) => {
      const b = this.world.buildings.find((x) => x.id === buildingId);
      if (!b || !b.modules.some((m) => m.type === 'inventory' && m.id === inventory)) throw new RuleError('Réserve inconnue.');
      if (!Number.isInteger(qty) || qty === 0) throw new RuleError('Quantité invalide.');
      const ctx = this.ctx(draft, { id: '', player: '__studio__', building: b.id, screen: '', ui: {}, createdAt: 0 });
      // Réassort : jusqu'au stock max du bâtiment (le surplus n'entre pas).
      ctx.overflow = 'drop';
      if (qty > 0) applyAction(ctx, { type: 'item.give', item, qty, inventory });
      else {
        const have = draft.inventories[`${b.id}/${inventory}`]?.[item] ?? 0;
        applyAction(ctx, { type: 'item.take', item, qty: Math.min(have, -qty), inventory });
      }
      const name = this.world.items.find((i) => i.id === item)?.name ?? item;
      return `${b.name} : ${qty > 0 ? '+' : ''}${qty} ${name} (réserve : ${draft.inventories[`${b.id}/${inventory}`]?.[item] ?? 0})`;
    });
  }

  /** Studio : poster une commande à la main dans un bâtiment (module contracts). */
  adminContract(buildingId: Id, moduleId: Id, item: Id, qty: number, unitPrice?: number, note?: string): { summary: string; events: EngineEvent[] } {
    return this.transact((draft) => {
      const b = this.world.buildings.find((x) => x.id === buildingId);
      const m = b?.modules.find((x) => x.type === 'contracts' && x.id === moduleId);
      if (!b || !m || m.type !== 'contracts') throw new RuleError('Tableau des commandes inconnu.');
      if (!this.world.items.some((i) => i.id === item)) throw new RuleError('Objet inconnu.');
      if (!Number.isInteger(qty) || qty < 1 || qty > 9999) throw new RuleError('Quantité de 1 à 9999.');
      if (unitPrice !== undefined && (!Number.isFinite(unitPrice) || unitPrice < 0)) throw new RuleError('Prix invalide.');
      const ctx = this.worldCtx(draft);
      const c = postContract(ctx, b, m, item, qty, { unitPrice, note, origin: 'studio' });
      gazetteNews(this.world, draft, ctx.events, ctx.now);
      const name = this.world.items.find((i) => i.id === item)?.name ?? item;
      return { summary: `${b.name} : commande de ${qty} ${name} à ${c.unitPrice} pièce`, events: ctx.events };
    });
  }

  /** Studio : retirer une commande (ce qui a été livré reste payé). */
  adminContractCancel(buildingId: Id, moduleId: Id, contractId: Id): string {
    return this.transact((draft) => {
      const list = draft.contracts?.[`${buildingId}/${moduleId}`];
      const c = list?.find((x) => x.id === contractId);
      if (!c) throw new RuleError('Commande introuvable.');
      list!.splice(list!.indexOf(c), 1);
      return `Commande retirée : ${c.qty} ${this.world.items.find((i) => i.id === c.item)?.name ?? c.item}`;
    });
  }

  /** Commandes en cours d'un bâtiment (pour le Studio). */
  contracts(buildingId: Id): { module: Id; list: ContractState[] }[] {
    const b = this.world.buildings.find((x) => x.id === buildingId);
    const now = this.now();
    return (b?.modules ?? []).filter((m) => m.type === 'contracts').map((m) => ({ module: m.id, list: (this.state.contracts?.[`${buildingId}/${m.id}`] ?? []).filter((c) => isOpen(c, now)).map((c) => structuredClone(c)) }));
  }

  /** Trésor de la Couronne (titres vendus, impôts) : distinct de toute bourse de joueur. */
  treasury(): number {
    return this.state.treasury ?? 0;
  }

  /**
   * Studio (le Roi) : verser de l'argent du Trésor à un habitant (récompense, aide, chantier…).
   * Refusé si le Trésor n'a pas assez. `amount` négatif : reprendre à un habitant pour le Trésor.
   */
  adminTreasury(playerId: Id, stat: Id, amount: number, reason?: string): { summary: string; events: EngineEvent[] } {
    return this.transact((draft) => {
      if (!Number.isInteger(amount) || amount === 0) throw new RuleError('Montant invalide.');
      const def = this.world.stats.find((s) => s.id === stat);
      if (!def) throw new RuleError('Monnaie inconnue.');
      const p = draft.players[playerId];
      if (!p) throw new RuleError('Joueur inconnu.');
      const have = draft.treasury ?? 0;
      if (amount > have) throw new RuleError(`Le Trésor n’a que ${have} ${def.unit ?? def.name}.`);
      if (amount < 0 && (p.stats[stat] ?? 0) < -amount) throw new RuleError('Ce joueur n’a pas autant.');
      if (amount > 0) crownOut(this.world, draft, this.now(), 'versements', amount);
      else crownIn(this.world, draft, this.now(), 'reprises', -amount);
      p.stats[stat] = (p.stats[stat] ?? 0) + amount;
      const unit = def.unit ?? def.name.toLowerCase();
      const why = reason?.trim() ? ` : ${reason.trim().slice(0, 200)}` : '';
      const events: EngineEvent[] = [
        { type: 'player.dm', player: playerId, text: amount > 0 ? `👑 Le Roi te verse **${amount} ${unit}** du Trésor de la Couronne${why}.` : `👑 Le Roi reprend **${-amount} ${unit}** pour le Trésor de la Couronne${why}.` },
      ];
      return { summary: `${amount > 0 ? 'Versement' : 'Reprise'} de ${Math.abs(amount)} ${unit} (Trésor : ${draft.treasury})${why}`, events };
    });
  }

  /** Économie : Trésor, masse monétaire, registre des jours, Monnaie (pour le tableau de bord du Studio). */
  economy() {
    const s = this.state;
    const now = this.now();
    const active = Object.values(s.players).filter((p) => (p.lastActiveAt ?? 0) > now - 86_400_000).length;
    const cur = this.world.economy?.currency ?? this.world.stats.find((x) => x.kind === 'currency')?.id;
    // Prix moyen des objets en échoppe (repère d'inflation).
    const prices: Record<Id, number[]> = {};
    for (const mod of Object.values(s.stalls ?? {})) for (const st of Object.values(mod)) for (const [i, pr] of Object.entries(st.prices)) (prices[i] ??= []).push(pr);
    return {
      enabled: !!this.world.economy,
      currency: cur ?? null,
      treasury: s.treasury ?? 0,
      money: this.world.economy ? moneySupply(this.world, s) : Object.values(s.players).reduce((a, p) => a + Math.max(0, cur ? (p.stats[cur] ?? 0) : 0), 0),
      players: Object.keys(s.players).length,
      active,
      days: structuredClone(s.economy?.days ?? []),
      press: s.economy?.press ? structuredClone(s.economy.press) : null,
      mintCapacity: this.world.economy?.mint ? mintCapacity(this.world, s) : null,
      stallPrices: Object.entries(prices).map(([item, list]) => ({ item, name: this.world.items.find((i) => i.id === item)?.name ?? item, avg: Math.round(list.reduce((a, b) => a + b, 0) / list.length), offers: list.length })).sort((a, b) => b.offers - a.offers).slice(0, 20),
    };
  }

  /** Studio : désigner le Roi (un joueur, par son identifiant Discord) ou laisser le trône vide. */
  adminSetKing(playerId: Id | null, name?: string): { summary: string; events: EngineEvent[] } {
    return this.transact((draft) => {
      const previous = draft.king?.player;
      const events: EngineEvent[] = [];
      if (!playerId) {
        if (!draft.king) throw new RuleError('Le trône est déjà vide.');
        delete draft.king;
        events.push({ type: 'king', player: null, previous });
        return { summary: 'Le trône est vide', events };
      }
      if (!/^[\w-]{1,40}$/.test(playerId)) throw new RuleError('Identifiant de joueur invalide.');
      const n = (name ?? '').trim().slice(0, 60) || 'le Roi';
      draft.king = { player: playerId, name: n, since: this.now() };
      events.push({ type: 'king', player: playerId, previous });
      events.push({ type: 'announce', text: `👑 **Oyez, oyez !** ${n} est couronné Roi du Royaume. Longue vie au Roi !`, source: 'La Couronne' });
      gazetteNews(this.world, draft, events, this.now());
      return { summary: `${n} est le Roi`, events };
    });
  }

  /** Studio (le Roi) : promulguer un décret (taux d'imposition, frappe, prix des titres). Annoncé à tous. */
  adminDecree(key: string, value: number): { summary: string; events: EngineEvent[] } {
    return this.transact((draft) => {
      const events: EngineEvent[] = [];
      const text = decree(this.world, draft, this.now(), key as DecreeKey, value, events);
      gazetteNews(this.world, draft, events, this.now());
      return { summary: text.replace(/\*\*/g, ''), events };
    });
  }

  /** La Couronne : Roi, taux en vigueur, domaines, décrets passés (pour le Studio). */
  crownReport() {
    const s = this.state;
    return {
      king: s.king ? { ...s.king } : null,
      rates: DECREES.map((d) => ({ key: d.key, label: d.label, unit: d.unit, min: d.min, max: d.max, value: rate(this.world, s, d.key), base: d.base(this.world), decreed: hasDecree(s, d.key) })),
      domains: domains(this.world, s).map((d) => {
        const b = this.world.buildings.find((x) => x.id === d.id)!;
        const lm = b.modules.find((m) => m.type === 'lordship');
        const l = s.lords?.[d.id];
        return { ...d, price: lm && lm.type === 'lordship' ? lm.price : null, tax: lm && lm.type === 'lordship' ? lm.tax : null, earned: l?.earned ?? null, paid: l?.paid ?? null, missed: l?.missed ?? null };
      }),
      history: structuredClone(s.decrees?.history ?? []),
    };
  }

  /** Studio (le Roi) : frapper de la monnaie (avec le métal du coffre de la Monnaie, s'il y en a une). */
  adminMint(amount: number): { summary: string; events: EngineEvent[] } {
    if (!this.world.economy) throw new RuleError('Ce monde n’a pas d’économie de la Couronne (Objets & règles › Règles).');
    if (!Number.isInteger(amount) || amount < 1) throw new RuleError('Montant invalide.');
    return this.transact((draft) => {
      if (pressBroken(draft)) throw new RuleError('La presse de la Couronne est cassée : faites-la réparer par les habitants d’abord.');
      const done = mintCoins(this.world, draft, this.now(), amount, 'frappe royale');
      if (!done) throw new RuleError('Le coffre de la Monnaie n’a pas assez de métal pour frapper.');
      return { summary: `Frappe de ${done} pièces${done < amount ? ` (le métal du coffre ne permettait pas plus que ${done})` : ''}. Trésor : ${draft.treasury}`, events: [] };
    });
  }

  /** Studio : casser la presse (événement) — les habitants doivent la réparer. */
  adminBreakPress(): { summary: string; events: EngineEvent[] } {
    if (!this.world.economy?.mint) throw new RuleError('Ce monde n’a pas de Monnaie (Objets & règles › Règles).');
    return this.transact((draft) => {
      const events: EngineEvent[] = [];
      if (!breakPress(this.world, draft, this.now(), events)) throw new RuleError('La presse est déjà cassée.');
      gazetteNews(this.world, draft, events, this.now());
      return { summary: 'La presse de la Couronne est cassée', events };
    });
  }

  /** Studio : retirer son titre à un propriétaire (le bâtiment passe sous la tutelle du Roi). */
  adminLordRemove(buildingId: Id): string {
    return this.transact((draft) => {
      const l = draft.lords?.[buildingId];
      if (!l) throw new RuleError('Ce lieu n’a pas de propriétaire.');
      delete draft.lords![buildingId];
      (draft.crown ??= {})[buildingId] = { since: this.now(), from: l.name };
      return `${l.name} n’est plus propriétaire de ${this.world.buildings.find((b) => b.id === buildingId)?.name ?? buildingId}`;
    });
  }

  /** Aperçu de la prochaine édition de la gazette (rien n'est publié). */
  gazettePreview(): { text: string; hour: number; minute: number; enabled: boolean; lastAt?: number } {
    return { text: composeGazette(this.world, this.state, this.now(), this.tz, true) ?? '', hour: this.world.gazette?.hour ?? 20, minute: this.world.gazette?.minute ?? 0, enabled: !!this.world.gazette && this.world.gazette.enabled !== false, lastAt: this.state.gazette?.lastAt };
  }

  /** Publie l'édition tout de suite (et repart de zéro pour la suivante). */
  gazetteNow(): EngineEvent[] {
    if (!this.world.gazette || this.world.gazette.enabled === false) throw new RuleError('La gazette n’est pas activée dans ce monde (Réglages › Gazette).');
    return this.transact((draft) => {
      const events: EngineEvent[] = [];
      tickGazette(this.world, draft, this.now(), this.tz, events, true);
      return events;
    });
  }

  /** Studio : valider, retirer ou donner la quête d'un joueur. */
  adminQuest(playerId: Id, cmd: 'complete' | 'abandon' | 'assign', questId?: Id): string {
    return this.transact((draft) => {
      if (!draft.players[playerId]) throw new RuleError('Joueur inconnu.');
      const ctx = this.ctx(draft, { id: '', player: playerId, building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: 0 });
      return adminQuest(ctx, cmd, questId);
    });
  }

  /**
   * Serment d'arrivée : marque le joueur et verse la dotation une seule fois.
   * Renvoie le message de confirmation et si c'était la première fois.
   */
  acceptOath(playerId: Id): { first: boolean; message: string; gains: string } {
    const ob = this.world.onboarding;
    return this.transact((draft) => {
      const p = (draft.players[playerId] ??= newPlayer(this.world));
      const ctx = this.ctx(draft, { id: '', player: playerId, building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: 0 });
      const message = pickText(ctx, ob?.confirmation) || 'Bienvenue !';
      if (p.oathAt) return { first: false, message, gains: '' };
      p.oathAt = this.now();
      for (const a of ob?.actions ?? []) applyAction(ctx, a);
      // Les écus ne sont pas listés par describeChanges (dépenses annoncées à part) : on les ajoute ici.
      const money = ctx.changes
        .filter((c) => c.kind === 'stat' && c.after > c.before && this.world.stats.find((x) => x.id === c.stat)?.kind === 'currency')
        .map((c) => {
          const def = c.kind === 'stat' ? this.world.stats.find((x) => x.id === c.stat) : undefined;
          return c.kind === 'stat' ? `${def?.emoji ?? ''} +${c.after - c.before} ${def?.unit ?? def?.name ?? ''}`.trim() : '';
        });
      return { first: true, message, gains: [...money, describeChanges(ctx)].filter(Boolean).join(' · ') };
    });
  }

  // -------------------------------------------------------------------------
  // Horloge du monde : météo et événements
  // -------------------------------------------------------------------------

  private get tz() {
    return this.world.settings.timezone || DEFAULT_TZ;
  }

  /** Contexte d'action « monde » : aucun joueur réel n'est créé. */
  private worldCtx(draft: WorldState): Ctx {
    return {
      world: this.world,
      state: draft,
      playerId: '__monde__',
      player: newPlayer(this.world),
      building: this.building(undefined),
      now: this.now(),
      changes: [],
      events: [],
      random: this.random,
    };
  }

  /** Applique des actions « monde » ; une action en échec est consignée sans bloquer les autres. */
  private runWorldActions(ctx: Ctx, actions: Parameters<typeof applyAction>[1][], st?: EventRunState) {
    for (const a of actions) {
      try {
        applyAction(ctx, a);
      } catch (e) {
        if (!(e instanceof RuleError)) throw e;
        if (st) st.lastError = e.message;
      }
    }
  }

  private announce(ctx: Ctx, t: Parameters<typeof pickText>[1], source: string) {
    const msg = pickText(ctx, t);
    if (msg) ctx.events.push({ type: 'announce', text: msg, source });
  }

  private elapsed(st: EventRunState, now: number) {
    return st.elapsedMs + (st.status === 'running' && st.resumedAt !== undefined ? now - st.resumedAt : 0);
  }

  private startEvent(ctx: Ctx, ev: EventDef, st: EventRunState) {
    Object.assign(st, { status: 'running', startedAt: ctx.now, elapsedMs: 0, resumedAt: ctx.now, stepsDone: 0, nextRunAt: null, lastError: undefined });
    st.runs += 1;
    this.runWorldActions(ctx, ev.onStart, st);
    this.announce(ctx, ev.announce?.start, ev.name);
    this.advanceEvent(ctx, ev, st);
  }

  private advanceEvent(ctx: Ctx, ev: EventDef, st: EventRunState) {
    if (st.status !== 'running') return;
    const el = this.elapsed(st, ctx.now);
    const steps = [...ev.steps].sort((a, b) => a.afterMinutes - b.afterMinutes);
    while (st.stepsDone < steps.length && steps[st.stepsDone]!.afterMinutes * 60_000 <= el) {
      const step = steps[st.stepsDone]!;
      ctx.lagMs = el - step.afterMinutes * 60_000;
      this.runWorldActions(ctx, step.actions, st);
      ctx.lagMs = undefined;
      this.announce(ctx, step.announce, ev.name);
      st.stepsDone += 1;
    }
    if (ev.durationMinutes > 0 && el >= ev.durationMinutes * 60_000) this.endEvent(ctx, ev, st);
  }

  private endEvent(ctx: Ctx, ev: EventDef, st: EventRunState) {
    st.elapsedMs = this.elapsed(st, ctx.now);
    st.resumedAt = undefined;
    this.runWorldActions(ctx, ev.onEnd, st);
    this.announce(ctx, ev.announce?.end, ev.name);
    st.status = 'finished';
    st.lastEndedAt = ctx.now;
    st.nextRunAt = st.auto ? nextRun(ev.schedule, ctx.now, this.tz, st.startedAt) : null;
  }

  /**
   * Fait avancer le temps du monde : météo automatique, étapes et fins d'événements,
   * déclenchements programmés. À appeler régulièrement (le serveur le fait toutes les quelques secondes).
   * Ne crée une nouvelle révision que si quelque chose a changé.
   */
  tick(): EngineEvent[] {
    const draft = structuredClone(this.state);
    const ctx = this.worldCtx(draft);
    const before = JSON.stringify(draft);
    const wdef = this.world.weather;
    if (wdef && wdef.states.length) {
      const cur = draft.weather;
      if (!cur || (cur.auto && ctx.now >= cur.until)) {
        const roll = rollWeather(wdef, cur?.value ?? (draft.variables[wdef.variable] as string | undefined), this.random);
        if (roll) {
          applyAction(ctx, { type: 'weather.set', value: roll.state.value, minutes: roll.minutes });
          if (cur) draft.weather!.auto = cur.auto;
        }
      }
    }
    for (const ev of this.world.events ?? []) {
      const st = (draft.events[ev.id] ??= { status: 'idle', auto: ev.schedule.type !== 'manual', elapsedMs: 0, stepsDone: 0, nextRunAt: null, runs: 0 });
      if (st.status === 'running') this.advanceEvent(ctx, ev, st);
      if (st.status === 'running' || st.status === 'paused') continue;
      if (!st.auto || ev.schedule.type === 'manual') {
        st.nextRunAt = null;
        continue;
      }
      if (st.nextRunAt === null) st.nextRunAt = nextRun(ev.schedule, ctx.now - 1, this.tz, st.startedAt);
      if (st.nextRunAt !== null && ctx.now >= st.nextRunAt) this.startEvent(ctx, ev, st);
    }
    // Répliques répétées terminées.
    for (const [k, l] of Object.entries(draft.lines ?? {})) if (l.until <= ctx.now) delete draft.lines![k];
    // Moments de musique au hasard dans les lieux qui en ont.
    for (const b of this.world.buildings) {
      const mm = b.audio?.music ? b.audio.musicMoments : undefined;
      if (!mm) continue;
      const minutes = (lo: number, hi: number) => (lo + this.random() * Math.max(0, hi - lo)) * 60_000;
      const st = ((draft.music ??= {})[b.id] ??= { until: 0 });
      if (st.next === undefined) st.next = ctx.now + minutes(mm.gapMin, mm.gapMax);
      if (mm.single) {
        // Un seul morceau, joué en entier comme un son du lieu, sauf dans un moment silencieux ou sans musique.
        if (ctx.now >= st.next) {
          const amb = this.ambienceCaseIn(draft, b.id);
          if (!(amb && (!amb.sound || amb.music === ''))) ctx.events.push({ type: 'audio.play', building: b.id, sound: b.audio!.music!, player: ctx.playerId });
          st.next = ctx.now + minutes(mm.gapMin, mm.gapMax);
        }
        continue;
      }
      if (ctx.now >= st.next) {
        if (st.until <= ctx.now) st.until = ctx.now + minutes(mm.durationMin, mm.durationMax);
        st.next = st.until + minutes(mm.gapMin, mm.gapMax);
      }
    }
    // Statistiques qui évoluent toutes seules (l'ivresse redescend…).
    driftStats(this.world, draft, ctx.now);
    // Duels : défis sans réponse et tours non joués.
    if (draft.duels && Object.keys(draft.duels).length) expireDuels(ctx, ctx.now);
    if (draft.diceDuels && Object.keys(draft.diceDuels).length) expireDiceDuels(ctx, ctx.now);
    if (draft.trades && Object.keys(draft.trades).length) expireTrades(ctx, ctx.now);
    // Quêtes du Royaume dont le but vient d'être atteint (bâtiment construit, variable…).
    if (this.world.quests?.royal?.length) checkRoyal(ctx);
    // Marches et fouilles arrivées à leur terme : arrivée sur la case, changement de région (le bot suit), trouvailles.
    if (this.world.map?.movement === 'marche')
      for (const [pid, p] of Object.entries(draft.players)) {
        const b = p.map?.busy;
        if (!b || b.until > ctx.now) continue; // aussi un pas intermédiaire (sans arrivée) : il libère les boutons
        const pctx = this.ctx(draft, { id: '__marche__', player: pid, building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: ctx.now } as SessionState);
        try {
          settleWalk(pctx, p.map!, this.random);
        } catch {
          delete p.map!.busy; // une arrivée devenue impossible ne bloque pas le joueur
        }
        ctx.events.push(...pctx.events);
        this.nearCheck(draft, pid, ctx.events);
      }
    // Économie de la Couronne (frappe du jour, impôt sur la fortune), commandes, annonces échues, impôt du Roi.
    tickEconomy(this.world, draft, ctx.now, ctx.events, this.random);
    tickContracts(ctx);
    tickAds(ctx);
    if (draft.lords && Object.keys(draft.lords).length) tickLords(ctx);
    // Gazette : les annonces deviennent des nouvelles ; l'édition du jour une fois l'heure passée.
    gazetteNews(this.world, draft, ctx.events, ctx.now);
    tickGazette(this.world, draft, ctx.now, this.tz, ctx.events);
    const changed = before !== JSON.stringify(draft);
    if (changed || ctx.events.length) {
      draft.revision += 1;
      this.state = draft;
      this.syncInstances();
      bindWild(this.base.map, this.state);
    }
    return ctx.events;
  }

  /** Pilotage manuel d'un événement. */
  eventControl(id: Id, cmd: EventCommand): EngineEvent[] {
    const ev = (this.world.events ?? []).find((e) => e.id === id);
    if (!ev) throw new RuleError('Événement inconnu.');
    return this.transact((draft) => {
      const ctx = this.worldCtx(draft);
      const st = (draft.events[id] ??= { status: 'idle', auto: ev.schedule.type !== 'manual', elapsedMs: 0, stepsDone: 0, nextRunAt: null, runs: 0 });
      const active = st.status === 'running' || st.status === 'paused';
      switch (cmd) {
        case 'start':
          if (active) throw new RuleError('L’événement est déjà en cours.');
          this.startEvent(ctx, ev, st);
          break;
        case 'pause':
          if (st.status !== 'running') throw new RuleError('L’événement n’est pas en cours.');
          st.elapsedMs = this.elapsed(st, ctx.now);
          st.resumedAt = undefined;
          st.status = 'paused';
          break;
        case 'resume':
          if (st.status !== 'paused') throw new RuleError('L’événement n’est pas en pause.');
          st.status = 'running';
          st.resumedAt = ctx.now;
          this.advanceEvent(ctx, ev, st);
          break;
        case 'stop':
          if (!active) throw new RuleError('L’événement n’est pas en cours.');
          this.endEvent(ctx, ev, st);
          break;
        case 'restart':
          if (active) this.endEvent(ctx, ev, st);
          this.startEvent(ctx, ev, st);
          break;
      }
      return ctx.events;
    });
  }

  /**
   * Pour tester vite : fait sauter un événement en cours jusqu'à la minute `toMinutes` de son déroulé.
   * Toutes les étapes d'ici là s'exécutent dans l'ordre (comme si le temps avait passé) ; on ne revient pas en arrière.
   */
  eventSeek(id: Id, toMinutes: number): EngineEvent[] {
    const ev = (this.world.events ?? []).find((e) => e.id === id);
    if (!ev) throw new RuleError('Événement inconnu.');
    return this.transact((draft) => {
      const ctx = this.worldCtx(draft);
      const st = draft.events[id];
      if (!st || (st.status !== 'running' && st.status !== 'paused')) throw new RuleError('L’événement n’est pas en cours : démarre-le d’abord.');
      const now = this.elapsed(st, ctx.now);
      let target = Math.round(toMinutes * 60_000);
      if (!(target > now)) throw new RuleError('On ne peut qu’avancer : redémarre l’événement pour revenir au début.');
      // On ne saute jamais par-dessus une séquence rapprochée (étapes à moins d'une minute d'écart : arrivées, finale…) :
      // le saut s'arrête à son début, et la séquence se joue ensuite à son vrai rythme (sinon tout partirait d'un coup).
      const steps = [...ev.steps].map((x) => x.afterMinutes * 60_000).sort((a, b) => a - b);
      for (let i = 0; i < steps.length - 1; i++) {
        const t = steps[i]!;
        if (t <= now || t > target) continue;
        if (steps[i + 1]! - t < 60_000 && steps[i + 1]! <= target) {
          target = t;
          break;
        }
      }
      // Les répliques répétées déjà en cours vieillissent du même saut (une réplique d'il y a une heure est finie).
      for (const [k, l] of Object.entries(draft.lines ?? {})) {
        l.until -= target - now;
        if (l.until <= ctx.now) delete draft.lines![k];
      }
      const paused = st.status === 'paused';
      st.status = 'running';
      st.elapsedMs = target;
      st.resumedAt = ctx.now;
      this.advanceEvent(ctx, ev, st);
      if (paused && st.status === 'running') {
        st.elapsedMs = this.elapsed(st, ctx.now);
        st.resumedAt = undefined;
        st.status = 'paused';
      }
      return ctx.events;
    });
  }

  /** Active ou coupe la programmation automatique d'un événement. */
  setEventAuto(id: Id, auto: boolean): void {
    const ev = (this.world.events ?? []).find((e) => e.id === id);
    if (!ev) throw new RuleError('Événement inconnu.');
    if (auto && ev.schedule.type === 'manual') throw new RuleError('Cet événement n’a pas de programmation : il se lance à la main.');
    this.transact((draft) => {
      const st = (draft.events[id] ??= { status: 'idle', auto, elapsedMs: 0, stepsDone: 0, nextRunAt: null, runs: 0 });
      st.auto = auto;
      st.nextRunAt = auto && st.status !== 'running' && st.status !== 'paused' ? nextRun(ev.schedule, this.now(), this.tz, st.startedAt) : null;
    });
  }

  /** Impose une météo (minutes facultatives). */
  setWeather(value: string, minutes?: number): EngineEvent[] {
    return this.transact((draft) => {
      const ctx = this.worldCtx(draft);
      applyAction(ctx, { type: 'weather.set', value, minutes });
      return ctx.events;
    });
  }

  /** Active ou suspend les changements automatiques de météo. */
  setWeatherAuto(auto: boolean): void {
    if (!this.world.weather) throw new RuleError('Aucune météo configurée.');
    this.transact((draft) => {
      if (draft.weather) {
        draft.weather.auto = auto;
        // À la reprise, la météo actuelle reste au moins le temps prévu.
        if (auto && draft.weather.until < this.now()) draft.weather.until = this.now();
      }
    });
  }

  /** État en direct de la météo et des événements (supervision). */
  live(): LiveStatus {
    const now = this.now();
    const wdef = this.world.weather;
    const w = this.state.weather;
    const label = (value: string) => this.world.variables.find((v) => v.id === wdef?.variable)?.options?.find((o) => o.value === value)?.label ?? value;
    return {
      timezone: this.tz,
      now,
      weather: wdef && w ? { variable: wdef.variable, value: w.value, label: label(w.value), since: w.since, until: w.until, auto: w.auto } : null,
      events: (this.world.events ?? []).map((ev) => {
        const st = this.state.events[ev.id] ?? { status: 'idle' as const, auto: ev.schedule.type !== 'manual', elapsedMs: 0, stepsDone: 0, nextRunAt: null, runs: 0 };
        return {
          id: ev.id,
          name: ev.name,
          emoji: ev.emoji ?? '📅',
          description: ev.description ?? '',
          schedule: describeSchedule(ev.schedule),
          manual: ev.schedule.type === 'manual',
          status: st.status,
          auto: st.auto,
          elapsedMs: this.elapsed(st, now),
          durationMs: ev.durationMinutes * 60_000,
          startedAt: st.startedAt ?? null,
          nextRunAt: st.nextRunAt,
          runs: st.runs,
          stepsDone: st.stepsDone,
          steps: [...ev.steps].sort((a, b) => a.afterMinutes - b.afterMinutes).map((s) => ({ name: s.name ?? `Étape à ${s.afterMinutes} min`, afterMinutes: s.afterMinutes })),
          lastError: st.lastError ?? null,
        };
      }),
    };
  }

  /** Modifie une variable du monde (phase du scénario…). */
  setVariable(variable: Id, value: string | number): void {
    const def = this.world.variables.find((v) => v.id === variable);
    if (!def) throw new RuleError(`Variable inconnue : ${variable}`);
    if (def.options && !def.options.some((o) => o.value === value))
      throw new RuleError(`Valeur invalide pour ${def.name} : ${value}`);
    this.transact((draft) => {
      draft.variables[variable] = value;
    });
  }

  /** Identifiants des joueurs connus. */
  playerIds(): Id[] {
    return Object.keys(this.state.players);
  }

  /** Son d'ambiance actuel d'un bâtiment (selon les variables du monde), ou undefined. */
  /** Personnages en voix : world.characters, ou à défaut le PNJ de chaque bâtiment. */
  characters(): CharacterDef[] {
    if (this.world.characters) return this.world.characters;
    return this.world.buildings.filter((b) => b.npc).map((b) => ({ id: `npc:${b.id}`, name: b.npc!.name, title: b.npc!.title, emoji: b.npc!.emoji, home: b.id }));
  }

  /** Bâtiment où se trouve un personnage maintenant (son premier déplacement dont la condition est vraie, sinon chez lui). */
  characterLocation(id: Id): Id | undefined {
    const c = this.characters().find((x) => x.id === id);
    if (!c) return undefined;
    if (!c.moves?.length) return this.characterHome(c);
    const ctx = this.ctx(structuredClone(this.state), { id: '', player: '__pnj__', building: c.home, screen: '', ui: {}, createdAt: 0 });
    const move = c.moves.find((m) => evaluate(ctx, m.when).ok);
    // Un déplacement vers « nulle part » : le personnage s'en est allé.
    return move ? move.building || undefined : this.characterHome(c);
  }

  /** Chez soi : un personnage dont la maison est un modèle reproductible habite sa première instance construite. */
  characterHome(c: CharacterDef): Id {
    return isTemplate(this.base, c.home) ? instancesOf(this.state, c.home)[0] ?? c.home : c.home;
  }

  /** Répliques de vie qu'un personnage peut dire maintenant (selon leurs conditions). */
  chatterFor(id: Id): { every: number; sounds: Id[] } | undefined {
    const c = this.characters().find((x) => x.id === id);
    if (!c?.chatter?.lines.length) return undefined;
    const ctx = this.ctx(structuredClone(this.state), { id: '', player: '__pnj__', building: this.characterLocation(id) ?? c.home, screen: '', ui: {}, createdAt: 0 });
    const sounds = c.chatter.lines.filter((l) => l.sound && evaluate(ctx, l.when).ok).map((l) => l.sound);
    return sounds.length ? { every: c.chatter.every ?? 90, sounds } : undefined;
  }

  /** Personnages présents dans un bâtiment, ceux qui y habitent d'abord. */
  charactersIn(buildingId: Id): CharacterDef[] {
    const here = this.characters().filter((c) => this.characterLocation(c.id) === buildingId);
    return [...here.filter((c) => this.characterHome(c) === buildingId), ...here.filter((c) => this.characterHome(c) !== buildingId)];
  }

  /** Ambiance actuelle d'un bâtiment (première ligne dont la condition est vraie). */
  ambienceCase(buildingId: Id): SoundCase | undefined {
    return this.ambienceCaseIn(structuredClone(this.state), buildingId);
  }

  private ambienceCaseIn(draft: WorldState, buildingId: Id): SoundCase | undefined {
    const b = this.world.buildings.find((x) => x.id === buildingId);
    const choice = b?.audio?.ambience;
    if (!choice) return undefined;
    if (typeof choice === 'string') return { sound: choice };
    const ctx = this.ctx(draft, { id: '', player: '__ambience__', building: buildingId, screen: '', ui: {}, createdAt: 0 });
    return choice.cases.find((c) => evaluate(ctx, c.when).ok);
  }

  /**
   * Musique jouée par-dessus le fond sonore d'un lieu : celle du moment (ligne d'ambiance), sinon celle du lieu
   * pendant un moment de musique (au hasard ou lancé par `music.play`). Rien dans un moment silencieux.
   */
  musicFor(buildingId: Id): Id | undefined {
    const b = this.world.buildings.find((x) => x.id === buildingId);
    if (b?.audio?.musicMoments?.single) return this.ambienceCase(buildingId)?.music || undefined;
    const amb = this.ambienceCase(buildingId);
    if (amb?.music !== undefined) return amb.music || undefined;
    if (amb && !amb.sound) return undefined;
    const st = this.state.music?.[buildingId];
    return b?.audio?.music && st && st.until > this.now() ? b.audio.music : undefined;
  }

  /**
   * Réplique répétée en cours pour un personnage (id) ou un lieu (« @lieu »), seulement dans le lieu où elle a été
   * donnée : un PNJ parti ailleurs (ex. à la messe) ne la redit pas.
   */
  lineFor(key: string, building?: Id): { sound: Id; every: number; until: number; since: number } | undefined {
    const l = this.state.lines?.[key];
    if (!l || l.until <= this.now() || (building && l.building && l.building !== building)) return undefined;
    return { sound: l.sound, every: l.every, until: l.until, since: l.since };
  }

  /** Un objectif collectif accepte-t-il des contributions maintenant (sa fenêtre « when ») ? */
  objectiveOpen(buildingId: Id, objectiveId: Id): boolean {
    const b = this.world.buildings.find((x) => x.id === buildingId);
    const m = b?.modules.find((x) => x.type === 'objective' && x.id === objectiveId);
    if (!b || !m || m.type !== 'objective') return false;
    if (!m.when) return true;
    const ctx = this.ctx(structuredClone(this.state), { id: '', player: '__supervision__', building: b.id, screen: '', ui: {}, createdAt: 0 });
    return evaluate(ctx, m.when).ok;
  }

  /** Le monde est-il fermé (world.closure) ? */
  isClosed(): boolean {
    const c = this.world.closure;
    if (!c) return false;
    const ctx = this.ctx(structuredClone(this.state), { id: '', player: '__closure__', building: this.world.buildings[0]?.id ?? '', screen: '', ui: {}, createdAt: 0 });
    return evaluate(ctx, c.when).ok;
  }

  /** Son d'ambiance en boucle (undefined = rien ou silence). */
  ambienceFor(buildingId: Id): Id | undefined {
    return this.ambienceCase(buildingId)?.sound || undefined;
  }

  /** Rendu actuel d'une session (applique les redirections d'accès si nécessaire). */
  /** Fermeture du monde (world.closure) : le texte à afficher, ou undefined si le monde est ouvert. */
  private closureText(ctx: Ctx): string | undefined {
    const c = this.world.closure;
    if (!c || !evaluate(ctx, c.when).ok) return undefined;
    return pickText(ctx, c.text) || '🔒 Le monde est fermé.';
  }

  view(sessionId: Id): View {
    const session = this.state.sessions[sessionId];
    if (!session) return { message: { components: [text('⌛ Cette interface a expiré. Relance la commande.')] }, wakeAt: null };
    // Garde d'accès évaluée à chaque affichage (ex. démission pendant qu'on est en cuisine).
    const b = this.building(session.building);
    const screen = this.screen(b, session.screen);
    if (screen.guard) {
      const probe = this.ctx(structuredClone(this.state), session);
      if (!evaluate(probe, screen.guard.when).ok) {
        this.transact((draft) => {
          const s = draft.sessions[sessionId]!;
          const c = this.ctx(draft, s);
          this.enter(s, screen.guard!.redirect);
          s.notice = pickText(c, screen.guard!.notice) || undefined;
        });
      }
    }
    return this.renderSession(sessionId);
  }

  private renderSession(sessionId: Id): View {
    // Rendu sur une copie : les initialisations d'état d'interface ne sont pas persistées.
    const draft = structuredClone(this.state);
    const session = draft.sessions[sessionId]!;
    const ctx = this.ctx(draft, session);
    const b = ctx.building;
    const closed = this.closureText(ctx);
    if (closed !== undefined) return { message: { components: [{ type: 'container', accent: b.accentColor, children: [text(closed)] }] }, wakeAt: null };
    const screen = this.screen(b, session.screen);
    let wakeAt: number | null = null;
    const components: RTopLevel[] = [];
    let noticeShown = false;

    const renderBlocks = (blocks: Block[], prefix: string, into: RTopLevel[] | RContainer['children'], nested: boolean) => {
      blocks.forEach((block, i) => {
        const path = prefix ? `${prefix}.${i}` : String(i);
        if (!evaluate(ctx, block.visibleIf).ok) return;
        switch (block.type) {
          case 'text': {
            const content = pickText(ctx, block.text);
            if (content.trim()) into.push(text(content));
            break;
          }
          case 'notice':
            if (session.notice) into.push(text(session.notice));
            noticeShown = true;
            break;
          case 'separator':
            into.push({ type: 'separator', large: block.large });
            break;
          case 'container': {
            if (nested) break; // pas d'encadré dans un encadré (refusé par le validateur)
            const children: RContainer['children'] = [];
            renderBlocks(block.children, path, children, true);
            if (children.length) (into as RTopLevel[]).push({ type: 'container', accent: block.accent ?? b.accentColor, children });
            break;
          }
          case 'section':
            if (evaluate(ctx, block.button.visibleIf).ok)
              into.push({
                type: 'section',
                texts: [text(pickText(ctx, block.text) || ' ')],
                accessory: this.renderButton(ctx, block.button, `${sessionId}${SEP}b${SEP}${screen.id}${SEP}${path}`),
              });
            else {
              const content = pickText(ctx, block.text);
              if (content.trim()) into.push(text(content));
            }
            break;
          case 'buttons': {
            const btns = block.buttons
              .map((bd, j) => ({ bd, j }))
              .filter(({ bd }) => evaluate(ctx, bd.visibleIf).ok)
              .map(({ bd, j }) => this.renderButton(ctx, bd, `${sessionId}${SEP}b${SEP}${screen.id}${SEP}${path}.${j}`));
            for (let k = 0; k < btns.length; k += 5) into.push({ type: 'row', items: btns.slice(k, k + 5) });
            break;
          }
          case 'widget': {
            if (nested) break; // les widgets sont toujours au premier niveau
            const env = this.widgetEnv(ctx, session, screen.id, path, (t) => {
              wakeAt = wakeAt === null ? t : Math.min(wakeAt, t);
            });
            (into as RTopLevel[]).push(...renderWidget(env, block.widget));
            break;
          }
        }
      });
    };
    renderBlocks(screen.blocks, '', components, false);
    let banners = 0;
    // Proposition d'échange reçue : bannière en tête des autres écrans du lieu, avec un bouton pour y aller.
    for (const m of b.modules) {
      if (m.type !== 'trade' || !m.screen || m.screen === screen.id || !b.screens.some((x) => x.id === m.screen)) continue;
      const inc = incomingTrade(ctx, b.id, m, session.player);
      if (!inc) continue;
      wakeAt = Math.min(wakeAt ?? Infinity, inc.until);
      banners += 1;
      components.unshift({
        type: 'container',
        accent: 0xc9a227,
        children: [
          {
            type: 'section',
            texts: [text(`📣 **${inc.from}** te propose un échange : ${inc.give} contre ${inc.ask}`.slice(0, 1500))],
            accessory: { type: 'button', label: 'Voir l’échange', emoji: m.emoji ?? '🤝', style: 'success', customId: [sessionId, 'g', m.screen, '0'].join(SEP) },
          },
        ],
      });
    }
    // Défi de duel de dés reçu : bannière en tête des autres écrans du bâtiment, avec un bouton pour y aller.
    for (const m of b.modules) {
      if (m.type !== 'diceDuel' || !m.screen || m.screen === screen.id || !b.screens.some((x) => x.id === m.screen)) continue;
      const inc = incomingDiceDuel(ctx.state, b.id, m, session.player, ctx.now);
      // Duel en direct : les autres joueurs présents sont invités à regarder (sauf sur un écran qui l'affiche déjà).
      const showsLive = screen.blocks.some((x) => x.type === 'widget' && x.widget.kind === 'diceDuel' && x.widget.diceDuel === m.id);
      const roll = !inc && !showsLive ? rollingDiceDuel(ctx.state, b.id, m, ctx.now) : undefined;
      if (roll) {
        wakeAt = Math.min(wakeAt ?? Infinity, roll.until);
        const cur = this.world.stats.find((x) => x.id === m.currency);
        banners += 1;
      components.unshift({
          type: 'container',
          accent: 0xc0392b,
          children: [
            {
              type: 'section',
              texts: [text(`🔴 **Duel en direct :** ${roll.a} ⚔️ ${roll.b} · cagnotte **${roll.pot} ${cur?.unit ?? cur?.name ?? ''}**`.trim())],
              accessory: { type: 'button', label: 'Regarder', emoji: '👀', style: 'danger', customId: [sessionId, 'g', m.screen, '0'].join(SEP) },
            },
          ],
        });
      }
      if (!inc) continue;
      wakeAt = Math.min(wakeAt ?? Infinity, inc.until);
      const cur = this.world.stats.find((x) => x.id === m.currency);
      banners += 1;
      components.unshift({
        type: 'container',
        accent: 0xc9a227,
        children: [
          {
            type: 'section',
            texts: [text(`📣 **${inc.from}** te défie au ${m.name} ! Mise : **${inc.stake} ${cur?.unit ?? cur?.name ?? ''}**`.trim())],
            accessory: { type: 'button', label: 'Voir le défi', emoji: m.emoji ?? '🎲', style: 'success', customId: [sessionId, 'g', m.screen, '0'].join(SEP) },
          },
        ],
      });
    }
    if (session.notice && !noticeShown) components.splice(Math.min(1, components.length), 0, text(session.notice));
    // Filet de sécurité : rien ne doit dépasser les limites de Discord (sinon le message entier est refusé).
    const msg = { components };
    const fixes = sanitizeRendered(msg);
    if (fixes.length) Engine.discordFixes.push(...fixes.map((f) => `${b.id}/${session.screen} : ${f}`));
    fitDiscord(msg.components, banners);
    return { message: msg, wakeAt };
  }

  private renderButton(ctx: Ctx, bd: ButtonDef, customId: string): RButton {
    return { type: 'button', label: pickText(ctx, bd.label) || ' ', emoji: bd.emoji, style: bd.style ?? 'secondary', customId };
  }

  private widgetEnv(ctx: Ctx, session: SessionState, screenId: Id, path: string, wake: (t: number) => void): WidgetEnv {
    return {
      ctx,
      session,
      screenId,
      path,
      id: (verb, arg = '') => [session.id, 'w', screenId, path, verb, arg].join(SEP),
      ui: <T extends object>(key: string, init: () => T) => (session.ui[key] ??= init()) as T,
      local: <T extends object>(init: () => T) => (session.ui[`@${screenId}:${path}`] ??= init()) as T,
      wake,
      random: this.random,
    };
  }

  /** Changement d'écran : l'état local des widgets de l'écran d'arrivée est réinitialisé. */
  private enter(session: SessionState, screenId: Id) {
    if (session.screen !== screenId)
      for (const key of Object.keys(session.ui)) if (key.startsWith(`@${screenId}:`)) delete session.ui[key];
    session.screen = screenId;
  }

  // -------------------------------------------------------------------------
  // Interactions
  // -------------------------------------------------------------------------

  /**
   * Traite un clic ou une sélection. customId est autonome (session, écran, chemin du bloc) :
   * les interfaces restent fonctionnelles après un redémarrage du bot.
   */
  interact(playerId: Id, customId: string, values: string[] = []): InteractionResult {
    const [sessionId, kind, screenId, path, verb = '', arg = ''] = customId.split(SEP);
    const session = sessionId ? this.state.sessions[sessionId] : undefined;
    if (!session) return { ok: false, private: '⌛ Cette interface a expiré. Relance la commande.' };
    if (session.player !== playerId) return { ok: false, private: "🔒 Cette interface appartient à un autre joueur. Ouvre la tienne." };
    const b = this.building(session.building);
    const closed = this.closureText(this.ctx(structuredClone(this.state), session));
    if (closed !== undefined) return { ok: false, private: closed };
    // Zones fermées : le joueur est parti dans une autre zone depuis l'ouverture de cette interface.
    const away = zoneDenied(this.world, this.state, playerId, b.id);
    if (away) return { ok: false, private: away };
    const screen = b.screens.find((s) => s.id === screenId);
    if (!screen || !path) return { ok: false, private: 'Interaction inconnue.' };

    let events: EngineEvent[] = [];
    let modal: InteractionResult['modal'];
    try {
      events = this.transact((draft) => {
        const s = draft.sessions[sessionId!]!;
        const ctx = this.ctx(draft, s);
        s.notice = undefined;
        ctx.player.lastActiveAt = ctx.now; // inactivité des propriétaires
        dropExpiredQuest(ctx);
        if (kind === 'g') this.enter(s, screen.id); // aller à un écran (bannière d'un défi…)
        else if (kind === 'b') this.runButton(ctx, s, screen, path);
        else if (kind === 'w') {
          const block = locate(screen.blocks, path);
          if (!block || block.type !== 'widget') throw new RuleError('Élément introuvable (contenu modifié ?).');
          const env = this.widgetEnv(ctx, s, screen.id, path, () => {});
          const r = handleWidget(env, block.widget, verb, arg, values);
          if (r.goto) this.enter(s, r.goto);
          if (r.notice) s.notice = r.notice;
          if (r.modal) modal = fitModal({ customId: env.id(r.modal.verb, r.modal.arg), title: r.modal.title, fields: r.modal.fields });
        } else throw new RuleError('Interaction inconnue.');
        if (ctx.notes?.length) s.notice = [s.notice, ...ctx.notes].filter(Boolean).join('\n\n');
        gazetteNews(this.world, draft, ctx.events, ctx.now);
        this.nearCheck(draft, playerId, ctx.events);
        return ctx.events;
      });
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      // Échec : rien n'est modifié, sauf le message de retour (et la redirection éventuelle).
      this.transact((draft) => {
        const s = draft.sessions[sessionId!]!;
        if (e.goto) this.enter(s, e.goto);
        s.notice = e.message;
        // Un clic refusé reste une preuve de présence (inactivité des propriétaires, habitants actifs).
        const pl = draft.players[playerId];
        if (pl) pl.lastActiveAt = this.now();
      });
    }
    const notice = this.state.sessions[sessionId!]?.notice;
    return { ok: true, message: this.view(sessionId!).message, notice, events, ...(modal ? { modal } : {}) };
  }

  private runButton(ctx: Ctx, s: SessionState, screen: ScreenDef, path: string) {
    const parts = path.split('.');
    // Bouton d'une rangée : dernier segment = index du bouton ; bouton de section : chemin du bloc.
    let bd: ButtonDef | undefined;
    const block = locate(screen.blocks, path);
    if (block?.type === 'section') bd = block.button;
    else {
      const row = locate(screen.blocks, parts.slice(0, -1).join('.'));
      if (row?.type === 'buttons') bd = row.buttons[Number(parts.at(-1))];
    }
    if (!bd) throw new RuleError('Bouton introuvable (contenu modifié ?).');
    if (!evaluate(ctx, bd.visibleIf).ok) throw new RuleError("Cette action n'est plus disponible.");
    this.runRule(ctx, s, bd.rule);
  }

  private runRule(ctx: Ctx, s: SessionState, rule: Rule) {
    const verdict = evaluate(ctx, rule.when);
    const fail = (reason: string): never => {
      throw new RuleError(pickText(ctx, rule.onFailure?.notice) || `⚠️ ${reason}`, rule.onFailure?.goto);
    };
    if (!verdict.ok) fail(verdict.reason);
    try {
      for (const a of rule.actions ?? []) applyAction(ctx, a);
    } catch (e) {
      if (e instanceof RuleError) fail(e.message.replace(/^⚠️ /, ''));
      throw e;
    }
    if (rule.onSuccess?.goto) this.enter(s, rule.onSuccess.goto);
    const notice = pickText(ctx, rule.onSuccess?.notice);
    if (notice) s.notice = notice.replace('{changes}', describeChanges(ctx));
  }
}

const NO_BUILDING: BuildingDef = { id: '', name: '', modules: [], screens: [{ id: 'vide', name: 'Vide', blocks: [] }], homeScreen: 'vide' };

/** Retrouve un bloc par son chemin (« 3 », « 2.1 »). */
export function locate(blocks: Block[], path: string): Block | undefined {
  let list: Block[] | undefined = blocks;
  let found: Block | undefined;
  for (const seg of path.split('.')) {
    if (!list) return undefined;
    found = list[Number(seg)];
    list = found?.type === 'container' ? found.children : undefined;
  }
  return found;
}

/** Identité interne du moteur (« __ambience__ », « __pnj__ »…), jamais un joueur. */
function isInternal(id: Id): boolean {
  return id.startsWith('__') && id.endsWith('__');
}

/**
 * Filet de sécurité : Discord refuse un message de plus de 40 composants (« Invalid Form Body »).
 * D'abord, les bannières en tête (défi, échange) deviennent une simple ligne de texte ;
 * ensuite, les séparateurs disparaissent. Le contenu lui-même n'est jamais coupé.
 */
/** Fenêtre de saisie dans les limites de Discord (titre et libellés de 45 caractères, 5 champs, valeur ≤ longueur max). */
function fitModal<T extends { title: string; fields: { label: string; placeholder?: string; value?: string; min?: number; max?: number }[] }>(m: T): T {
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  m.title = clip(m.title, 45) || 'Saisie';
  m.fields = m.fields.slice(0, 5).map((f) => {
    const max = Math.min(4000, Math.max(f.max ?? 4000, 1));
    const min = Math.min(f.min ?? 0, max);
    return { ...f, label: clip(f.label, 45), placeholder: f.placeholder ? clip(f.placeholder, 100) : undefined, max, min, value: f.value !== undefined ? f.value.slice(0, max) : undefined };
  });
  return m;
}

function fitDiscord(components: RTopLevel[], banners: number) {
  const max = DISCORD_LIMITS.totalComponents;
  const count = () => countComponents({ components });
  for (let i = 0; i < banners && count() > max; i++) {
    const c = components[i];
    if (c?.type !== 'container') continue;
    const lines = c.children.flatMap((x) => (x.type === 'section' ? x.texts.map((t) => t.content) : x.type === 'text' ? [x.content] : []));
    components[i] = text(`${lines.join('\n')}\n-# Pour répondre : l’écran du jeu, ou 🎒 Mon inventaire → 🤝 Échanger.`);
  }
  if (count() <= max) return;
  for (let i = components.length - 1; i >= 0 && count() > max; i--) {
    const c = components[i]!;
    if (c.type === 'separator') components.splice(i, 1);
    else if (c.type === 'container') c.children = c.children.filter((x) => x.type !== 'separator');
  }
}
