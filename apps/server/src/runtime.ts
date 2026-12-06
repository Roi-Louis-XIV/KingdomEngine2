/**
 * Un moteur par serveur, chargé depuis la version publiée et l'état sauvegardé.
 * Toute modification est persistée immédiatement ; les abonnés (Discord, voix, Studio)
 * sont prévenus des changements.
 */
import { Engine, RuleError, type Action, type EngineEvent, type EventCommand, type InteractionResult, type View } from '../../../packages/engine/src/index.ts';
import type { Account, Platform } from './platform.ts';
import { HttpError } from './platform.ts';

export type RuntimeSignal =
  | { type: 'changed'; serverId: string }
  | { type: 'reloaded'; serverId: string; version: number }
  | { type: 'engine'; serverId: string; events: EngineEvent[] };

interface Loaded {
  engine: Engine;
  version: number;
  savedRevision: number;
}

export class Runtimes {
  private readonly platform: Platform;
  private readonly loaded = new Map<string, Loaded>();
  private readonly listeners = new Set<(s: RuntimeSignal) => void>();
  private readonly now?: () => number;

  constructor(platform: Platform, now?: () => number) {
    this.platform = platform;
    this.now = now;
  }

  on(fn: (s: RuntimeSignal) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(s: RuntimeSignal) {
    for (const fn of this.listeners) {
      try {
        fn(s);
      } catch (e) {
        console.error('Abonné en échec :', e);
      }
    }
  }

  /** Moteur du serveur (chargé à la demande), ou undefined si rien n'est publié. */
  engine(serverId: string): Engine | undefined {
    const hit = this.loaded.get(serverId);
    if (hit) return hit.engine;
    const pub = this.platform.published(serverId);
    if (!pub) return undefined;
    const engine = new Engine(pub.world, this.platform.loadState(serverId), this.now ? { now: this.now } : {});
    const entry = { engine, version: pub.version, savedRevision: -1 };
    this.loaded.set(serverId, entry);
    this.persist(serverId);
    return engine;
  }

  require(serverId: string): Engine {
    const e = this.engine(serverId);
    if (!e) throw new HttpError(409, 'Aucune version publiée pour ce serveur.');
    return e;
  }

  version(serverId: string): number | undefined {
    this.engine(serverId);
    return this.loaded.get(serverId)?.version;
  }

  /** Après publication : nouveau contenu, même état (aucune progression perdue). */
  reload(serverId: string): void {
    const current = this.loaded.get(serverId);
    const pub = this.platform.published(serverId);
    if (!pub) return;
    const state = current ? current.engine.snapshot() : this.platform.loadState(serverId);
    const engine = new Engine(pub.world, state, this.now ? { now: this.now } : {});
    this.loaded.set(serverId, { engine, version: pub.version, savedRevision: -1 });
    this.persist(serverId);
    this.emit({ type: 'reloaded', serverId, version: pub.version });
    this.emit({ type: 'changed', serverId });
  }

  unload(serverId: string): void {
    this.loaded.delete(serverId);
  }

  /** Sauvegarde si l'état a changé depuis la dernière écriture. */
  persist(serverId: string): boolean {
    const l = this.loaded.get(serverId);
    if (!l || l.engine.revision === l.savedRevision) return false;
    this.platform.saveState(serverId, l.engine.snapshot());
    l.savedRevision = l.engine.revision;
    return true;
  }

  // -------------------------------------------------------------------------
  // Opérations de jeu (appelées par l'adaptateur Discord)
  // -------------------------------------------------------------------------

  open(serverId: string, player: { id: string; name: string; avatarUrl?: string | null }, buildingId: string): { sessionId: string; view: View } {
    const engine = this.require(serverId);
    this.platform.touchPlayer(serverId, player.id, player.name, player.avatarUrl);
    const r = engine.openSession(player.id, buildingId, player.name);
    this.persist(serverId);
    return r;
  }

  /** Sortie d'un bâtiment : ferme les interfaces du joueur (elles ne reviennent pas au retour). */
  leave(serverId: string, playerId: string, buildingId?: string): string[] {
    const engine = this.engine(serverId);
    if (!engine) return [];
    const closed = engine.closeSessionsOf(playerId, buildingId);
    if (closed.length) this.persist(serverId);
    return closed;
  }

  view(serverId: string, sessionId: string): View | undefined {
    const engine = this.engine(serverId);
    if (!engine) return undefined;
    const v = engine.view(sessionId);
    if (this.persist(serverId)) this.emit({ type: 'changed', serverId });
    return v;
  }

  interact(serverId: string, player: { id: string; name: string; avatarUrl?: string | null }, customId: string, values: string[]): InteractionResult {
    const engine = this.require(serverId);
    const before = engine.revision;
    const r = engine.interact(player.id, customId, values);
    if (r.ok) this.platform.touchPlayer(serverId, player.id, player.name, player.avatarUrl);
    if (r.notice) {
      const building = engine.snapshot().sessions[customId.split('|')[0] ?? '']?.building ?? null;
      this.platform.logActivity(serverId, player.id, building, r.notice);
    }
    this.persist(serverId);
    if (r.events?.length) {
      this.logMoves(serverId, r.events);
      this.emit({ type: 'engine', serverId, events: r.events });
    }
    if (engine.revision !== before) this.emit({ type: 'changed', serverId });
    return r;
  }

  /** Journal : entrées dans une région, entrées dans un lieu depuis la carte. */
  private logMoves(serverId: string, events: EngineEvent[]) {
    const engine = this.engine(serverId);
    const zones = engine?.world.map?.zones ?? [];
    for (const e of events) {
      if (e.type === 'player.zone') {
        const z = zones.find((x) => x.id === e.zone);
        const from = zones.find((x) => x.id === e.from);
        this.platform.logActivity(serverId, e.player, e.building ?? null, `🧭 ${this.playerName(serverId, e.player)} entre dans ${z?.emoji ?? ''} ${z?.name ?? e.zone}${from ? ` (venant de ${from.name})` : ''}.`.replace('dans  ', 'dans '));
      }
      if (e.type === 'player.goto') {
        const b = engine?.world.buildings.find((x) => x.id === e.building);
        this.platform.logActivity(serverId, e.player, e.building, `🚪 ${this.playerName(serverId, e.player)} entre : ${b?.name ?? e.building}.`);
      }
    }
  }

  /** Studio : fixer le niveau d'un bâtiment. */
  adminLevel(serverId: string, account: Account, building: string, level: number): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = engine.adminLevel(building, level);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'building.level', r.summary, { building, level });
    this.platform.logActivity(serverId, null, building, `🛠️ Intervention de ${account.displayName} : ${r.summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return r.summary;
  }

  /** Studio : poster une commande à la main dans un bâtiment. */
  adminContract(serverId: string, account: Account, building: string, module: string, item: string, qty: number, unitPrice?: number, note?: string): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = engine.adminContract(building, module, item, qty, unitPrice, note);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'contract.post', r.summary, { building, module, item, qty, unitPrice });
    this.platform.logActivity(serverId, null, building, `📜 Commande postée par ${account.displayName} : ${r.summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return r.summary;
  }

  /** Studio (le Roi) : frappe, presse cassée… (intervention qui émet des événements). */
  adminEconomy(serverId: string, account: Account, action: string, fn: (e: Engine) => { summary: string; events: EngineEvent[] }): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = fn(engine);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, action, r.summary);
    this.platform.logActivity(serverId, null, null, `👑 ${account.displayName} : ${r.summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return r.summary;
  }

  /** Studio (le Roi) : versement du Trésor de la Couronne à un habitant. */
  adminTreasury(serverId: string, account: Account, playerId: string, stat: string, amount: number, reason?: string): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = engine.adminTreasury(playerId, stat, amount, reason);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const summary = `${this.playerName(serverId, playerId)} : ${r.summary}`;
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'treasury', summary, { playerId, stat, amount });
    this.platform.logActivity(serverId, playerId, null, `👑 Trésor de la Couronne (${account.displayName}) : ${r.summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  /** Studio : intervention simple sur l'état (retirer une commande, un titre…), journalisée. */
  adminControl(serverId: string, account: Account, action: string, fn: (e: Engine) => string): string {
    const engine = this.require(serverId);
    let summary: string;
    try {
      summary = fn(engine);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, action, summary);
    this.platform.logActivity(serverId, null, null, `🛠️ Intervention de ${account.displayName} : ${summary}`);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  /** Studio : publier la gazette tout de suite. */
  gazetteNow(serverId: string, account: Account): string {
    const engine = this.require(serverId);
    let events: EngineEvent[];
    try {
      events = engine.gazetteNow();
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'gazette.publish', 'Gazette publiée à la main');
    this.dispatch(serverId, events);
    this.emit({ type: 'changed', serverId });
    return events.length ? 'Gazette publiée.' : 'Rien à publier.';
  }

  /** Studio (secours) : replacer un joueur sur une case ; le bot suit s'il change de région. */
  adminPlace(serverId: string, account: Account, playerId: string, x: number, y: number): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = engine.adminPlace(playerId, x, y);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const summary = `${this.playerName(serverId, playerId)} : ${r.summary}`;
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'map.intervention', summary, { playerId, x, y });
    this.platform.logActivity(serverId, playerId, null, `🛠️ Intervention de ${account.displayName} : ${summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  /** Studio : réinitialiser le jeu (inventaires gardés, tout le monde à la Place). */
  adminReset(serverId: string, account: Account, keepMoney: boolean): string {
    const engine = this.require(serverId);
    let r: { summary: string; events: EngineEvent[] };
    try {
      r = engine.adminReset({ keepMoney });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'world.reset', r.summary, { keepMoney });
    this.platform.logActivity(serverId, null, null, `🛠️ ${account.displayName} : ${r.summary}`);
    this.dispatch(serverId, r.events);
    this.emit({ type: 'changed', serverId });
    return r.summary;
  }

  /**
   * Déplacements par salon vocal : un joueur a rejoint le salon vocal d'un lieu (signalé par le bot). Le moteur le
   * place là et ouvre les salons visibles d'ici (événement player.near, appliqué par le bot).
   */
  arrive(serverId: string, playerId: string, building: string): void {
    const engine = this.engine(serverId);
    if (!engine) return;
    const before = engine.revision;
    const events = engine.arrive(playerId, building);
    if (engine.revision === before) return;
    this.persist(serverId);
    if (events.length) this.dispatch(serverId, events);
    this.emit({ type: 'changed', serverId });
  }

  // -------------------------------------------------------------------------
  // Horloge du monde
  // -------------------------------------------------------------------------

  /** Diffuse les annonces et les journalise. */
  private dispatch(serverId: string, events: EngineEvent[]) {
    if (!events.length) return;
    for (const e of events) if (e.type === 'announce') this.platform.logActivity(serverId, null, null, `📣 ${e.text}`);
    for (const e of events) if (e.type === 'gazette') this.platform.logActivity(serverId, null, null, '📰 La gazette du jour est publiée.');
    this.logMoves(serverId, events);
    this.emit({ type: 'engine', serverId, events });
  }

  /** Fait avancer météo et événements de tous les mondes publiés. */
  tickAll(): void {
    for (const s of this.platform.allServers()) {
      try {
        const engine = this.engine(s.id);
        if (!engine) continue;
        const before = engine.revision;
        const events = engine.tick();
        this.persist(s.id);
        this.dispatch(s.id, events);
        if (engine.revision !== before) this.emit({ type: 'changed', serverId: s.id });
      } catch (e) {
        console.error(`Horloge du monde ${s.id} :`, e);
      }
    }
  }

  private control<T>(serverId: string, account: Account, summary: string, fn: (e: Engine) => T): T {
    const engine = this.require(serverId);
    let out: T;
    try {
      out = fn(engine);
    } catch (e) {
      if (e instanceof RuleError) throw new HttpError(400, e.message);
      throw e;
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'live', summary);
    this.emit({ type: 'changed', serverId });
    return out;
  }

  eventControl(serverId: string, account: Account, eventId: string, cmd: EventCommand): void {
    const name = this.require(serverId).world.events?.find((e) => e.id === eventId)?.name ?? eventId;
    const verb = { start: 'démarré', stop: 'arrêté', pause: 'mis en pause', resume: 'repris', restart: 'redémarré' }[cmd];
    const events = this.control(serverId, account, `Événement « ${name} » ${verb}`, (e) => e.eventControl(eventId, cmd));
    this.platform.logActivity(serverId, null, null, `📅 « ${name} » ${verb} par ${account.displayName}`);
    this.dispatch(serverId, events);
  }

  /** Avance un événement en cours jusqu'à une minute de son déroulé (pour tester vite). */
  eventSeek(serverId: string, account: Account, eventId: string, toMinutes: number): void {
    const name = this.require(serverId).world.events?.find((e) => e.id === eventId)?.name ?? eventId;
    const events = this.control(serverId, account, `Événement « ${name} » avancé à ${Math.round(toMinutes)} min`, (e) => e.eventSeek(eventId, toMinutes));
    this.platform.logActivity(serverId, null, null, `⏩ « ${name} » avancé à ${Math.round(toMinutes)} min par ${account.displayName}`);
    this.dispatch(serverId, events);
  }

  setEventAuto(serverId: string, account: Account, eventId: string, auto: boolean): void {
    const name = this.require(serverId).world.events?.find((e) => e.id === eventId)?.name ?? eventId;
    this.control(serverId, account, `Programmation de « ${name} » ${auto ? 'activée' : 'coupée'}`, (e) => e.setEventAuto(eventId, auto));
  }

  setWeather(serverId: string, account: Account, value: string, minutes?: number): void {
    const events = this.control(serverId, account, `Météo imposée : ${value}${minutes ? ` pour ${minutes} min` : ''}`, (e) => e.setWeather(value, minutes));
    this.dispatch(serverId, events);
  }

  setWeatherAuto(serverId: string, account: Account, auto: boolean): void {
    this.control(serverId, account, `Météo automatique ${auto ? 'reprise' : 'suspendue'}`, (e) => e.setWeatherAuto(auto));
  }

  // -------------------------------------------------------------------------
  // Interventions (Studio)
  // -------------------------------------------------------------------------

  adminApply(serverId: string, account: Account, playerId: string, actions: Action[], reason?: string): string {
    const engine = this.require(serverId);
    let summary: string;
    try {
      summary = engine.adminApply(playerId, undefined, actions);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    const label = describeActions(actions);
    this.platform.audit(serverId, account.id, 'player.intervention', `${this.playerName(serverId, playerId)} : ${label}${reason ? ` (${reason})` : ''}`, { playerId, actions });
    this.platform.logActivity(serverId, playerId, null, `🛠️ Intervention de ${account.displayName} : ${label}`);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  adminQuest(serverId: string, account: Account, playerId: string, cmd: 'complete' | 'abandon' | 'assign', questId?: string): string {
    const engine = this.require(serverId);
    let summary: string;
    try {
      summary = engine.adminQuest(playerId, cmd, questId);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'player.intervention', `${this.playerName(serverId, playerId)} : ${summary}`, { playerId, quest: { cmd, questId } });
    this.platform.logActivity(serverId, playerId, null, `🛠️ Intervention de ${account.displayName} : ${summary}`);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  /** Carte : interventions du Studio (révéler, terminer un chantier, retirer une page du Livre). */
  adminMap(serverId: string, account: Account, cmd: { kind: 'reveal'; player: string; x: number; y: number; radius?: number } | { kind: 'finish'; x: number; y: number } | { kind: 'book.remove'; entry: string }): string {
    const engine = this.require(serverId);
    let summary: string;
    let events: EngineEvent[] = [];
    try {
      if (cmd.kind === 'reveal') summary = `${this.playerName(serverId, cmd.player)} : ${engine.adminReveal(cmd.player, cmd.x, cmd.y, cmd.radius ?? 0)}`;
      else if (cmd.kind === 'finish') ({ summary, events } = engine.adminFinishSite(cmd.x, cmd.y));
      else summary = engine.adminBookRemove(cmd.entry);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'map.intervention', summary, cmd);
    this.platform.logActivity(serverId, null, null, `🛠️ Intervention de ${account.displayName} : ${summary}`);
    this.dispatch(serverId, events);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  adminStock(serverId: string, account: Account, building: string, inventory: string, item: string, qty: number): string {
    const engine = this.require(serverId);
    let summary: string;
    try {
      summary = engine.adminStock(building, inventory, item, qty);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    this.platform.audit(serverId, account.id, 'stock.intervention', summary, { building, inventory, item, qty });
    this.platform.logActivity(serverId, null, building, `🛠️ Intervention de ${account.displayName} : ${summary}`);
    this.emit({ type: 'changed', serverId });
    return summary;
  }

  setVariable(serverId: string, account: Account, variable: string, value: string | number): void {
    const engine = this.require(serverId);
    try {
      engine.setVariable(variable, value);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    this.persist(serverId);
    const def = engine.world.variables.find((v) => v.id === variable);
    const label = def?.options?.find((o) => o.value === value)?.label ?? value;
    this.platform.audit(serverId, account.id, 'world.variable', `${def?.name ?? variable} → ${label}`);
    this.platform.logActivity(serverId, null, null, `🎭 ${def?.name ?? variable} : ${label}`);
    this.emit({ type: 'changed', serverId });
  }

  private playerName(serverId: string, playerId: string) {
    return this.platform.playerMeta(serverId).get(playerId)?.name ?? playerId;
  }
}

export function describeActions(actions: Action[]): string {
  return actions
    .map((a) => {
      switch (a.type) {
        case 'stat.add':
          return `${a.stat} ${a.amount >= 0 ? '+' : ''}${a.amount}`;
        case 'stat.set':
          return `${a.stat} = ${a.value}`;
        case 'item.give':
          return `+${a.qty} ${a.item}`;
        case 'item.take':
          return `−${a.qty} ${a.item}`;
        case 'job.join':
          return `métier ${a.job}`;
        case 'job.leave':
          return `quitte ${a.job ?? 'son métier'}`;
        case 'job.setLevel':
          return `${a.job} niveau ${a.level}`;
        case 'job.xp':
          return `${a.job} +${a.amount} XP`;
        case 'modifier.apply':
          return `bonus ${a.modifier}`;
        case 'variable.set':
          return `${a.variable} = ${a.value}`;
        case 'audio.play':
          return `son ${a.sound}`;
      }
    })
    .join(', ');
}
