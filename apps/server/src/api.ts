/** Routes de l'API du Studio. Chaque route vérifie le droit minimal sur le serveur concerné. */
import { isProvided, variantsOf } from './voice/variants.ts';
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { inventoryMax, urgency, validateWorld, type Action, type WorldDef } from '../../../packages/engine/src/index.ts';
import { FileReply, type Req, type Router } from './http.ts';
import { HttpError, ROLE_RANK, slugify, type Account, type Platform, type ServerRole } from './platform.ts';
import type { Runtimes } from './runtime.ts';
import type { DiscordBridge, VoiceBridge } from './bridges.ts';
import { voiceNeed, type BuildingChannels } from './voice/planner.ts';
import { registerAccountApi } from './account-api.ts';
import { registerMcp } from './mcp.ts';
import { registerStats } from './stats.ts';
import type { System } from './system.ts';
import type { OAuthConfig } from './discord/oauth.ts';

export interface ApiDeps {
  platform: Platform;
  runtimes: Runtimes;
  discord: DiscordBridge;
  voice: VoiceBridge;
  audioDir: string;
  version: string;
  publicUrl?: string;
  discordOAuth?: OAuthConfig;
  /** Jeton du suivi externe (RoyaumeOS). Sans jeton, /api/stats est désactivé. */
  statsToken?: string;
  startedAt: number;
  /** Version et mise à jour du serveur (absent dans les tests sans dépôt). */
  system?: System;
}

const AUDIO_TYPES: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/webm': '.webm',
};

const EXT_MIME: Record<string, string> = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.flac': 'audio/flac', '.m4a': 'audio/mp4' };

/** Type d'un son d'après son usage dans un monde : ambiance de lieu, réplique d'un personnage, ou bruitage. */
function soundKind(w: WorldDef | undefined, key: string): 'ambience' | 'voice' | 'sfx' {
  for (const b of w?.buildings ?? []) {
    const amb = b.audio?.ambience;
    if (amb === key || (typeof amb === 'object' && amb?.cases.some((c) => c.sound === key || c.music === key))) return 'ambience';
    if (b.audio?.music === key) return 'ambience';
    if (b.audio?.welcome === key) return 'voice';
  }
  if ((w?.characters ?? []).some((c) => c.chatter?.lines.some((l) => l.sound === key))) return 'voice';
  if (new RegExp(`"type":"audio\\.play","sound":"${key}"[^}]*"character"`).test(JSON.stringify(w ?? {}))) return 'voice';
  return 'sfx';
}

const attempts = new Map<string, { n: number; until: number }>();
export function throttle(key: string) {
  const now = Date.now();
  const a = attempts.get(key);
  if (a && a.until > now && a.n >= 10) throw new HttpError(429, 'Trop de tentatives. Réessaie dans quelques minutes.');
  if (!a || a.until <= now) attempts.set(key, { n: 1, until: now + 5 * 60_000 });
  else a.n += 1;
}

