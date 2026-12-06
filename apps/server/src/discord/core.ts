/**
 * Bot principal KingdomEngine : un seul bot pour tous les serveurs Discord.
 * Chaque serveur Discord est relié à un monde. Aucune règle de jeu ici :
 * accès aux bâtiments par le salon vocal, panneau d'entrée, interfaces personnelles, rafraîchissement.
 * Aucune commande slash : tout se fait au clic (voir access.ts).
 */
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  type ButtonInteraction,
  type CategoryChannel,
  type VoiceChannel,
  type Guild,
  type Interaction,
  type Message,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type OverwriteResolvable,
  type PermissionOverwriteOptions,
  type TextChannel,
  type VoiceState,
} from 'discord.js';
import type { Platform } from '../platform.ts';
import type { Runtimes } from '../runtime.ts';
import type { DiscordBridge, DiscordCheck, GuildChannel } from '../bridges.ts';
import type { BuildingChannels } from '../voice/planner.ts';
import { COMPONENTS_V2_FLAG, toDiscord } from './render.ts';
import {
  OATH_MARKER,
  PLAYER_ACCESS,
  categoryName,
  entrancePanel,
  isOath,
  oathChannelOverwrites,
  oathPanel,
  oathRequired,
  panelCleanup,
  parseEnter,
  reconcileAccess,
  textChannelBase,
  voiceMove,
  voiceOverwrites,
  channelTokens,
  type Overwrite,
} from './access.ts';
import { splitMessage } from './split.ts';
import { nearOverwrites, removedBuildings } from './access.ts';

const EPHEMERAL = 64;
/** Un jeton d'interaction Discord vit 15 minutes : au-delà, on ne peut plus modifier ni effacer l'interface. */
const TOKEN_MS = 14 * 60_000;

type Player = { id: string; name: string; avatarUrl: string };

/** Interface personnelle ouverte (message éphémère d'un joueur). */
interface Live {
  serverId: string;
  userId: string;
  buildingId: string;
  /** Dernière interaction reçue : son jeton permet de modifier ou d'effacer le message. */
  interaction: MessageComponentInteraction | ModalSubmitInteraction;
  tokenAt: number;
  json: string;
  revision: number;
  wakeAt: number | null;
  busy: boolean;
}

/** Convertit des masques de permissions en options discord.js. */
function permOptions(allow: bigint, deny: bigint): PermissionOverwriteOptions {
  const out: PermissionOverwriteOptions = {};
  for (const [name, bit] of Object.entries(PermissionFlagsBits)) {
    if (allow & bit) (out as Record<string, boolean>)[name] = true;
    else if (deny & bit) (out as Record<string, boolean>)[name] = false;
  }
  return out;
}

export class CoreBot implements DiscordBridge {
  readonly client: Client;
  private readonly platform: Platform;
  private readonly runtimes: Runtimes;
  private readonly token: string;
  private readonly live = new Map<string, Live>();
  /** Fenêtres de saisie ouvertes : identifiants des champs, dans l'ordre attendu par le moteur. */
  private readonly modals = new Map<string, string[]>();
  /** Dernier panneau publié par salon texte (évite de toucher Discord quand rien n'a changé). */
  private readonly panels = new Map<string, string>();
  private readonly syncing = new Map<string, Promise<void>>();
  private lastError?: string;
  /** Prévenu quand l'occupation des salons vocaux change (pour les Voice Workers). */
  onVoiceActivity?: () => void;
  /** Comptes des Voice Workers (autorisés dans les salons vocaux réservés aux habitants). */
  voiceBotIds: () => string[] = () => [];

  constructor(platform: Platform, runtimes: Runtimes, token: string) {
    this.platform = platform;
    this.runtimes = runtimes;
    this.token = token;
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages] });
  }

  async start(): Promise<void> {
    const c = this.client;
    c.once(Events.ClientReady, async (ready) => {
      console.log(`✅ Bot principal connecté : ${ready.user.tag} (${ready.guilds.cache.size} serveur(s) Discord)`);
      for (const s of this.platform.allServers())
        if (s.guildId) await this.syncBuildings(s.id, true).catch((e) => console.warn(`Bâtiments de ${s.id} :`, e.message));
      setInterval(() => void this.refreshAll().catch((e) => console.error(e)), 1000);
    });
    c.on(Events.GuildCreate, (g) => {
      const s = this.platform.serverByGuild(g.id);
      console.log(`➕ Ajouté au serveur Discord ${g.name}${s ? ` (monde ${s.id})` : ' — aucun monde associé'}`);
      if (s) void this.syncBuildings(s.id, true).catch(() => {});
    });
    c.on(Events.InteractionCreate, (i) => void this.onInteraction(i).catch((e) => console.error('Interaction :', e)));
    c.on(Events.VoiceStateUpdate, (before, after) => {
      void this.onVoiceState(before, after).catch((e) => console.warn('Accès vocal :', e.message));
      this.onVoiceActivity?.();
    });
    c.on(Events.MessageCreate, (m) => void this.onMessage(m).catch(() => {}));
    c.on(Events.Error, (e) => (this.lastError = e.message));
    this.runtimes.on((sig) => {
      // Une publication met à jour les panneaux d'entrée.
      if (sig.type === 'reloaded') void this.syncBuildings(sig.serverId).catch(() => {});
      // Annonces des événements et de la météo dans le salon choisi.
      const nearDone = new Map<string, Promise<unknown>>();
      if (sig.type === 'engine')
        for (const e of sig.events) {
          if (e.type === 'announce') void this.announce(sig.serverId, e.text).catch((err) => console.warn('Annonce :', err.message));
          // Bâtiment construit sur la carte : création de sa catégorie, de ses salons et de son panneau d'entrée.
          if (e.type === 'building.built') void this.openBuilt(sig.serverId, e.building).catch((err) => console.warn('Bâtiment construit :', err.message));
          // Bâtiment disparu : sa catégorie, son salon texte et son salon vocal sont supprimés.
          if (e.type === 'building.removed') void this.pruneRemoved(sig.serverId).catch((err) => console.warn('Bâtiment supprimé :', err.message));
          // Changement de région : rôle de la région (ses salons seuls visibles) et déplacement dans son salon vocal.
          if (e.type === 'player.zone') void this.onRegion(sig.serverId, e.player, e.zone, e.building).catch((err) => console.warn('Changement de région :', err.message));
          // Lieux « de près » : le joueur voit les salons des lieux à sa portée, plus les autres.
          // Un déplacement attend que les salons du joueur soient ouverts (lieu caché d'une expédition…).
          if (e.type === 'player.near') nearDone.set(e.player, this.onNear(sig.serverId, e.player, e.buildings).catch((err) => console.warn('Lieux proches :', err.message)));
          if (e.type === 'player.goto') void (nearDone.get(e.player) ?? Promise.resolve()).then(() => this.goto(sig.serverId, e.player, e.building)).catch((err) => console.warn('Déplacement vocal :', err.message));
          // Message privé demandé par le joueur (vente dans son échoppe…) : jamais bloquant, MP fermés = tant pis.
          if (e.type === 'player.dm') void this.dm(sig.serverId, e.player, e.text).catch((err) => console.warn('Message privé :', err.message));
          // Gazette du Royaume : publiée dans son salon, créé s'il manque.
          if (e.type === 'gazette') void this.postGazette(sig.serverId, e.text, e.channel).catch((err) => console.warn('Gazette :', err.message));
          // Nouveau Roi : rôle « 👑 Roi » donné au Roi et retiré à l'ancien.
          if (e.type === 'king') void this.syncKing(sig.serverId, e.player, e.previous).catch((err) => console.warn('Rôle du Roi :', err.message));
        }
    });
    await c.login(this.token);
  }

  // -------------------------------------------------------------------------
  // DiscordBridge (utilisé par l'API du Studio)
  // -------------------------------------------------------------------------

  status() {
    return {
      configured: true,
      online: this.client.isReady(),
      tag: this.client.user?.tag,
      applicationId: this.client.application?.id ?? this.client.user?.id,
      error: this.lastError,
    };
  }

  inviteUrl(guildId?: string | null): string | null {
    const id = this.client.application?.id ?? this.client.user?.id;
    if (!id) return null;
    const perms =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.ReadMessageHistory |
      PermissionFlagsBits.ManageMessages |
      PermissionFlagsBits.EmbedLinks |
      PermissionFlagsBits.ManageChannels |
      PermissionFlagsBits.ManageRoles |
      PermissionFlagsBits.Connect |
      PermissionFlagsBits.MoveMembers;
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', id);
    url.searchParams.set('scope', 'bot');
    url.searchParams.set('permissions', perms.toString());
    if (guildId) {
      url.searchParams.set('guild_id', guildId);
      url.searchParams.set('disable_guild_select', 'true');
    }
    return url.toString();
  }

  async guild(guildId: string) {
    const g = this.client.guilds.cache.get(guildId);
    if (!g) return { inGuild: false, channels: [] as GuildChannel[] };
    const channels = await g.channels.fetch();
    const list: GuildChannel[] = [];
    for (const ch of channels.values()) {
      if (!ch) continue;
      const type = ch.type === ChannelType.GuildText ? 'text' : ch.type === ChannelType.GuildVoice ? 'voice' : ch.type === ChannelType.GuildCategory ? 'category' : null;
      if (type) list.push({ id: ch.id, name: ch.name, type, parentId: ch.parentId });
    }
    return { inGuild: true, name: g.name, members: g.memberCount, channels: list.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** Occupation (joueurs humains) des salons vocaux d'un serveur Discord. */
  /** Joueurs (pas les bots) présents dans un salon vocal. */
  voiceMembers(guildId: string, channelId: string): string[] {
    const g = this.client.guilds.cache.get(guildId);
    if (!g) return [];
    return [...g.voiceStates.cache.values()].filter((vs) => vs.channelId === channelId && !vs.member?.user.bot).map((vs) => vs.id);
  }

  occupancy(guildId: string): Map<string, number> {
    const out = new Map<string, number>();
    const g = this.client.guilds.cache.get(guildId);
    if (!g) return out;
    for (const vs of g.voiceStates.cache.values()) {
      if (!vs.channelId || vs.member?.user.bot) continue;
      out.set(vs.channelId, (out.get(vs.channelId) ?? 0) + 1);
    }
    return out;
  }

  /**
   * Crée ce qui manque : rôle des habitants et salon du serment (si le monde demande un serment),
   * puis, pour chaque bâtiment, sa propre catégorie avec son salon texte et son salon vocal.
   * Les salons existants sont déplacés dans la catégorie de leur bâtiment.
   */
  /** Un bâtiment vient d'être construit : ses salons sont créés et enregistrés, son panneau d'entrée posé. */
  private async openBuilt(serverId: string, buildingId: string) {
    const created = await this.provision(serverId, [buildingId]);
    this.platform.setSetting(serverId, 'discord.channels', { ...this.channelsOf(serverId), ...created });
    this.platform.audit(serverId, null, 'discord.provision', `Bâtiment construit sur la carte : salons créés pour ${buildingId}`);
    await this.syncBuildings(serverId, true);
  }

  async provision(serverId: string, buildingIds?: string[]): Promise<Record<string, BuildingChannels>> {
    const s = this.platform.server(serverId);
    if (!s?.guildId) throw new Error('Aucun serveur Discord associé.');
    const g = this.client.guilds.cache.get(s.guildId);
    if (!g) throw new Error('Le bot principal n’est pas encore sur ce serveur Discord : utilise le lien d’invitation.');
    const engine = this.runtimes.require(serverId);
    const world = engine.world;
    const known = this.channelsOf(serverId);
    const categories = this.platform.setting<Record<string, string>>(serverId, 'discord.categories', {});
    const role = oathRequired(world.onboarding) ? await this.ensurePlayerRole(g, serverId, world.onboarding.roleName) : null;
    const voiceRole = await this.ensureVoiceRole(g, serverId);
    const gated = this.resolve(g, voiceOverwrites(g.roles.everyone.id, role?.id ?? null, this.client.user!.id, this.voiceBotIds(), voiceRole));
    const zoneRoles = await this.ensureZoneRoles(g, serverId);
    if (oathRequired(world.onboarding)) {
      // Catégorie d'accueil du monde, avec le salon du serment, visible de tous.
      const welcome = await this.ensureCategory(g, serverId, 'discord.category', `🏰 ${world.name}`, []);
      const oath = await this.ensureChannel(g, this.platform.setting<string | null>(serverId, 'discord.oathChannel', null) ?? undefined, world.onboarding.channelName || 'serment', ChannelType.GuildText, welcome, this.resolve(g, oathChannelOverwrites(g.roles.everyone.id, this.client.user!.id)));
      this.platform.setSetting(serverId, 'discord.oathChannel', oath);
    }
    const out: Record<string, BuildingChannels> = {};
    for (const b of world.buildings) {
      if (buildingIds?.length && !buildingIds.includes(b.id)) continue;
      // Bâtiment d'un plan de la carte pas encore construit : pas de salons.
      if (engine.isUnbuilt(b.id)) continue;
      // Chaque bâtiment a sa catégorie : son salon texte et son salon vocal se suivent.
      const access = this.accessOf(g, serverId, b.id, zoneRoles, role?.id ?? null, voiceRole, gated);
      const cat = await this.ensureCategory(g, serverId, null, categoryName(b), access.overwrites, categories[b.id]);
      categories[b.id] = cat;
      const label = `${b.emoji ? b.emoji + '・' : ''}${b.name}`.slice(0, 90);
      // Le salon texte naît caché et en lecture seule : seul le salon vocal y donne accès.
      const text = await this.ensureChannel(g, known[b.id]?.text, label, ChannelType.GuildText, cat, this.baseOverwrites(g));
      const voice = await this.ensureChannel(g, known[b.id]?.voice, label, ChannelType.GuildVoice, cat, access.overwrites);
      out[b.id] = { text, voice };
    }
    this.platform.setSetting(serverId, 'discord.categories', categories);
    if (world.gazette && world.gazette.enabled !== false) await this.ensureGazette(g, serverId, world.gazette.channel ?? 'la-gazette-du-royaume');
    const king = this.runtimes.engine(serverId)?.snapshot().king;
    if (king) await this.syncKing(serverId, king.player).catch((err) => console.warn('Rôle du Roi :', (err as Error).message));
    return out;
  }

  /**
   * Rôle « 👑 Roi » : doré, affiché à part dans la liste des membres, porté par le seul Roi. Créé s'il manque ;
   * retiré à l'ancien Roi (et à quiconque le porterait encore).
   */
  private async syncKing(serverId: string, player: string | null, previous?: string) {
    const g = this.guildOf(serverId);
    if (!g || !this.client.isReady()) return;
    const known = this.platform.setting<string | null>(serverId, 'discord.kingRole', null);
    let role = (known && g.roles.cache.get(known)) || g.roles.cache.find((r) => r.name === '👑 Roi');
    if (!role && !player) return;
    if (!role) role = await g.roles.create({ name: '👑 Roi', color: 0xe0b04f, hoist: true, mentionable: false, permissions: [], reason: 'KingdomEngine : le Roi du Royaume' });
    this.platform.setSetting(serverId, 'discord.kingRole', role.id);
    const holders = new Set<string>([...role.members.keys()]);
    if (previous) holders.add(previous);
    for (const id of holders) {
      if (id === player) continue;
      const m = await g.members.fetch(id).catch(() => null);
      if (m?.roles.cache.has(role.id)) await m.roles.remove(role, 'KingdomEngine : ce n’est plus le Roi').catch(() => undefined);
    }
    if (player) {
      const m = await g.members.fetch(player).catch(() => null);
      if (m && !m.roles.cache.has(role.id)) await m.roles.add(role, 'KingdomEngine : couronné Roi du Royaume');
    }
  }

  /**
   * Salon de la gazette : lisible par tous, en lecture seule. Retrouvé par son identifiant, sinon par son nom,
   * sinon créé (dans la catégorie d'accueil du monde s'il y en a une).
   */
  private async ensureGazette(g: Guild, serverId: string, name: string): Promise<string> {
    const known = this.platform.setting<string | null>(serverId, 'discord.gazetteChannel', null);
    const found = (known && g.channels.cache.get(known)) || g.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name === name);
    if (found) {
      this.platform.setSetting(serverId, 'discord.gazetteChannel', found.id);
      return found.id;
    }
    const welcome = this.platform.setting<string | null>(serverId, 'discord.category', null);
    const parent = welcome && g.channels.cache.get(welcome)?.type === ChannelType.GuildCategory ? welcome : undefined;
    const ch = await g.channels.create({ name, type: ChannelType.GuildText, parent, topic: 'Chaque soir, le récit de la journée dans le Royaume.', permissionOverwrites: this.resolve(g, oathChannelOverwrites(g.roles.everyone.id, this.client.user!.id)), reason: 'KingdomEngine : salon de la gazette' });
    this.platform.setSetting(serverId, 'discord.gazetteChannel', ch.id);
    return ch.id;
  }

  /** Publie une édition de la gazette, découpée en messages de moins de 2000 caractères. */
  private async postGazette(serverId: string, text: string, name: string) {
    const g = this.guildOf(serverId);
    if (!g || !this.client.isReady()) return;
    const id = await this.ensureGazette(g, serverId, name);
    const ch = g.channels.cache.get(id);
    if (!ch?.isTextBased() || !('send' in ch)) return;
    for (const part of splitMessage(this.links(serverId, text), 1900)) await ch.send({ content: part, allowedMentions: { parse: [] } });
  }

  private resolve(_g: Guild, list: Overwrite[]): OverwriteResolvable[] {
    return list.map((o) => ({ id: o.id, type: o.type === 'role' ? 0 : 1, allow: o.allow, deny: o.deny }));
  }

  /**
   * Rôle des Voice Workers (« 🎙️ Voix KingdomEngine ») : retrouvé ou créé, puis donné à chaque worker présent
   * sur le serveur Discord. Il leur permet de voir et de rejoindre les salons des bâtiments, même réservés ou privés.
   * Sans droit « Gérer les rôles » pour le bot principal : rien n'est bloqué, les autorisations par worker restent.
   */
  private async ensureVoiceRole(g: Guild, serverId: string): Promise<string | null> {
    const name = '🎙️ Voix KingdomEngine';
    try {
      const known = this.platform.setting<string | null>(serverId, 'discord.voiceRole', null);
      let role = (known && (await g.roles.fetch(known).catch(() => null))) || g.roles.cache.find((r) => r.name === name) || null;
      const perms = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect | PermissionFlagsBits.Speak;
      if (!role) role = await g.roles.create({ name, permissions: perms, mentionable: false, hoist: false, reason: 'KingdomEngine : rôle des Voice Workers' });
      this.platform.setSetting(serverId, 'discord.voiceRole', role.id);
      for (const id of this.voiceBotIds()) {
        const m = await g.members.fetch(id).catch(() => null);
        if (m && !m.roles.cache.has(role.id)) await m.roles.add(role, 'KingdomEngine : Voice Worker').catch((e) => console.warn(`Rôle des Voice Workers pour ${m.user.tag} :`, e.message));
      }
      return role.id;
    } catch (e) {
      console.warn('Rôle des Voice Workers :', (e as Error).message);
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Régions (déplacement « marche ») : un rôle par région, qui seul montre les salons de la région
  // -------------------------------------------------------------------------

  /** Rôles de région (« 📍 La Forêt profonde ») : retrouvés ou créés. Vide si le monde n'a pas de salons par région. */
  private async ensureZoneRoles(g: Guild, serverId: string): Promise<Record<string, string>> {
    const engine = this.runtimes.require(serverId);
    if (!engine.regionChannels()) return {};
    const known = this.platform.setting<Record<string, string>>(serverId, 'discord.zoneRoles', {});
    const out: Record<string, string> = {};
    for (const z of engine.world.map?.zones ?? []) {
      const name = `📍 ${z.name}`.slice(0, 100);
      const id = known[z.id];
      let role = (id && (await g.roles.fetch(id).catch(() => null))) || g.roles.cache.find((r) => r.name === name) || null;
      if (!role) role = await g.roles.create({ name, permissions: [], mentionable: false, hoist: false, reason: 'KingdomEngine : rôle de région (on ne voit que les salons de sa région)' });
      else if (role.name !== name) await role.setName(name).catch(() => {});
      out[z.id] = role.id;
    }
    this.platform.setSetting(serverId, 'discord.zoneRoles', out);
    return out;
  }

  /** Rôles du jeu (habitants, Voice Workers, régions) : aucun ne doit ouvrir un salon texte de bâtiment. */
  private gameRoles(serverId: string): Set<string> {
    const ids = [
      this.platform.setting<string | null>(serverId, 'discord.playerRole', null),
      this.platform.setting<string | null>(serverId, 'discord.voiceRole', null),
      ...Object.values(this.platform.setting<Record<string, string>>(serverId, 'discord.zoneRoles', {})),
    ];
    return new Set(ids.filter((x): x is string => !!x));
  }

  /**
   * Accès au salon vocal et à la catégorie d'un bâtiment : celui d'une région est réservé au rôle de la région
   * (et plus au rôle des habitants) ; les autres restent ouverts aux habitants. `drop` : rôles à retirer.
   */
  private accessOf(g: Guild, serverId: string, buildingId: string, zoneRoles: Record<string, string>, playerRole: string | null, voiceRole: string | null, gated: OverwriteResolvable[]) {
    const engine = this.runtimes.require(serverId);
    const zone = engine.zoneOfBuilding(buildingId);
    const all = Object.values(zoneRoles);
    // Sans serment, personne n'a encore de rôle à l'arrivée : la région de départ reste visible de tous.
    const origin = engine.world.map ? engine.zoneOfPlayer('\u0000') : undefined;
    const zr = zone && !(!oathRequired(engine.world.onboarding) && zone === origin) ? zoneRoles[zone] : undefined;
    if (!zr) return { overwrites: gated, role: playerRole, drop: all };
    return {
      overwrites: this.resolve(g, voiceOverwrites(g.roles.everyone.id, zr, this.client.user!.id, this.voiceBotIds(), voiceRole)),
      role: zr,
      drop: [...(playerRole ? [playerRole] : []), ...all.filter((id) => id !== zr)],
    };
  }

  /** Donne au membre le rôle de sa région et retire les autres ; `between` s'exécute entre les deux (déplacement). */
  private async setRegion(g: Guild, serverId: string, memberId: string, zoneId: string | undefined, between?: () => Promise<void>) {
    const roles = this.platform.setting<Record<string, string>>(serverId, 'discord.zoneRoles', {});
    if (!Object.keys(roles).length) {
      await between?.();
      return;
    }
    const member = await g.members.fetch(memberId).catch(() => null);
    if (!member) return;
    const want = zoneId ? roles[zoneId] : undefined;
    if (want && !member.roles.cache.has(want)) await member.roles.add(want, 'KingdomEngine : arrivée dans la région');
    await between?.();
    const drop = Object.values(roles).filter((id) => id !== want && member.roles.cache.has(id));
    if (drop.length) await member.roles.remove(drop, 'KingdomEngine : départ de la région');
  }

  private guildOf(serverId: string): Guild | undefined {
    const s = this.platform.server(serverId);
    return s?.guildId ? this.client.guilds.cache.get(s.guildId) : undefined;
  }

  /** Changement de région : nouveau rôle, déplacement dans le salon vocal de la région, ancien rôle retiré. */
  private async onRegion(serverId: string, playerId: string, zone: string, building?: string) {
    const g = this.guildOf(serverId);
    if (!g) return;
    await this.setRegion(g, serverId, playerId, zone, async () => {
      if (building) await this.moveMember(g, serverId, playerId, building);
    });
  }

  /** Lieux « de près » : ouvre au joueur les salons des lieux à sa portée, ferme ceux qu'il a quittés. */
  private async onNear(serverId: string, playerId: string, near: string[]) {
    const g = this.guildOf(serverId);
    const engine = this.runtimes.engine(serverId);
    if (!g || !engine || !this.client.isReady()) return;
    const channels = this.channelsOf(serverId);
    const categories = this.platform.setting<Record<string, string>>(serverId, 'discord.categories', {});
    for (const b of engine.world.buildings) {
      if (!engine.isProximity(b.id)) continue;
      const open = near.includes(b.id);
      for (const id of [categories[b.id], channels[b.id]?.voice]) {
        const ch = id ? g.channels.cache.get(id) : undefined;
        if (!ch || (ch.type !== ChannelType.GuildCategory && ch.type !== ChannelType.GuildVoice)) continue;
        const has = ch.permissionOverwrites.cache.get(playerId);
        if (open && !has?.allow.has(PermissionFlagsBits.ViewChannel)) await ch.permissionOverwrites.edit(playerId, { ViewChannel: true, Connect: true, Speak: true }, { reason: 'KingdomEngine : lieu à portée', type: 1 });
        else if (!open && has) await ch.permissionOverwrites.delete(playerId, 'KingdomEngine : lieu hors de portée');
      }
    }
  }

  /** Message privé à un joueur, signé du nom du monde. */
  private async dm(serverId: string, playerId: string, text: string) {
    if (!this.client.isReady()) return;
    const world = this.runtimes.engine(serverId)?.world.name ?? 'KingdomEngine';
    const user = await this.client.users.fetch(playerId);
    await user.send({ content: `${this.links(serverId, text)}\n-# ${world}`.slice(0, 2000), allowedMentions: { parse: [] } });
  }

  /** Entrer dans un lieu depuis la carte : déplacement dans son salon vocal. */
  private async goto(serverId: string, playerId: string, building: string) {
    const g = this.guildOf(serverId);
    if (g) await this.moveMember(g, serverId, playerId, building);
  }

  /** Déplace un membre connecté en vocal dans le salon vocal d'un bâtiment (droit « Déplacer des membres »). */
  private async moveMember(g: Guild, serverId: string, memberId: string, building: string): Promise<string> {
    const voice = this.channelsOf(serverId)[building]?.voice;
    const vs = g.voiceStates.cache.get(memberId);
    if (!voice) return this.moveFailed(serverId, memberId, building, 'ce lieu n’a pas de salon vocal (Discord & voix → Créer les salons)');
    if (!vs?.channelId) return 'pas connecté·e en vocal : rien à déplacer';
    if (vs.channelId === voice) return 'déjà dans le bon salon';
    if (g.members.me && !g.members.me.permissions.has(PermissionFlagsBits.MoveMembers)) {
      this.lastError = 'Le bot principal n’a pas le droit « Déplacer des membres » : les joueurs ne sont pas emmenés dans le salon de leur région.';
      return this.moveFailed(serverId, memberId, building, 'le bot n’a pas le droit « Déplacer des membres »');
    }
    try {
      await vs.setChannel(voice, 'KingdomEngine : déplacement sur la carte');
      return 'emmené·e dans le salon';
    } catch (e) {
      return this.moveFailed(serverId, memberId, building, (e as Error).message);
    }
  }

  private moveFailed(serverId: string, memberId: string, building: string, why: string): string {
    const name = this.runtimes.engine(serverId)?.world.buildings.find((b) => b.id === building)?.name ?? building;
    console.warn(`Déplacement vocal vers ${building} :`, why);
    this.platform.logActivity(serverId, memberId, building, `⚠️ Impossible d’emmener ce joueur dans le salon « ${name} » : ${why}.`);
    return `échec : ${why}`;
  }

  /** Secours (Studio) : rôle de la région où il se trouve, puis salon vocal de cette région. */
  async resyncPlayer(serverId: string, playerId: string): Promise<string> {
    const g = this.guildOf(serverId);
    if (!g) throw new Error('Le bot principal n’est pas sur le serveur Discord de ce monde.');
    const engine = this.runtimes.require(serverId);
    await this.ensureZoneRoles(g, serverId);
    const zone = engine.zoneOfPlayer(playerId);
    const def = engine.world.map?.zones?.find((z) => z.id === zone);
    let moved = 'pas de salon de région';
    await this.setRegion(g, serverId, playerId, zone, async () => {
      if (def?.building) moved = await this.moveMember(g, serverId, playerId, def.building);
    });
    return def ? `rôle « 📍 ${def.name} » donné ; ${moved}` : 'aucune région sur cette carte';
  }

  /** Bilan Discord du monde : connexion, droits du bot, ordre des rôles, rôles de région, salons. */
  async diagnose(serverId: string): Promise<DiscordCheck[]> {
    const out: DiscordCheck[] = [];
    if (!this.client.isReady()) return [{ level: 'error', label: 'Bot principal hors ligne', detail: this.lastError }];
    const g = this.guildOf(serverId);
    if (!g) return [{ level: 'error', label: 'Le bot principal n’est pas sur le serveur Discord de ce monde', detail: 'Utilise le lien d’invitation de la page Discord & voix.' }];
    out.push({ level: 'ok', label: `Connecté à ${g.name}` });
    const me = g.members.me;
    const need: [bigint, string, boolean][] = [
      [PermissionFlagsBits.ManageChannels, 'Gérer les salons', true],
      [PermissionFlagsBits.ManageRoles, 'Gérer les rôles', true],
      [PermissionFlagsBits.MoveMembers, 'Déplacer des membres (emmener les joueurs dans le salon de leur région)', false],
      [PermissionFlagsBits.ManageMessages, 'Gérer les messages', false],
    ];
    for (const [bit, label, critical] of need) {
      const ok = !!me?.permissions.has(bit);
      out.push({ level: ok ? 'ok' : critical ? 'error' : 'warning', label: `Droit « ${label} »`, detail: ok ? undefined : 'Paramètres du serveur Discord → Rôles → rôle du bot : coche ce droit.' });
    }
    const engine = this.runtimes.engine(serverId);
    if (!engine) return [...out, { level: 'warning', label: 'Aucune version publiée' }];
    const top = me?.roles.highest.position ?? 0;
    const playerRole = this.platform.setting<string | null>(serverId, 'discord.playerRole', null);
    const zoneRoles = this.platform.setting<Record<string, string>>(serverId, 'discord.zoneRoles', {});
    for (const [label, id] of [['Rôle des habitants', playerRole], ...Object.entries(zoneRoles).map(([z, id]) => [`Rôle de région ${engine.world.map?.zones?.find((x) => x.id === z)?.name ?? z}`, id])] as [string, string | null][]) {
      if (!id) continue;
      const role = g.roles.cache.get(id);
      if (!role) out.push({ level: 'error', label: `${label} introuvable`, detail: 'Discord & voix → Créer les salons le recrée.' });
      else if (role.position >= top) out.push({ level: 'error', label: `${label} placé au-dessus du rôle du bot`, detail: 'Le bot ne peut pas le donner : remonte le rôle du bot au-dessus dans la liste des rôles.' });
      else out.push({ level: 'ok', label: `${label} : ${role.name}` });
    }
    if (engine.regionChannels() && !Object.keys(zoneRoles).length) out.push({ level: 'warning', label: 'Rôles de région pas encore créés', detail: 'Discord & voix → Créer les salons.' });
    const channels = this.channelsOf(serverId);
    const forbidden = this.gameRoles(serverId);
    let missing = 0;
    let open = 0;
    for (const b of engine.world.buildings) {
      if (engine.isUnbuilt(b.id)) continue;
      const c = channels[b.id];
      if (!c?.text || !c.voice || !g.channels.cache.has(c.text) || !g.channels.cache.has(c.voice)) {
        missing++;
        continue;
      }
      const t = g.channels.cache.get(c.text);
      if (t && 'permissionOverwrites' in t && [...t.permissionOverwrites.cache.values()].some((o) => o.type === 0 && (forbidden.has(o.id) || (o.id !== g.roles.everyone.id && o.allow.has(PermissionFlagsBits.ViewChannel))))) open++;
    }
    out.push(missing ? { level: 'warning', label: `${missing} lieu(x) sans salons`, detail: 'Discord & voix → Créer les salons.' } : { level: 'ok', label: 'Chaque lieu a son salon texte et son salon vocal' });
    out.push(open ? { level: 'warning', label: `${open} salon(s) texte ouvert(s) à un rôle`, detail: 'Discord & voix → « Remettre les salons en ordre » les referme.' } : { level: 'ok', label: 'Salons texte fermés : seuls les joueurs présents en vocal les voient' });
    const king = engine.snapshot().king;
    if (king) {
      const rid = this.platform.setting<string | null>(serverId, 'discord.kingRole', null);
      const role = rid ? g.roles.cache.get(rid) : undefined;
      out.push(role?.members.has(king.player) ? { level: 'ok', label: `Rôle « 👑 Roi » porté par ${king.name}` } : { level: 'warning', label: `${king.name} n’a pas encore le rôle « 👑 Roi »`, detail: 'Il est donné avec « Créer les salons », ou en le désignant de nouveau dans La Couronne. Le bot doit pouvoir gérer les rôles, et son rôle doit être au-dessus de « 👑 Roi ».' });
    } else out.push({ level: 'warning', label: 'Aucun Roi désigné', detail: 'Studio › La Couronne › Le Roi.' });
    if (engine.world.gazette && engine.world.gazette.enabled !== false) {
      const gid = this.platform.setting<string | null>(serverId, 'discord.gazetteChannel', null);
      out.push(gid && g.channels.cache.has(gid) ? { level: 'ok', label: 'Salon de la gazette prêt' } : { level: 'warning', label: 'Salon de la gazette pas encore créé', detail: 'Il sera créé à la première édition, ou tout de suite avec « Créer les salons ».' });
    }
    if (this.lastError) out.push({ level: 'warning', label: 'Dernière erreur du bot', detail: this.lastError });
    return out;
  }

  /** Rôle donné par le serment (retrouvé par son identifiant, sinon par son nom, sinon créé). */
  private async ensurePlayerRole(g: Guild, serverId: string, name: string) {
    const known = this.platform.setting<string | null>(serverId, 'discord.playerRole', null);
    let role = (known && (await g.roles.fetch(known).catch(() => null))) || g.roles.cache.find((r) => r.name === name) || null;
    if (!role) role = await g.roles.create({ name: name.slice(0, 100), permissions: [], mentionable: false, reason: 'KingdomEngine : rôle des habitants (serment)' });
    else if (role.name !== name) await role.setName(name.slice(0, 100)).catch(() => {});
    this.platform.setSetting(serverId, 'discord.playerRole', role.id);
    return role;
  }

  /**
   * Met les salons des bâtiments en conformité : salon texte caché et en lecture seule,
   * accès des joueurs présents dans le salon vocal, panneau d'entrée à jour, salon nettoyé.
   * Retire aussi d'éventuelles commandes slash laissées par une ancienne version.
   */
  syncBuildings(serverId: string, force = false): Promise<void> {
    // Une synchronisation à la fois par serveur : deux publications rapprochées ne dupliquent pas les panneaux.
    const prev = this.syncing.get(serverId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => this.doSyncBuildings(serverId, force));
    this.syncing.set(serverId, next);
    return next;
  }

  /**
   * Salons des bâtiments qui n'existent plus (retirés du monde, ou plus construits après une réinitialisation) :
   * leur catégorie, leur salon texte et leur salon vocal sont supprimés, et oubliés. Les salons créés à la main,
   * que KingdomEngine ne connaît pas, ne sont jamais touchés.
   */
  async pruneRemoved(serverId: string): Promise<string[]> {
    const s = this.platform.server(serverId);
    const engine = this.runtimes.engine(serverId);
    const g = s?.guildId && this.client.isReady() ? this.client.guilds.cache.get(s.guildId) : undefined;
    if (!g || !engine) return [];
    const channels = { ...this.channelsOf(serverId) };
    const categories = { ...this.platform.setting<Record<string, string>>(serverId, 'discord.categories', {}) };
    const gone = removedBuildings([...new Set([...Object.keys(channels), ...Object.keys(categories)])], (id) => engine.world.buildings.some((b) => b.id === id), (id) => engine.isUnbuilt(id));
    for (const id of gone) {
      for (const cid of [channels[id]?.text, channels[id]?.voice, categories[id]]) {
        const ch = cid ? g.channels.cache.get(cid) : undefined;
        if (ch) await ch.delete('KingdomEngine : ce bâtiment n’existe plus').catch((e) => console.warn(`Suppression du salon ${cid} :`, (e as Error).message));
      }
      delete channels[id];
      delete categories[id];
    }
    if (gone.length) {
      this.platform.setSetting(serverId, 'discord.channels', channels);
      this.platform.setSetting(serverId, 'discord.categories', categories);
      this.platform.audit(serverId, null, 'discord.prune', `Salons supprimés (bâtiments disparus) : ${gone.join(', ')}`);
    }
    return gone;
  }

  private async doSyncBuildings(serverId: string, force: boolean): Promise<void> {
    const s = this.platform.server(serverId);
    if (!s?.guildId || !this.client.isReady()) return;
    const g = this.client.guilds.cache.get(s.guildId);
    const engine = this.runtimes.engine(serverId);
    if (!g || !engine) return;
    // Les bâtiments disparus d'abord : leurs salons sont supprimés.
    await this.pruneRemoved(serverId).catch((e) => console.warn('Salons des bâtiments disparus :', (e as Error).message));
    if (force) {
      const cmds = await g.commands.fetch().catch(() => null);
      if (cmds?.size) await g.commands.set([]).catch(() => {});
    }
    const channels = this.channelsOf(serverId);
    const panelIds = this.platform.setting<Record<string, string>>(serverId, 'discord.panels', {});
    let changed = false;
    // Serment : panneau dans le salon d'arrivée.
    const ob = engine.world.onboarding;
    const oathId = this.platform.setting<string | null>(serverId, 'discord.oathChannel', null);
    if (oathRequired(ob) && oathId) {
      const ch = await g.channels.fetch(oathId).catch(() => null);
      if (ch?.type === ChannelType.GuildText) {
        const components = toDiscord(oathPanel(ob));
        const json = JSON.stringify(components);
        if (force || this.panels.get(oathId) !== json) {
          const id = await this.placePanel(ch, '__serment__', components, panelIds.__serment__, OATH_MARKER);
          if (id && panelIds.__serment__ !== id) {
            panelIds.__serment__ = id;
            changed = true;
          }
          this.panels.set(oathId, json);
        }
      }
    }
    // Catégories et salons vocaux : réservés aux habitants si le monde demande un serment.
    if (force) {
      const roleId = oathRequired(ob) ? this.platform.setting<string | null>(serverId, 'discord.playerRole', null) : null;
      const voiceRole = await this.ensureVoiceRole(g, serverId);
      const gated = this.resolve(g, voiceOverwrites(g.roles.everyone.id, roleId, this.client.user!.id, this.voiceBotIds(), voiceRole));
      const zoneRoles = await this.ensureZoneRoles(g, serverId).catch((e) => {
        console.warn('Rôles de région :', e.message);
        return {} as Record<string, string>;
      });
      const categories = this.platform.setting<Record<string, string>>(serverId, 'discord.categories', {});
      for (const b of engine.world.buildings) {
        // Lieu « de près » : caché à tous, ouvert aux seuls joueurs à portée.
        if (engine.isProximity(b.id)) {
          const near = engine.playerIds().filter((pid) => engine.nearOf(pid).includes(b.id));
          const base = this.resolve(g, nearOverwrites(g.roles.everyone.id, this.client.user!.id, this.voiceBotIds(), voiceRole, near));
          const managed = new Set([g.roles.everyone.id, ...(roleId ? [roleId] : []), ...(voiceRole ? [voiceRole] : []), ...Object.values(zoneRoles)]);
          for (const id of [categories[b.id], channels[b.id]?.voice]) {
            const ch = id ? await g.channels.fetch(id).catch(() => null) : null;
            if (!ch || (ch.type !== ChannelType.GuildCategory && ch.type !== ChannelType.GuildVoice)) continue;
            // Les autres rôles (administration…) sont gardés ; les permissions par joueur sont recalculées.
            const keep = [...ch.permissionOverwrites.cache.values()].filter((o) => o.type === 0 && !managed.has(o.id)).map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));
            await ch.permissionOverwrites.set([...base, ...keep], 'KingdomEngine : lieu visible seulement de près').catch((e) => console.warn(`Permissions de ${b.id} :`, e.message));
          }
          continue;
        }
        const access = this.accessOf(g, serverId, b.id, zoneRoles, roleId, voiceRole, gated);
        for (const id of [categories[b.id], channels[b.id]?.voice]) {
          const ch = id ? await g.channels.fetch(id).catch(() => null) : null;
          if (ch && (ch.type === ChannelType.GuildCategory || ch.type === ChannelType.GuildVoice)) await this.gate(g, ch, access.overwrites, access.role, voiceRole, access.drop).catch((e) => console.warn(`Permissions de ${b.id} :`, e.message));
        }
      }
      // Chaque joueur connu reçoit le rôle de la région où il se trouve.
      if (Object.keys(zoneRoles).length)
        for (const pid of engine.playerIds()) await this.setRegion(g, serverId, pid, engine.zoneOfPlayer(pid)).catch(() => {});
    }
    for (const b of engine.world.buildings) {
      const textId = channels[b.id]?.text;
      if (!textId) continue;
      // Bâtiment pas encore construit sur la carte : pas de panneau d'entrée.
      if (engine.isUnbuilt(b.id)) continue;
      const ch = await g.channels.fetch(textId).catch(() => null);
      if (!ch || ch.type !== ChannelType.GuildText) continue;
      const components = toDiscord(entrancePanel(b));
      const json = JSON.stringify(components);
      if (!force && this.panels.get(textId) === json) continue;
      await this.lockChannel(g, ch, channels[b.id]?.voice, serverId).catch((e) => console.warn(`Permissions de ${b.id} :`, e.message));
      const id = await this.placePanel(ch, b.id, components, panelIds[b.id]);
      if (id && panelIds[b.id] !== id) {
        panelIds[b.id] = id;
        changed = true;
      }
      this.panels.set(textId, json);
    }
    if (changed) this.platform.setSetting(serverId, 'discord.panels', panelIds);
  }

  private channelsOf(serverId: string) {
    return this.platform.setting<Record<string, BuildingChannels>>(serverId, 'discord.channels', {});
  }

  private baseOverwrites(g: Guild): OverwriteResolvable[] {
    return textChannelBase(g.roles.everyone.id, this.client.user!.id).map((o) => ({ id: o.id, type: o.type === 'role' ? 0 : 1, allow: o.allow, deny: o.deny }));
  }

  /** Permissions du salon texte : base + joueurs présents dans le salon vocal ; les autres rôles configurés sont conservés. */
  private async lockChannel(g: Guild, ch: TextChannel, voiceId: string | undefined, serverId: string) {
    const me = this.client.user!.id;
    const present = voiceId ? [...g.voiceStates.cache.values()].filter((v) => v.channelId === voiceId && !v.member?.user.bot).map((v) => v.id) : [];
    const current = [...ch.permissionOverwrites.cache.values()];
    const granted = current.filter((o) => o.type === 1 && o.id !== me).map((o) => o.id);
    const everyone = current.find((o) => o.id === g.roles.everyone.id);
    const { grant, revoke } = reconcileAccess({ granted, present, botId: me });
    // Rôles qui ne doivent jamais ouvrir le salon texte : seuls les joueurs présents dans le salon vocal le voient
    // (une catégorie synchronisée à la main dans Discord y recopie le rôle des habitants : on le retire).
    const forbidden = this.gameRoles(serverId);
    const leaked = current.some((o) => o.type === 0 && (forbidden.has(o.id) || (o.id !== g.roles.everyone.id && o.allow.has(PermissionFlagsBits.ViewChannel))));
    const baseOk = !leaked && !!everyone?.deny.has(PermissionFlagsBits.ViewChannel) && !!everyone?.deny.has(PermissionFlagsBits.SendMessages) && current.some((o) => o.id === me);
    if (baseOk && !grant.length && !revoke.length) return;
    const keep: OverwriteResolvable[] = current
      .filter((o) => o.type === 0 && o.id !== g.roles.everyone.id && !forbidden.has(o.id) && !o.allow.has(PermissionFlagsBits.ViewChannel))
      .map((o) => ({ id: o.id, type: 0, allow: o.allow.bitfield, deny: o.deny.bitfield }));
    const players: OverwriteResolvable[] = present.map((id) => ({ id, type: 1, allow: PLAYER_ACCESS.allow, deny: PLAYER_ACCESS.deny }));
    await ch.permissionOverwrites.set([...this.baseOverwrites(g), ...keep, ...players], 'KingdomEngine : accès par le salon vocal');
  }

  /** Garde un seul message dans le salon : le panneau d'entrée. */
  private async placePanel(ch: TextChannel, buildingId: string, components: unknown[], knownId?: string, marker?: string): Promise<string | null> {
    const fetched = await ch.messages.fetch({ limit: 50 }).catch(() => null);
    const messages = fetched ? [...fetched.values()] : [];
    const plan = panelCleanup(
      messages.map((m) => ({ id: m.id, authorId: m.author.id, text: JSON.stringify(m.components.map((c) => c.toJSON())) })),
      { botId: this.client.user!.id, buildingId, knownPanelId: knownId, marker },
    );
    let id = plan.keep;
    if (id) {
      const msg = fetched!.get(id)!;
      await msg.edit({ components: components as never, flags: COMPONENTS_V2_FLAG } as never).catch(() => (id = null));
    }
    if (!id) {
      const sent = await ch.send({ components: components as never, flags: COMPONENTS_V2_FLAG } as never);
      id = sent.id;
    }
    const remove = plan.remove.filter((x) => x !== id);
    if (remove.length) {
      await ch.bulkDelete(remove, true).catch(() => {});
      for (const x of remove) if (ch.messages.cache.has(x)) await ch.messages.delete(x).catch(() => {});
    }
    return id;
  }

  /** Catégorie retrouvée (réglage `key` ou identifiant connu), sinon créée ; renommée si besoin. */
  private async ensureCategory(g: Guild, serverId: string, key: string | null, name: string, permissionOverwrites: OverwriteResolvable[], knownId?: string): Promise<string> {
    const id = knownId ?? (key ? this.platform.setting<string | null>(serverId, key, null) : null);
    const existing = id ? g.channels.cache.get(id) : undefined;
    if (existing && existing.type === ChannelType.GuildCategory) {
      if (existing.name !== name) await existing.setName(name).catch(() => {});
      return existing.id;
    }
    const cat = await g.channels.create({ name: name.slice(0, 100), type: ChannelType.GuildCategory, permissionOverwrites, reason: 'KingdomEngine : catégorie' });
    if (key) this.platform.setSetting(serverId, key, cat.id);
    return cat.id;
  }

  /** Applique les permissions « habitants seulement » (ou les retire) à une catégorie ou un salon vocal. */
  private async gate(g: Guild, ch: CategoryChannel | VoiceChannel, gated: OverwriteResolvable[], roleId: string | null, voiceRole: string | null = null, drop: string[] = []) {
    const cur = ch.permissionOverwrites.cache;
    const everyoneHidden = !!cur.get(g.roles.everyone.id)?.deny.has(PermissionFlagsBits.ViewChannel);
    const bots = this.voiceBotIds();
    const workersOk = !voiceRole || !!cur.get(voiceRole)?.allow.has(PermissionFlagsBits.Connect);
    const dropped = !drop.some((id) => cur.has(id));
    if (dropped && (roleId ? everyoneHidden && cur.has(roleId) && workersOk && bots.every((id) => cur.has(id)) : !everyoneHidden && workersOk)) return;
    // Les autres permissions (rôles d'administration…) sont conservées ; sans serment, celles de @everyone aussi.
    const keep: OverwriteResolvable[] = [...cur.values()]
      .filter((o) => (roleId ? o.id !== g.roles.everyone.id : true) && o.id !== roleId && o.id !== voiceRole && o.id !== this.client.user!.id && !bots.includes(o.id) && !drop.includes(o.id))
      .map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));
    await ch.permissionOverwrites.set([...gated, ...keep], 'KingdomEngine : accès réservé aux habitants');
  }


  private async ensureChannel(
    g: Guild,
    existing: string | undefined,
    name: string,
    type: ChannelType.GuildText | ChannelType.GuildVoice,
    parent: string,
    permissionOverwrites?: OverwriteResolvable[],
  ): Promise<string> {
    const found = existing ? g.channels.cache.get(existing) : undefined;
    if (found && 'setParent' in found) {
      // Salon existant : rangé dans la catégorie de son bâtiment (sans toucher à ses permissions).
      if (found.parentId !== parent) await found.setParent(parent, { lockPermissions: false, reason: 'KingdomEngine : une catégorie par bâtiment' }).catch(() => {});
      return found.id;
    }
    const ch = await g.channels.create({ name, type, parent, permissionOverwrites, reason: 'KingdomEngine : salon de bâtiment' });
    return ch.id;
  }

  private async announce(serverId: string, text: string) {
    const channelId = this.platform.setting<string | null>(serverId, 'discord.announceChannel', null);
    if (!channelId || !this.client.isReady()) return;
    const ch = await this.client.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased() && 'send' in ch) await ch.send({ content: this.links(serverId, text).slice(0, 2000), allowedMentions: { parse: [] } });
  }

  /** Salons cités dans les textes ({salon.aide}) → liens Discord. */
  private links(serverId: string, text: string): string {
    return channelTokens(text, { aide: this.platform.setting<string | null>(serverId, 'discord.helpChannel', null) });
  }

  /** Rendu Discord d'une interface, avec les liens vers les salons cités. */
  private render(serverId: string, message: Parameters<typeof toDiscord>[0]) {
    const components = toDiscord(message);
    const json = JSON.stringify(components);
    return json.includes('{salon.') ? (JSON.parse(json.replace(/\{salon\.[a-z0-9_-]+\}/gi, (m) => JSON.stringify(this.links(serverId, m)).slice(1, -1))) as typeof components) : components;
  }

  // -------------------------------------------------------------------------
  // Accès par le salon vocal
  // -------------------------------------------------------------------------

  private async onVoiceState(before: VoiceState, after: VoiceState) {
    const member = after.member ?? before.member;
    if (!member || member.user.bot) return;
    const server = this.platform.serverByGuild(after.guild.id);
    if (!server) return;
    const channels = this.channelsOf(server.id);
    const { left, joined } = voiceMove(channels, before.channelId, after.channelId);
    if (left) {
      await this.closeInterfaces(server.id, member.id, left);
      await this.setAccess(after.guild, channels[left]?.text, member.id, false);
    }
    if (joined) await this.setAccess(after.guild, channels[joined]?.text, member.id, true);
    // Déplacements par salon vocal : le joueur est désormais dans ce lieu (le moteur ouvre les salons visibles d'ici).
    if (joined) this.runtimes.arrive(server.id, member.id, joined);
  }

  private async setAccess(g: Guild, textId: string | undefined, memberId: string, open: boolean) {
    if (!textId) return;
    const ch = g.channels.cache.get(textId);
    if (!ch || ch.type !== ChannelType.GuildText) return;
    if (open) await ch.permissionOverwrites.create(memberId, permOptions(PLAYER_ACCESS.allow, PLAYER_ACCESS.deny), { reason: 'KingdomEngine : entrée dans le salon vocal', type: 1 });
    else if (ch.permissionOverwrites.cache.has(memberId)) await ch.permissionOverwrites.delete(memberId, 'KingdomEngine : sortie du salon vocal');
  }

  /** Efface les interfaces personnelles du joueur et ferme ses sessions : au retour, il retrouve l'entrée. */
  private async closeInterfaces(serverId: string, userId: string, buildingId: string) {
    for (const [sessionId, l] of this.live) {
      if (l.serverId !== serverId || l.userId !== userId || l.buildingId !== buildingId) continue;
      this.live.delete(sessionId);
      if (Date.now() - l.tokenAt < TOKEN_MS) await l.interaction.deleteReply().catch(() => {});
    }
    this.runtimes.leave(serverId, userId, buildingId);
  }

  private inVoice(g: Guild | null, userId: string, voiceId: string | undefined): boolean {
    return !!g && !!voiceId && g.voiceStates.cache.get(userId)?.channelId === voiceId;
  }

  /** Personne n'écrit dans le salon d'un bâtiment : les messages postés malgré tout sont retirés. */
  private async onMessage(m: Message) {
    if (!m.guildId || m.author.id === this.client.user?.id) return;
    const server = this.platform.serverByGuild(m.guildId);
    if (!server) return;
    const channels = this.channelsOf(server.id);
    if (Object.values(channels).some((c) => c.text === m.channelId)) await m.delete();
  }

  // -------------------------------------------------------------------------
  // Jeu
  // -------------------------------------------------------------------------

  private async onInteraction(i: Interaction) {
    if (!i.isMessageComponent() && !i.isModalSubmit()) return;
    if (!i.guildId) return;
    const server = this.platform.serverByGuild(i.guildId);
    if (!server) {
      await i.reply({ content: 'Ce serveur Discord n’est relié à aucun monde KingdomEngine.', flags: EPHEMERAL });
      return;
    }
    const player: Player = {
      id: i.user.id,
      name: (i.member && 'displayName' in i.member ? i.member.displayName : null) ?? i.user.displayName ?? i.user.username,
      avatarUrl: i.user.displayAvatarURL({ size: 128 }),
    };
    try {
      if (i.isModalSubmit()) {
        if (i.customId.includes('|')) await this.onComponent(i, server.id, player);
        return;
      }
      const enter = parseEnter(i.customId);
      if (isOath(i.customId) && i.isButton()) await this.swear(i, server.id, player);
      else if (enter && i.isButton()) await this.enter(i, server.id, enter, player);
      else if (i.customId.includes('|')) await this.onComponent(i, server.id, player);
    } catch (e) {
      console.error('Interaction en échec :', e);
      if (!i.replied && !i.deferred) await i.reply({ content: `⚠️ ${(e as Error).message}`, flags: EPHEMERAL }).catch(() => {});
    }
  }

  /** Serment : donne le rôle des habitants (accès aux bâtiments) et la dotation, une seule fois. */
  private async swear(i: ButtonInteraction, serverId: string, player: Player) {
    const engine = this.runtimes.require(serverId);
    const ob = engine.world.onboarding;
    if (!oathRequired(ob) || !i.guild) {
      await i.reply({ content: 'Aucun serment n’est demandé dans ce monde.', flags: EPHEMERAL });
      return;
    }
    await i.deferReply({ flags: EPHEMERAL });
    const role = await this.ensurePlayerRole(i.guild, serverId, ob.roleName);
    const member = await i.guild.members.fetch(i.user.id);
    const me = i.guild.members.me;
    if (me && role.position >= me.roles.highest.position) {
      await i.editReply(`⚠️ Je ne peux pas te donner le rôle **${role.name}** : dans les paramètres Discord, place le rôle du bot au-dessus de ce rôle, puis réessaie.`);
      return;
    }
    if (!member.roles.cache.has(role.id)) await member.roles.add(role, 'KingdomEngine : serment prêté');
    this.platform.touchPlayer(serverId, player.id, player.name, player.avatarUrl);
    const r = engine.acceptOath(player.id);
    this.runtimes.persist(serverId);
    // Salons par région : le rôle de la région où il se trouve (la région de départ pour un nouveau venu).
    await this.ensureZoneRoles(i.guild, serverId).catch(() => {});
    await this.setRegion(i.guild, serverId, player.id, engine.zoneOfPlayer(player.id)).catch((e) => console.warn('Rôle de région :', (e as Error).message));
    await i.editReply(r.first ? `${r.message}${r.gains ? `\n\n🎁 ${r.gains}` : ''}` : `${r.message}\n\n*Tu as déjà prêté serment : les bâtiments te sont ouverts.*`);
  }

  /** Clic sur « Entrer » : ouvre l'interface personnelle du bâtiment (visible du seul joueur). */
  private async enter(i: ButtonInteraction, serverId: string, buildingId: string, player: Player) {
    const engine = this.runtimes.require(serverId);
    const b = engine.world.buildings.find((x) => x.id === buildingId);
    if (!b) {
      await i.reply({ content: 'Ce bâtiment n’existe plus.', flags: EPHEMERAL });
      return;
    }
    if (engine.isUnbuilt(b.id)) {
      await i.reply({ content: '🏗️ Ce bâtiment n’est pas encore construit : il faut d’abord le bâtir sur la carte.', flags: EPHEMERAL });
      return;
    }
    const away = engine.accessDenied(player.id, b.id);
    if (away) {
      await i.reply({ content: away, flags: EPHEMERAL });
      return;
    }
    const ob = engine.world.onboarding;
    const roleId = this.platform.setting<string | null>(serverId, 'discord.playerRole', null);
    if (oathRequired(ob) && roleId && i.guild && !(await i.guild.members.fetch(i.user.id)).roles.cache.has(roleId)) {
      await i.reply({ content: '📜 Prête d’abord serment dans le salon d’arrivée.', flags: EPHEMERAL });
      return;
    }
    const voice = this.channelsOf(serverId)[b.id]?.voice;
    if (!this.inVoice(i.guild, i.user.id, voice)) {
      await i.reply({ content: '❌ Rejoins d’abord le salon vocal de ce bâtiment.', flags: EPHEMERAL });
      return;
    }
    // Une seule interface par joueur et par bâtiment : les anciennes disparaissent.
    await this.closeInterfaces(serverId, player.id, b.id);
    const { sessionId, view } = this.runtimes.open(serverId, player, b.id);
    const components = this.render(serverId, view.message);
    await i.reply({ components: components as never, flags: EPHEMERAL | COMPONENTS_V2_FLAG });
    this.live.set(sessionId, {
      serverId,
      userId: player.id,
      buildingId: b.id,
      interaction: i,
      tokenAt: Date.now(),
      json: JSON.stringify(components),
      revision: engine.revision,
      wakeAt: view.wakeAt,
      busy: false,
    });
  }

  /** Clic dans l'interface : le message se modifie sur place. */
  private async onComponent(i: MessageComponentInteraction | ModalSubmitInteraction, serverId: string, player: Player) {
    const engine = this.runtimes.require(serverId);
    const sessionId = i.customId.split('|')[0]!;
    const session = engine.session(sessionId);
    if (!session) {
      await i.update({ components: [{ type: 10, content: '-# Cette interface est fermée. Utilise le bouton d’entrée du bâtiment.' }] as never }).catch(() => {});
      return;
    }
    if (!this.inVoice(i.guild, player.id, this.channelsOf(serverId)[session.building]?.voice)) {
      await this.closeInterfaces(serverId, player.id, session.building);
      await i.reply({ content: '❌ Tu n’es plus dans le salon vocal de ce bâtiment.', flags: EPHEMERAL });
      return;
    }
    let values: string[] = [];
    if (i.isModalSubmit()) {
      // Réponse d'une fenêtre de saisie : les champs dans l'ordre où le moteur les a demandés.
      const ids = this.modals.get(`${player.id}|${i.customId}`) ?? i.fields.fields.map((f) => f.customId);
      this.modals.delete(`${player.id}|${i.customId}`);
      values = ids.map((id) => {
        try {
          return i.fields.getTextInputValue(id);
        } catch {
          return '';
        }
      });
    } else if (i.isStringSelectMenu()) values = i.values;
    const result = this.runtimes.interact(serverId, player, i.customId, values);
    if (result.modal && !i.isModalSubmit()) {
      // Le moteur demande une saisie de texte : Discord ouvre une fenêtre, la réponse reviendra ici.
      const m = result.modal;
      this.modals.set(`${player.id}|${m.customId}`, m.fields.map((f) => f.id));
      await i.showModal({
        custom_id: m.customId,
        title: m.title.slice(0, 45),
        components: m.fields.map((f) => ({
          type: 1,
          components: [
            {
              type: 4,
              custom_id: f.id,
              label: f.label.slice(0, 45),
              style: f.style === 'paragraph' ? 2 : 1,
              ...(f.min !== undefined ? { min_length: f.min } : {}),
              ...(f.max !== undefined ? { max_length: f.max } : {}),
              required: f.required ?? true,
              ...(f.value ? { value: f.value } : {}),
              ...(f.placeholder ? { placeholder: f.placeholder.slice(0, 100) } : {}),
            },
          ],
        })),
      } as never);
      return;
    }
    if (!result.message) {
      await i.reply({ content: this.links(serverId, result.private ?? 'Action impossible.'), flags: EPHEMERAL });
      return;
    }
    const components = this.render(serverId, result.message);
    const prev = this.live.get(sessionId);
    if (prev) prev.busy = true;
    try {
      if (i.isModalSubmit() && !i.isFromMessage()) await i.reply({ content: this.links(serverId, result.notice ?? 'C’est noté.'), flags: EPHEMERAL });
      else await (i as MessageComponentInteraction).update({ components: components as never });
    } finally {
      this.live.set(sessionId, {
        serverId,
        userId: player.id,
        buildingId: session.building,
        interaction: i,
        tokenAt: Date.now(),
        json: JSON.stringify(components),
        revision: engine.revision,
        wakeAt: engine.view(sessionId).wakeAt,
        busy: false,
      });
    }
  }

  /** Met à jour les interfaces ouvertes : minuteurs, actions des autres joueurs, interventions du Studio. */
  private async refreshAll() {
    const now = Date.now();
    for (const [sessionId, l] of this.live) {
      if (l.busy) continue;
      // Jeton expiré : l'interface reste figée jusqu'au prochain clic du joueur.
      if (now - l.tokenAt > TOKEN_MS) {
        this.live.delete(sessionId);
        continue;
      }
      const engine = this.runtimes.engine(l.serverId);
      if (!engine || !engine.session(sessionId)) {
        this.live.delete(sessionId);
        continue;
      }
      const due = engine.revision !== l.revision || (l.wakeAt !== null && now >= l.wakeAt);
      if (!due) continue;
      const view = this.runtimes.view(l.serverId, sessionId);
      if (!view) continue;
      l.revision = engine.revision;
      l.wakeAt = view.wakeAt;
      const components = this.render(l.serverId, view.message);
      const json = JSON.stringify(components);
      if (json === l.json) continue;
      l.busy = true;
      try {
        await l.interaction.editReply({ components: components as never });
        l.json = json;
      } catch (e) {
        const code = (e as { code?: number }).code;
        if (code === 10008 || code === 10015 || code === 50027 || code === 50001 || code === 50013) this.live.delete(sessionId);
      } finally {
        l.busy = false;
      }
    }
  }

  stop() {
    void this.client.destroy();
  }
}