export function registerApi(router: Router, deps: ApiDeps) {
  const { platform, runtimes } = deps;

  const me = (r: Req): Account => {
    if (!r.account) throw new HttpError(401, 'Connexion requise.');
    return r.account;
  };
  const admin = (r: Req): Account => {
    const a = me(r);
    if (a.platformRole !== 'platform_admin') throw new HttpError(403, 'Réservé à l’administration de la plateforme.');
    return a;
  };
  const server = (r: Req, min: ServerRole) => platform.require(me(r), r.params.id!, min);
  const channelsOf = (serverId: string) => platform.setting<Record<string, BuildingChannels>>(serverId, 'discord.channels', {});

  // ---------------------------------------------------------------------------
  // Authentification
  // ---------------------------------------------------------------------------

  router.get('/api/health', () => ({ ok: true, version: deps.version }));

  // Serveur (administration de la plateforme) : version, mise à jour demandée depuis le Studio (téléphone).
  const system = () => {
    if (!deps.system) throw new HttpError(404, 'Ce serveur n’a pas d’installation à mettre à jour.');
    return deps.system;
  };
  router.get('/api/system', async (r) => {
    admin(r);
    return system().status(r.query.get('fetch') === '1');
  });
  router.post('/api/system/update', async (r) => {
    const a = admin(r);
    system().requestUpdate(a.displayName);
    platform.audit(null, a.id, 'system.update', 'Mise à jour du serveur demandée depuis le Studio', {});
    return system().status(false);
  });
  router.post('/api/system/upstream', async (r) => {
    admin(r);
    try {
      return { summary: await system().fixUpstream() };
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });

  router.get('/api/session', (r) => ({
    account: r.account ?? null,
    registration: platform.registrationOpen(),
    firstRun: platform.accountCount() === 0,
    servers: r.account ? platform.serversFor(r.account) : [],
    version: deps.version,
    discordLogin: !!deps.discordOAuth,
    accessRequests: r.account?.platformRole === 'platform_admin' ? platform.accessRequests().length : 0,
  }));

  registerAccountApi(router, {
    platform,
    publicUrl: deps.publicUrl,
    discordOAuth: deps.discordOAuth,
    throttle,
    clearThrottle: (key) => attempts.delete(key),
  });
  registerMcp(router, { platform, runtimes, discord: () => deps.discord, voice: () => deps.voice, version: deps.version, throttle });
  registerStats(router, { platform, token: deps.statsToken, version: deps.version, startedAt: deps.startedAt, discord: () => deps.discord, voice: () => deps.voice });

  // ---------------------------------------------------------------------------
  // Serveurs
  // ---------------------------------------------------------------------------

  router.get('/api/templates', (r) => (me(r), platform.templates()));

  router.post('/api/servers', (r) => {
    const s = platform.createServer(me(r), { name: String(r.body.name ?? ''), guildId: r.body.guildId, template: String(r.body.template ?? 'vierge'), takeOver: r.body.takeOver === true });
    void deps.discord.syncBuildings(s.id, true).catch(() => {});
    return s;
  });

  router.get('/api/servers/:id', (r) => {
    const s = server(r, 'viewer');
    return { ...s, content: platform.contentStatus(s.id), members: ROLE_RANK[s.role] >= ROLE_RANK.owner ? platform.members(s.id) : undefined };
  });

  router.put('/api/servers/:id', (r) => {
    const s = server(r, 'owner');
    const out = platform.updateServer(s.id, me(r), { name: r.body.name, guildId: r.body.guildId });
    void deps.discord.syncBuildings(s.id, true).catch(() => {});
    deps.voice.refresh();
    return out;
  });

  router.delete('/api/servers/:id', (r) => {
    const s = server(r, 'owner');
    platform.deleteServer(s.id, String(r.body.confirm ?? ''));
    runtimes.unload(s.id);
    rmSync(join(deps.audioDir, s.id), { recursive: true, force: true });
    deps.voice.refresh();
    return { ok: true };
  });

  router.get('/api/servers/:id/members', (r) => platform.members(server(r, 'owner').id));
  router.put('/api/servers/:id/members', (r) => {
    const s = server(r, 'owner');
    platform.setMember(s.id, me(r), String(r.body.username ?? ''), r.body.role ?? null);
    return platform.members(s.id);
  });

  // ---------------------------------------------------------------------------
  // Contenu
  // ---------------------------------------------------------------------------

  router.get('/api/servers/:id/world', (r) => {
    const s = server(r, 'viewer');
    const pub = platform.published(s.id);
    return { version: pub?.version ?? null, world: pub?.world ?? null };
  });

  router.get('/api/servers/:id/content', (r) => {
    const s = server(r, 'viewer');
    return { ...platform.contentStatus(s.id), versions: platform.versions(s.id) };
  });

  router.get('/api/servers/:id/content/draft', (r) => {
    const s = server(r, 'viewer');
    const d = platform.draft(s.id);
    return { ...d, issues: validateWorld(d.world) };
  });

  router.put('/api/servers/:id/content/draft', (r) => {
    const s = server(r, 'editor');
    return platform.saveDraft(s.id, me(r), r.body.world as WorldDef, Number(r.body.revision ?? 0));
  });

  router.delete('/api/servers/:id/content/draft', (r) => {
    const s = server(r, 'editor');
    platform.discardDraft(s.id, me(r));
    return { ok: true };
  });

  router.post('/api/servers/:id/content/publish', async (r) => {
    const s = server(r, 'editor');
    const res = platform.publish(s.id, me(r), Number(r.body.revision ?? 0), r.body.note);
    runtimes.reload(s.id);
    deps.voice.refresh();
    let discordSync: string | null = null;
    try {
      await deps.discord.syncBuildings(s.id, true);
    } catch (e) {
      discordSync = (e as Error).message;
    }
    return { version: res.version, discordSync };
  });

  router.post('/api/servers/:id/content/from-template', (r) => {
    const s = server(r, 'editor');
    const res = platform.fromTemplate(s.id, me(r), String(r.body.template ?? s.template));
    // Les sons fournis avec le modèle arrivent en même temps : ceux qui manquent, et la nouvelle version de ceux
    // qui ont été retravaillés dans le modèle (sinon on oublie « Mettre à jour les sons » et l'ancienne version joue).
    const manager = ROLE_RANK[platform.roleOf(me(r), s.id) ?? 'viewer'] >= ROLE_RANK.manager;
    const sounds = manager ? importBundled(s.id, me(r)).length : 0;
    const soundsUpdated = manager ? updateBundled(s.id, me(r)).length : 0;
    return { ...res, sounds, soundsUpdated };
  });

  router.post('/api/servers/:id/content/restore', (r) => {
    const s = server(r, 'editor');
    return platform.restore(s.id, me(r), Number(r.body.version));
  });

  // ---------------------------------------------------------------------------
  // Supervision
  // ---------------------------------------------------------------------------

  router.get('/api/servers/:id/overview', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    const meta = platform.playerMeta(s.id);
    const now = Date.now();
    const content = platform.contentStatus(s.id);
    const alerts: { level: 'error' | 'warning' | 'info'; text: string; link?: string }[] = [];
    const channels = channelsOf(s.id);
    const d = deps.discord.status();
    if (!s.guildId) alerts.push({ level: 'warning', text: 'Aucun serveur Discord associé à ce monde.', link: 'discord' });
    else if (!d.online) alerts.push({ level: 'warning', text: 'Le bot principal KingdomEngine est hors ligne.', link: 'discord' });
    if (content.draft) alerts.push({ level: 'info', text: `Brouillon non publié (version ${content.draft.version}).`, link: 'publish' });
    const buildings = (engine?.world.buildings ?? []).map((b) => {
      const snap = engine!.snapshot();
      const stocks = b.modules
        .filter((m) => m.type === 'inventory')
        .map((m) => {
          if (m.type !== 'inventory') return null;
          const inv = snap.inventories[`${b.id}/${m.id}`] ?? {};
          const items = [...new Set([...Object.keys(m.targets), ...Object.keys(inv)])].map((it) => {
            const qty = inv[it] ?? 0;
            const target = m.targets[it] ?? 0;
            const def = engine!.world.items.find((x) => x.id === it);
            return { item: it, name: def ? `${def.emoji ?? ''} ${def.name}`.trim() : it, qty, target, urgency: target ? urgency(qty, target) : 2 };
          });
          const critical = items.filter((i) => i.urgency === 0);
          if (critical.length)
            alerts.push({
              level: 'warning',
              text: `${b.name} · ${m.name} : ${critical.length} réserve(s) en rupture ou critique(s).`,
              link: `building:${b.id}`,
            });
          const maxQ = inventoryMax({ world: engine!.world, state: snap }, b.id, m.id);
          // Ce qui manque pour revenir au stock de départ (une réserve déjà créée ne reprend pas un stock de départ modifié).
          const missing = Object.entries(m.initial ?? {}).map(([it, q]) => ({ item: it, qty: q - (inv[it] ?? 0) })).filter((x) => x.qty > 0);
          return { id: m.id, name: m.name, items, max: maxQ === Infinity ? null : maxQ, missing };
        })
        .filter(Boolean);
      const stations = b.modules
        .filter((m) => m.type === 'production')
        .map((m) => {
          if (m.type !== 'production') return null;
          const list = snap.stations[`${b.id}/${m.id}`] ?? [];
          return {
            id: m.id,
            name: m.name,
            stationName: m.stationName,
            stations: list.map((st) =>
              st ? { recipe: m.recipes.find((x) => x.id === st.recipe)?.name ?? st.recipe, by: meta.get(st.by)?.name ?? st.by, endsAt: st.endsAt, ready: st.endsAt <= now } : null,
            ),
          };
        })
        .filter(Boolean);
      const objectives = b.modules
        .filter((m) => m.type === 'objective')
        .map((m) => {
          if (m.type !== 'objective') return null;
          const st = snap.objectives?.[`${b.id}/${m.id}`];
          const total = Object.values(m.goals).reduce((x, y) => x + y, 0);
          const done = Object.entries(m.goals).reduce((x, [it, g]) => x + Math.min(g, st?.progress[it] ?? 0), 0);
          return { id: m.id, name: m.name, percent: Math.floor((done / Math.max(1, total)) * 100), completed: !!st?.completedAt, contributors: Object.keys(st?.contributors ?? {}).length };
        })
        .filter(Boolean);
      if (s.guildId && !channels[b.id]?.text) alerts.push({ level: 'info', text: `${b.name} n’a pas encore de salon Discord.`, link: 'discord' });
      const level = snap.levels?.[b.id] ?? 1;
      const up = snap.upgrades?.[b.id];
      const nextCosts = b.levels?.[level - 1]?.costs;
      const upgrade = nextCosts ? Math.floor((Object.entries(nextCosts).reduce((a, [i, n]) => a + Math.min(n, up?.progress[i] ?? 0), 0) / Math.max(1, Object.values(nextCosts).reduce((a, n) => a + n, 0))) * 100) : null;
      const stalls = b.modules
        .filter((m) => m.type === 'stalls')
        .flatMap((m) =>
          Object.entries(snap.stalls?.[`${b.id}/${m.id}`] ?? {}).map(([owner, st]) => ({
            owner: meta.get(owner)?.name ?? st.ownerName,
            name: st.name,
            stored: Object.values(st.storage).reduce((x, y) => x + y, 0),
            forSale: Object.entries(st.prices)
              .filter(([i]) => (st.storage[i] ?? 0) > 0)
              .map(([i, price]) => `${engine!.world.items.find((x) => x.id === i)?.name ?? i} ×${st.storage[i]} à ${price}`),
            earned: st.earned ?? 0,
          })),
        );
      const contracts = (engine?.contracts(b.id) ?? []).map((c) => ({ ...c, list: c.list.map((x) => ({ ...x, itemName: engine?.world.items.find((i) => i.id === x.item)?.name ?? x.item })) }));
      const L = snap.lords?.[b.id];
      const lord = L ? { name: L.name, since: L.since, earned: L.earned, spent: L.spent ?? 0, paid: L.paid, missed: L.missed, nextTaxAt: L.nextTaxAt, forSale: L.forSale ?? null } : snap.crown?.[b.id] ? { crown: true, from: snap.crown[b.id]!.from, since: snap.crown[b.id]!.since } : null;
      return { id: b.id, name: b.name, emoji: b.emoji ?? '', npc: b.npc?.name ?? null, modules: b.modules.map((m) => m.type), stocks, stations, objectives, channels: channels[b.id] ?? {}, level, levels: (b.levels?.length ?? 0) + 1, upgrade, stalls, contracts, lord };
    });
    const players = engine ? engine.playerIds() : [];
    const issues = engine ? validateWorld(engine.world) : [];
    return {
      server: s,
      content,
      published: !!engine,
      counts: {
        players: players.length,
        activeToday: players.filter((p) => (meta.get(p)?.lastSeen ?? 0) > now - 86_400_000).length,
        buildings: engine?.world.buildings.length ?? 0,
        items: engine?.world.items.length ?? 0,
        jobs: engine?.world.jobs.length ?? 0,
        warnings: issues.filter((i) => i.level === 'warning').length,
      },
      variables: (engine?.world.variables ?? []).map((v) => ({
        id: v.id,
        name: v.name,
        value: engine!.variables[v.id],
        options: v.options ?? null,
      })),
      buildings,
      alerts,
      // Trésor de la Couronne (titres vendus, impôts) : à la main du Roi, distinct de sa bourse.
      treasury: engine ? { amount: engine.treasury(), currency: engine.world.stats.find((x) => x.kind === 'currency')?.id ?? null, unit: (() => { const c = engine.world.stats.find((x) => x.kind === 'currency'); return c ? (c.unit ?? c.name.toLowerCase()) : ''; })(), players: players.map((p) => ({ id: p, name: meta.get(p)?.name ?? p })) } : null,
      live: engine ? (() => { const l = engine.live(); return { weather: l.weather, running: l.events.filter((e) => e.status === 'running' || e.status === 'paused').map((e) => ({ id: e.id, name: e.name, emoji: e.emoji, status: e.status })) }; })() : null,
      activity: platform.activity(s.id, 25).map((a) => ({ ...a, playerName: a.playerId ? meta.get(a.playerId)?.name ?? a.playerId : null })),
      discord: { ...d, guildId: s.guildId },
    };
  });

  router.get('/api/servers/:id/players', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return [];
    const meta = platform.playerMeta(s.id);
    return engine.playerIds().map((id) => {
      const p = engine.player(id)!;
      const m = meta.get(id);
      return {
        id,
        name: m?.name ?? id,
        avatarUrl: m?.avatarUrl ?? null,
        lastSeen: m?.lastSeen ?? null,
        firstSeen: m?.firstSeen ?? null,
        stats: p.stats,
        activeJobs: p.activeJobs,
        jobs: p.jobs,
        items: Object.values(p.items).reduce((a, b) => a + b, 0),
      };
    });
  });

  /** Supervision : tous les joueurs d'un coup (quête, quêtes réussies, participation aux objectifs collectifs). */
  router.get('/api/servers/:id/supervision', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return { players: [], objectives: [], quests: [], stats: [], jobs: [] };
    const w = engine.world;
    const snap = engine.snapshot();
    const meta = platform.playerMeta(s.id);
    const objectives = w.buildings.flatMap((b) =>
      b.modules.flatMap((m) => {
        if (m.type !== 'objective') return [];
        const st = snap.objectives?.[`${b.id}/${m.id}`];
        const total = Object.values(m.goals).reduce((x, y) => x + y, 0);
        const done = Object.entries(m.goals).reduce((x, [it, g]) => x + Math.min(g, st?.progress[it] ?? 0), 0);
        return [{ key: `${b.id}/${m.id}`, building: b.name, name: m.name, emoji: m.emoji ?? b.emoji ?? '', open: engine.objectiveOpen(b.id, m.id), percent: Math.floor((done / Math.max(1, total)) * 100), completed: !!st?.completedAt, contributors: st?.contributors ?? {} }];
      }),
    );
    // Dernier lieu ouvert par chaque joueur (sa session la plus récente).
    const where = new Map<string, { building: string; at: number }>();
    for (const se of Object.values(snap.sessions)) {
      const prev = where.get(se.player);
      if (!prev || se.createdAt > prev.at) where.set(se.player, { building: se.building, at: se.createdAt });
    }
    const stepTarget = (x: any) => (x.kind === 'visit' ? (x.building ? 1 : (x.count ?? 1)) : x.kind === 'deliver' ? x.qty : x.target);
    const defs = w.quests?.quests ?? [];
    const players = engine.playerIds().map((id) => {
      const p = engine.player(id)!;
      const m = meta.get(id);
      const q = p.quest ? defs.find((x) => x.id === p.quest!.id) : undefined;
      return {
        id,
        name: m?.name ?? id,
        avatarUrl: m?.avatarUrl ?? null,
        lastSeen: m?.lastSeen ?? null,
        building: w.buildings.find((b) => b.id === where.get(id)?.building)?.name ?? null,
        stats: p.stats,
        jobs: p.activeJobs.map((j) => ({ name: w.jobs.find((x) => x.id === j)?.name ?? j, emoji: w.jobs.find((x) => x.id === j)?.emoji ?? '', level: p.jobs[j]?.level ?? 1 })),
        quest: q
          ? { id: q.id, name: q.name, done: !!p.quest!.done, since: p.quest!.since, steps: q.steps.map((x: any) => ({ label: x.label, n: Math.min(p.quest!.progress[x.id] ?? 0, stepTarget(x)), target: stepTarget(x) })) }
          : null,
        questsDone: p.questsDone,
        contributions: Object.fromEntries(objectives.filter((o) => o.contributors[id]).map((o) => [o.key, o.contributors[id]])),
      };
    });
    return {
      players,
      objectives: objectives.map(({ contributors, ...o }) => ({
        ...o,
        total: Object.values(contributors).reduce((a, b) => a + b, 0),
        count: Object.keys(contributors).length,
        top: Object.entries(contributors)
          .sort((a, b) => b[1] - a[1])
          .map(([id, qty]) => ({ name: meta.get(id)?.name ?? id, qty })),
      })),
      quests: defs.map((q) => ({ id: q.id, name: q.name, difficulty: q.difficulty })),
      stats: w.stats.filter((x) => ['ecus', 'xp'].includes(x.id) || x.id === w.quests?.xpStat).map((x) => ({ id: x.id, name: x.name, emoji: x.emoji ?? '' })),
    };
  });

  router.get('/api/servers/:id/players/:pid', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.require(s.id);
    const p = engine.player(r.params.pid!);
    if (!p) throw new HttpError(404, 'Joueur inconnu.');
    const m = platform.playerMeta(s.id).get(r.params.pid!);
    return {
      id: r.params.pid,
      name: m?.name ?? r.params.pid,
      avatarUrl: m?.avatarUrl ?? null,
      lastSeen: m?.lastSeen ?? null,
      firstSeen: m?.firstSeen ?? null,
      state: p,
      activity: platform.activity(s.id, 30, r.params.pid),
    };
  });

  router.post('/api/servers/:id/players/:pid/actions', (r) => {
    const s = server(r, 'manager');
    const actions = r.body.actions as Action[];
    if (!Array.isArray(actions) || !actions.length) throw new HttpError(400, 'Aucune action.');
    const allowed = new Set(['stat.add', 'stat.set', 'item.give', 'item.take', 'job.join', 'job.leave', 'job.setLevel', 'job.xp', 'modifier.apply', 'tool.repair', 'tool.wear']);
    if (actions.some((a) => !allowed.has(a?.type))) throw new HttpError(400, 'Action non autorisée en intervention.');
    const summary = runtimes.adminApply(s.id, me(r), r.params.pid!, actions, r.body.reason);
    return { summary, state: runtimes.require(s.id).player(r.params.pid!) };
  });

  router.post('/api/servers/:id/players/:pid/quest', (r) => {
    const s = server(r, 'manager');
    const cmd = r.body.cmd as 'complete' | 'abandon' | 'assign';
    if (!['complete', 'abandon', 'assign'].includes(cmd)) throw new HttpError(400, 'Commande inconnue.');
    const summary = runtimes.adminQuest(s.id, me(r), r.params.pid!, cmd, typeof r.body.quest === 'string' ? r.body.quest : undefined);
    return { summary, state: runtimes.require(s.id).player(r.params.pid!) };
  });

  /** Carte : état commun (constructions, chantiers, Livre) et position de chaque joueur. */
  router.get('/api/servers/:id/map', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine?.world.map) return { map: null };
    const snap = engine.snapshot();
    const meta = platform.playerMeta(s.id);
    return {
      map: engine.world.map,
      built: snap.map?.built ?? {},
      sites: snap.map?.sites ?? {},
      book: snap.map?.book ?? [],
      // Refonte du monde : instances des bâtiments reproductibles, points de collecte découverts, terres sauvages vues.
      instances: snap.map?.instances ?? {},
      spots: snap.map?.spots ?? {},
      wild: snap.map?.wild ?? {},
      players: engine.playerIds().map((id) => {
        const p = engine.player(id)!;
        return { id, name: meta.get(id)?.name ?? id, seen: p.map?.seen ?? [], pos: p.map?.pos ?? null, facing: p.map?.facing ?? 'n', trip: p.map?.trip ?? null, passages: p.map?.passages ?? [], expedition: p.map?.expedition ?? null, at: p.map?.at ?? null };
      }),
    };
  });

  // Réinitialiser le jeu : inventaires (et argent) gardés, tout le monde à la Place. Phrase de confirmation exigée.
  router.post('/api/servers/:id/reset', (r) => {
    const s = server(r, 'manager');
    const b = r.body as Record<string, unknown>;
    if (b.confirm !== 'RÉINITIALISER') throw new HttpError(400, 'Écris RÉINITIALISER pour confirmer.');
    return { summary: runtimes.adminReset(s.id, me(r), b.keepMoney !== false) };
  });

  router.post('/api/servers/:id/map/intervention', (r) => {
    const s = server(r, 'manager');
    const b = r.body as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : NaN);
    if (b.kind === 'reveal' && typeof b.player === 'string' && !isNaN(n(b.x)) && !isNaN(n(b.y)))
      return { summary: runtimes.adminMap(s.id, me(r), { kind: 'reveal', player: b.player, x: n(b.x), y: n(b.y), radius: typeof b.radius === 'number' ? Math.min(5, Math.max(0, Math.trunc(b.radius))) : 0 }) };
    if (b.kind === 'finish' && !isNaN(n(b.x)) && !isNaN(n(b.y))) return { summary: runtimes.adminMap(s.id, me(r), { kind: 'finish', x: n(b.x), y: n(b.y) }) };
    if (b.kind === 'book.remove' && typeof b.entry === 'string') return { summary: runtimes.adminMap(s.id, me(r), { kind: 'book.remove', entry: b.entry }) };
    throw new HttpError(400, 'Intervention inconnue.');
  });

  router.post('/api/servers/:id/buildings/:bid/stock', (r) => {
    const s = server(r, 'manager');
    const { inventory, item, qty } = r.body as { inventory?: string; item?: string; qty?: number };
    if (!inventory || !item || typeof qty !== 'number') throw new HttpError(400, 'Réserve, objet et quantité requis.');
    return { summary: runtimes.adminStock(s.id, me(r), r.params.bid!, inventory, item, qty) };
  });

  router.post('/api/servers/:id/variables', (r) => {
    const s = server(r, 'manager');
    // La variable de météo passe par le système météo (durée, annonce, cohérence).
    if (runtimes.require(s.id).world.weather?.variable === r.body.variable) runtimes.setWeather(s.id, me(r), String(r.body.value));
    else runtimes.setVariable(s.id, me(r), String(r.body.variable), r.body.value);
    deps.voice.refresh();
    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // En direct : météo et événements
  // ---------------------------------------------------------------------------

  router.get('/api/servers/:id/live', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return { published: false, timezone: 'Europe/Paris', now: Date.now(), weather: null, events: [], weatherStates: [], announceChannel: null };
    const def = engine.world.weather;
    const v = engine.world.variables.find((x) => x.id === def?.variable);
    return {
      published: true,
      ...engine.live(),
      weatherStates: (def?.states ?? []).map((st) => ({ value: st.value, label: v?.options?.find((o) => o.value === st.value)?.label ?? st.value, weight: st.weight })),
      announceChannel: platform.setting<string | null>(s.id, 'discord.announceChannel', null),
      announcements: platform.activity(s.id, 100).filter((a) => a.text.startsWith('📣') || a.text.startsWith('📅')).slice(0, 15),
    };
  });

  router.post('/api/servers/:id/events/:eid/:cmd', (r) => {
    const s = server(r, 'manager');
    const cmd = r.params.cmd!;
    if (cmd === 'auto') runtimes.setEventAuto(s.id, me(r), r.params.eid!, !!r.body.enabled);
    else if (cmd === 'seek') runtimes.eventSeek(s.id, me(r), r.params.eid!, Number(r.body.minutes));
    else if (['start', 'stop', 'pause', 'resume', 'restart'].includes(cmd)) runtimes.eventControl(s.id, me(r), r.params.eid!, cmd as 'start');
    else throw new HttpError(404, 'Commande inconnue.');
    deps.voice.refresh();
    return runtimes.require(s.id).live();
  });

  router.post('/api/servers/:id/weather', (r) => {
    const s = server(r, 'manager');
    if (r.body.auto !== undefined) runtimes.setWeatherAuto(s.id, me(r), !!r.body.auto);
    if (r.body.value) runtimes.setWeather(s.id, me(r), String(r.body.value), r.body.minutes ? Math.max(1, Number(r.body.minutes)) : undefined);
    deps.voice.refresh();
    return runtimes.require(s.id).live();
  });

  router.put('/api/servers/:id/discord/announce', (r) => {
    const s = server(r, 'manager');
    platform.setSetting(s.id, 'discord.announceChannel', r.body.channel || null);
    platform.audit(s.id, me(r).id, 'discord.announce', r.body.channel ? 'Salon d’annonces choisi' : 'Annonces Discord désactivées');
    return { ok: true };
  });

  router.put('/api/servers/:id/discord/help', (r) => {
    const s = server(r, 'manager');
    const channel = typeof r.body.channel === 'string' && /^\d{17,20}$/.test(r.body.channel) ? r.body.channel : null;
    platform.setSetting(s.id, 'discord.helpChannel', channel);
    platform.audit(s.id, me(r).id, 'discord.help', channel ? 'Salon d’aide choisi' : 'Salon d’aide retiré');
    return { ok: true };
  });

  router.get('/api/servers/:id/audit', (r) => platform.auditLog(server(r, 'viewer').id, 100));
  router.get('/api/servers/:id/activity', (r) => {
    const s = server(r, 'viewer');
    const meta = platform.playerMeta(s.id);
    return platform.activity(s.id, 100).map((a) => ({ ...a, playerName: a.playerId ? meta.get(a.playerId)?.name ?? a.playerId : null }));
  });

  // ---------------------------------------------------------------------------
  // Discord & voix
  // ---------------------------------------------------------------------------

  router.get('/api/servers/:id/discord', async (r) => {
    const s = server(r, 'viewer');
    const g = s.guildId ? await deps.discord.guild(s.guildId).catch(() => ({ inGuild: false, channels: [] })) : { inGuild: false, channels: [] };
    const v = deps.voice.status();
    return {
      core: deps.discord.status(),
      invite: deps.discord.inviteUrl(s.guildId),
      guildId: s.guildId,
      guild: g,
      channels: channelsOf(s.id),
      announceChannel: platform.setting<string | null>(s.id, 'discord.announceChannel', null),
      helpChannel: platform.setting<string | null>(s.id, 'discord.helpChannel', null),
      workers: v.workers.map((w) => ({ ...w, installed: s.guildId ? w.guilds.includes(s.guildId) : false })),
      ffmpeg: v.ffmpeg,
      unplaced: v.unplaced.filter((u) => u.serverId === s.id),
      voiceAlways: !!runtimes.engine(s.id)?.world.settings.voiceAlways,
      voiceNeed: (() => {
        const e = runtimes.engine(s.id);
        return e ? voiceNeed(e, channelsOf(s.id)) : 0;
      })(),
    };
  });

  router.post('/api/servers/:id/discord/provision', async (r) => {
    const s = server(r, 'manager');
    if (!s.guildId) throw new HttpError(400, 'Associe d’abord un serveur Discord à ce monde.');
    let created: Record<string, BuildingChannels>;
    try {
      created = await deps.discord.provision(s.id, r.body.buildings);
    } catch (e) {
      throw new HttpError(502, (e as Error).message);
    }
    platform.setSetting(s.id, 'discord.channels', { ...channelsOf(s.id), ...created });
    await deps.discord.syncBuildings(s.id, true).catch(() => {});
    platform.audit(s.id, me(r).id, 'discord.provision', `Salons créés ou vérifiés : ${Object.keys(created).length} bâtiment(s)`);
    deps.voice.refresh();
    return channelsOf(s.id);
  });

  router.put('/api/servers/:id/discord/channels', (r) => {
    const s = server(r, 'manager');
    const building = String(r.body.building ?? '');
    const all = channelsOf(s.id);
    all[building] = { text: r.body.text || undefined, voice: r.body.voice || undefined };
    platform.setSetting(s.id, 'discord.channels', all);
    platform.audit(s.id, me(r).id, 'discord.channels', `Salons du bâtiment ${building} modifiés`);
    void deps.discord.syncBuildings(s.id, true).catch(() => {});
    deps.voice.refresh();
    return all;
  });

  router.post('/api/servers/:id/discord/sync', async (r) => {
    const s = server(r, 'manager');
    await deps.discord.syncBuildings(s.id, true);
    return { ok: true };
  });

  router.get('/api/servers/:id/discord/diagnose', async (r) => {
    const s = server(r, 'viewer');
    if (!s.guildId) return { checks: [{ level: 'error', label: 'Aucun serveur Discord associé à ce monde' }] };
    return { checks: await deps.discord.diagnose(s.id) };
  });

  // Secours : redonner au joueur le rôle de sa région et l'emmener dans son salon.
  router.post('/api/servers/:id/players/:pid/resync', async (r) => {
    const s = server(r, 'manager');
    try {
      const summary = await deps.discord.resyncPlayer(s.id, r.params.pid!);
      platform.audit(s.id, me(r).id, 'player.intervention', `Région resynchronisée : ${summary}`, { playerId: r.params.pid });
      return { summary };
    } catch (e) {
      throw new HttpError(502, (e as Error).message);
    }
  });

  // Niveau d'un bâtiment (amélioration terminée ou annulée à la main).
  router.post('/api/servers/:id/buildings/:bid/level', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminLevel(s.id, me(r), r.params.bid!, Number(r.body.level)) };
  });

  // Commandes : poster ou retirer une commande à la main ; retirer un titre de seigneur.
  router.post('/api/servers/:id/buildings/:bid/contracts', (r) => {
    const s = server(r, 'manager');
    const price = r.body.unitPrice === undefined || r.body.unitPrice === '' ? undefined : Number(r.body.unitPrice);
    return { summary: runtimes.adminContract(s.id, me(r), r.params.bid!, String(r.body.module ?? ''), String(r.body.item ?? ''), Number(r.body.qty), price, r.body.note ? String(r.body.note) : undefined) };
  });
  router.delete('/api/servers/:id/buildings/:bid/contracts/:module/:cid', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminControl(s.id, me(r), 'contract.cancel', (e) => e.adminContractCancel(r.params.bid!, r.params.module!, r.params.cid!)) };
  });
  router.delete('/api/servers/:id/buildings/:bid/lord', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminControl(s.id, me(r), 'lord.remove', (e) => e.adminLordRemove(r.params.bid!)) };
  });

  // La Couronne : le Roi, les décrets, les domaines.
  router.get('/api/servers/:id/crown', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return { published: false };
    const meta = platform.playerMeta(s.id);
    const a = me(r);
    return { published: true, ...engine.crownReport(), people: engine.playerIds().map((p) => ({ id: p, name: meta.get(p)?.name ?? p })), myDiscordId: a.discordId, myName: a.displayName };
  });
  router.post('/api/servers/:id/crown/king', (r) => {
    const s = server(r, 'manager');
    const player = r.body.player ? String(r.body.player) : null;
    const meta = platform.playerMeta(s.id);
    const name = String(r.body.name ?? '').trim() || (player ? (meta.get(player)?.name ?? (player === me(r).discordId ? me(r).displayName : player)) : '');
    return { summary: runtimes.adminEconomy(s.id, me(r), 'crown.king', (e) => e.adminSetKing(player, name)) };
  });
  router.post('/api/servers/:id/crown/decree', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminEconomy(s.id, me(r), 'crown.decree', (e) => e.adminDecree(String(r.body.key ?? ''), Number(r.body.value))) };
  });

  // Économie : tableau de bord, frappe royale, presse cassée (événement).
  router.get('/api/servers/:id/economy', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return { enabled: false, published: false };
    const meta = platform.playerMeta(s.id);
    const cur = engine.world.stats.find((x) => x.id === (engine.world.economy?.currency ?? engine.world.stats.find((y) => y.kind === 'currency')?.id));
    return { ...engine.economy(), published: true, unit: cur ? (cur.unit ?? cur.name.toLowerCase()) : '', settings: engine.world.economy ?? null, people: engine.playerIds().map((p) => ({ id: p, name: meta.get(p)?.name ?? p })) };
  });
  router.post('/api/servers/:id/economy/mint', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminEconomy(s.id, me(r), 'economy.mint', (e) => e.adminMint(Math.trunc(Number(r.body.amount)))) };
  });
  router.post('/api/servers/:id/economy/break', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminEconomy(s.id, me(r), 'economy.break', (e) => e.adminBreakPress()) };
  });

  // Trésor de la Couronne : verser à un habitant (ou reprendre, montant négatif).
  router.post('/api/servers/:id/treasury', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.adminTreasury(s.id, me(r), String(r.body.player ?? ''), String(r.body.stat ?? ''), Number(r.body.amount), r.body.reason ? String(r.body.reason) : undefined) };
  });

  // Gazette : aperçu de la prochaine édition, publication immédiate.
  router.get('/api/servers/:id/gazette', (r) => {
    const s = server(r, 'viewer');
    const engine = runtimes.engine(s.id);
    if (!engine) return { text: '', hour: 20, enabled: false, published: false };
    return { ...engine.gazettePreview(), published: true, channel: platform.setting<string | null>(s.id, 'discord.gazetteChannel', null) };
  });
  router.post('/api/servers/:id/gazette/publish', (r) => {
    const s = server(r, 'manager');
    return { summary: runtimes.gazetteNow(s.id, me(r)) };
  });

  // Secours : replacer un joueur sur une case de la carte.
  router.post('/api/servers/:id/players/:pid/place', (r) => {
    const s = server(r, 'manager');
    const x = Number(r.body.x);
    const y = Number(r.body.y);
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new HttpError(400, 'Case invalide.');
    return { summary: runtimes.adminPlace(s.id, me(r), r.params.pid!, x, y) };
  });

  // ---------------------------------------------------------------------------
  // Médiathèque
  // ---------------------------------------------------------------------------

  router.get('/api/servers/:id/audio', (r) => {
    const s = server(r, 'viewer');
    // Sons référencés par le contenu publié mais absents de la médiathèque.
    const used = new Set<string>();
    const w = platform.published(s.id)?.world;
    for (const b of w?.buildings ?? []) {
      const amb = b.audio?.ambience;
      if (typeof amb === 'string') used.add(amb);
      else amb?.cases.forEach((c) => (c.sound && used.add(c.sound), c.music && used.add(c.music), c.message && used.add(c.message)));
      if (b.audio?.music) used.add(b.audio.music);
      if (b.audio?.welcome) used.add(b.audio.welcome);
    }
    JSON.stringify(w ?? {}).replace(/"type":"audio\.play","sound":"([^"]+)"/g, (_, k: string) => (used.add(k), ''));
    for (const c of w?.characters ?? []) c.chatter?.lines.forEach((l) => l.sound && used.add(l.sound));
    // Sons des combats : modules et créatures.
    for (const b of w?.buildings ?? []) for (const m of b.modules) if (m.type === 'combat') Object.values(m.sounds ?? {}).forEach((k) => k && used.add(k));
    for (const c of w?.creatures ?? []) Object.values(c.sounds ?? {}).forEach((k) => k && used.add(k));
    // Bruitages de lancement des fournées (marmite, brassin…).
    for (const b of w?.buildings ?? []) for (const m of b.modules) if (m.type === 'production' && m.startSound) used.add(m.startSound);
    for (const b of w?.buildings ?? []) for (const m of b.modules) if (m.type === 'diceDuel' && m.sound) used.add(m.sound);
    const list = platform.audioList(s.id);
    const have = new Set(list.map((a) => a.key));
    // Un son est fourni tel quel ou en variantes numérotées (« foret-hache-1 », « -2 »…), tirées au hasard au jeu.
    const missing = [...used].filter((k) => !isProvided(k, have)).sort();
    // Sons manquants déjà fournis avec un modèle : importables d'un clic.
    const bundled = new Set(platform.templateSounds().keys());
    return { sounds: list.map(({ file: _f, ...a }) => a), missing, bundled: missing.filter((k) => isProvided(k, bundled)), outdated: outdatedSounds(s.id).map((x) => x.key) };
  });

  /** Empreinte d'un fichier (mémorisée par chemin, taille et date). */
  const hashCache = new Map<string, string>();
  const fileHash = (path: string) => {
    const st = statSync(path);
    const k = `${path}|${st.size}|${st.mtimeMs}`;
    let v = hashCache.get(k);
    if (!v) hashCache.set(k, (v = createHash('sha1').update(readFileSync(path)).digest('hex')));
    return v;
  };

  /** Sons du serveur dont le modèle fournit une version différente (son retravaillé depuis l'import). */
  const outdatedSounds = (serverId: string) => {
    const bundled = platform.templateSounds();
    const dir = join(deps.audioDir, serverId);
    const out: { key: string; file: string; src: { path: string; ext: string } }[] = [];
    for (const a of platform.audioList(serverId)) {
      const src = bundled.get(a.key);
      const path = join(dir, a.file);
      if (!src || !existsSync(path)) continue;
      if (statSync(path).size !== statSync(src.path).size || fileHash(path) !== fileHash(src.path)) out.push({ key: a.key, file: a.file, src });
    }
    return out;
  };

  /** Remplace les sons du serveur par la version actuelle fournie avec le modèle (à la demande d'un gestionnaire). */
  const updateBundled = (serverId: string, account: Account) => {
    const dir = join(deps.audioDir, serverId);
    const done: string[] = [];
    for (const o of outdatedSounds(serverId)) {
      const file = `${o.key}${o.src.ext}`;
      if (file !== o.file) rmSync(join(dir, o.file), { force: true });
      copyFileSync(o.src.path, join(dir, file));
      platform.db
        .prepare('UPDATE audio SET file = ?, mime = ?, size = ? WHERE server_id = ? AND key = ?')
        .run(file, EXT_MIME[o.src.ext] ?? 'audio/mpeg', statSync(o.src.path).size, serverId, o.key);
      done.push(o.key);
    }
    if (done.length) {
      platform.audit(serverId, account.id, 'audio.template', `${done.length} son(s) mis à jour depuis le modèle`);
      deps.voice.refresh();
    }
    return done;
  };

  router.post('/api/servers/:id/audio/update-from-template', (r) => {
    const s = server(r, 'manager');
    const updated = updateBundled(s.id, me(r));
    return { updated: updated.length, keys: updated };
  });

  /** Importe les sons manquants fournis avec les modèles (sans jamais remplacer un son déjà importé). */
  const importBundled = (serverId: string, account: Account, keys?: string[]) => {
    // Brouillon d'abord (« Reprendre le modèle » vient d'y mettre le nouveau monde), puis la version publiée.
    const worlds = [platform.draft(serverId)?.world, platform.published(serverId)?.world];
    const kindOf = (key: string) => worlds.map((w) => soundKind(w, key)).find((k) => k !== 'sfx') ?? 'sfx';
    const have = new Set(platform.audioList(serverId).map((a) => a.key));
    const bundled = platform.templateSounds();
    const dir = join(deps.audioDir, serverId);
    mkdirSync(dir, { recursive: true });
    const done: string[] = [];
    for (const [key, src] of bundled) {
      if (have.has(key) || (keys && !keys.some((k) => k === key || variantsOf(k, [key]).length))) continue;
      const file = `${key}${src.ext}`;
      copyFileSync(src.path, join(dir, file));
      platform.db
        .prepare('INSERT INTO audio (server_id, key, name, kind, file, mime, size, volume, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING')
        .run(serverId, key, key, kindOf(key), file, EXT_MIME[src.ext] ?? 'audio/mpeg', statSync(src.path).size, Date.now());
      done.push(key);
    }
    if (done.length) {
      platform.audit(serverId, account.id, 'audio.template', `${done.length} son(s) fourni(s) avec le modèle importé(s)`);
      deps.voice.refresh();
    }
    return done;
  };

  router.post('/api/servers/:id/audio/from-template', (r) => {
    const s = server(r, 'manager');
    const keys = Array.isArray(r.body.keys) ? r.body.keys.map(String) : undefined;
    const imported = importBundled(s.id, me(r), keys);
    return { imported: imported.length, keys: imported };
  });

  router.add(
    'POST',
    '/api/servers/:id/audio',
    (r) => {
      const s = server(r, 'manager');
      const mime = String(r.headers['content-type'] ?? '').split(';')[0]!.trim();
      const ext = AUDIO_TYPES[mime];
      if (!ext) throw new HttpError(415, 'Format non pris en charge (MP3, WAV, OGG, OPUS, FLAC, M4A, AAC, WEBM).');
      if (!r.raw?.length) throw new HttpError(400, 'Fichier vide.');
      const name = String(r.query.get('name') ?? 'Son').slice(0, 80);
      const kind = String(r.query.get('kind') ?? 'sfx');
      if (!['ambience', 'music', 'voice', 'sfx'].includes(kind)) throw new HttpError(400, 'Type de son invalide.');
      const key = slugify(r.query.get('key') || name);
      const dir = join(deps.audioDir, s.id);
      mkdirSync(dir, { recursive: true });
      const file = `${key}${ext}`;
      writeFileSync(join(dir, file), r.raw);
      platform.db
        .prepare(
          'INSERT INTO audio (server_id, key, name, kind, file, mime, size, volume, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET name = excluded.name, kind = excluded.kind, file = excluded.file, mime = excluded.mime, size = excluded.size',
        )
        .run(s.id, key, name, kind, file, mime, r.raw.length, Date.now());
      platform.audit(s.id, me(r).id, 'audio.upload', `Son « ${name} » (${key}) importé`);
      deps.voice.refresh();
      return platform.audio(s.id, key);
    },
    { raw: true },
  );

  router.get('/api/servers/:id/audio/:key/file', (r) => {
    const s = server(r, 'viewer');
    const a = platform.audio(s.id, r.params.key!);
    const path = a && join(deps.audioDir, s.id, a.file);
    if (!a || !path || !existsSync(path)) throw new HttpError(404, 'Son introuvable.');
    return new FileReply(path, a.mime);
  });

  router.put('/api/servers/:id/audio/:key', (r) => {
    const s = server(r, 'manager');
    const a = platform.audio(s.id, r.params.key!);
    if (!a) throw new HttpError(404, 'Son introuvable.');
    const kind = r.body.kind ?? a.kind;
    if (!['ambience', 'music', 'voice', 'sfx'].includes(kind)) throw new HttpError(400, 'Type de son invalide.');
    const volume = Math.max(0, Math.min(1, Number(r.body.volume ?? a.volume)));
    platform.db.prepare('UPDATE audio SET name = ?, kind = ?, volume = ? WHERE server_id = ? AND key = ?').run(String(r.body.name ?? a.name).slice(0, 80), kind, volume, s.id, a.key);
    return platform.audio(s.id, a.key);
  });

  router.delete('/api/servers/:id/audio/:key', (r) => {
    const s = server(r, 'manager');
    const a = platform.audio(s.id, r.params.key!);
    if (!a) throw new HttpError(404, 'Son introuvable.');
    rmSync(join(deps.audioDir, s.id, a.file), { force: true });
    platform.db.prepare('DELETE FROM audio WHERE server_id = ? AND key = ?').run(s.id, a.key);
    platform.audit(s.id, me(r).id, 'audio.delete', `Son « ${a.name} » supprimé`);
    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // Administration de la plateforme
  // ---------------------------------------------------------------------------

  router.get('/api/admin/overview', (r) => {
    admin(r);
    const v = deps.voice.status();
    return {
      accounts: platform.listAccounts(),
      servers: platform.allServers().map((s) => ({ ...s, content: platform.contentStatus(s.id), members: platform.members(s.id).length })),
      core: deps.discord.status(),
      workers: v.workers,
      ffmpeg: v.ffmpeg,
      version: deps.version,
      registration: platform.opts.allowRegistration,
      requests: platform.accessRequests(),
    };
  });

  // Demandes d'accès (connexions Discord refusées) : créer le compte, et donner l'accès à un monde si demandé.
  router.post('/api/admin/requests/:did/accept', (r) => {
    const a = admin(r);
    const acc = platform.acceptAccessRequest(String(r.params.did));
    platform.audit(null, a.id, 'account.create', `Compte ${acc.username} créé (demande d’accès Discord acceptée)`);
    if (r.body.serverId && r.body.role) platform.setMember(String(r.body.serverId), a, acc.username, r.body.role);
    return acc;
  });
  router.delete('/api/admin/requests/:did', (r) => {
    admin(r);
    platform.dismissAccessRequest(String(r.params.did));
    return { ok: true };
  });

  router.post('/api/admin/accounts', (r) => {
    const a = admin(r);
    const acc = platform.createAccount({
      username: String(r.body.username ?? ''),
      password: r.body.password ? String(r.body.password) : undefined,
      displayName: r.body.displayName,
      platformRole: r.body.platformAdmin ? 'platform_admin' : 'user',
      discordId: r.body.discordId ? String(r.body.discordId) : undefined,
    });
    platform.audit(null, a.id, 'account.create', `Compte ${acc.username} créé`);
    return acc;
  });

  router.post('/api/admin/accounts/:aid/password', (r) => {
    const a = admin(r);
    platform.setPassword(Number(r.params.aid), String(r.body.password ?? ''));
    platform.audit(null, a.id, 'account.password', `Mot de passe du compte ${r.params.aid} réinitialisé`);
    return { ok: true };
  });

  router.delete('/api/admin/accounts/:aid', (r) => {
    const a = admin(r);
    if (Number(r.params.aid) === a.id) throw new HttpError(400, 'Tu ne peux pas supprimer ton propre compte.');
    platform.deleteAccount(Number(r.params.aid));
    return { ok: true };
  });
}
