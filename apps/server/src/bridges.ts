/** Contrats entre l'API et les connexions Discord (bot principal et Voice Workers). */
import type { BuildingChannels } from './voice/planner.ts';

export interface GuildChannel {
  id: string;
  name: string;
  type: 'text' | 'voice' | 'category';
  parentId?: string | null;
}

export interface DiscordBridge {
  /** État du bot principal. */
  status(): { configured: boolean; online: boolean; tag?: string; applicationId?: string; error?: string };
  inviteUrl(guildId?: string | null): string | null;
  guild(guildId: string): Promise<{ inGuild: boolean; name?: string; members?: number; channels: GuildChannel[] }>;
  /** Crée (ou retrouve) la catégorie et les salons texte/vocal de chaque bâtiment. */
  provision(serverId: string, buildingIds?: string[]): Promise<Record<string, BuildingChannels>>;
  /**
   * Met les salons des bâtiments en conformité (accès par le salon vocal, lecture seule,
   * panneau d'entrée à jour). force : tout revérifier, même si rien n'a changé.
   */
  syncBuildings(serverId: string, force?: boolean): Promise<void>;
  /** Secours : redonne au joueur le rôle de sa région et l'emmène dans le salon de la région. */
  resyncPlayer(serverId: string, playerId: string): Promise<string>;
  /** Bilan Discord : droits du bot, rôles, salons. */
  diagnose(serverId: string): Promise<DiscordCheck[]>;
}

export interface DiscordCheck {
  level: 'ok' | 'warning' | 'error';
  label: string;
  detail?: string;
}

export interface VoiceBridge {
  status(): {
    workers: { key: string; label: string; online: boolean; configured: boolean; tag?: string; inviteUrl: string | null; guilds: string[]; presence: unknown; error: string | null }[];
    ffmpeg: boolean;
    unplaced: { serverId: string; building: string; reason: string }[];
  };
  /** Recalcule immédiatement les présences (après un changement de salons ou de contenu). */
  refresh(): void;
}

/** Implémentations neutres utilisées quand Discord n'est pas configuré (et dans les tests). */
export const offlineDiscord: DiscordBridge = {
  status: () => ({ configured: false, online: false }),
  inviteUrl: () => null,
  guild: async () => ({ inGuild: false, channels: [] }),
  provision: async () => {
    throw new Error('Bot principal non connecté : renseigne KINGDOM_CORE_TOKEN puis redémarre.');
  },
  syncBuildings: async () => {},
  resyncPlayer: async () => {
    throw new Error('Bot principal non connecté.');
  },
  diagnose: async () => [{ level: 'error', label: 'Bot principal non connecté', detail: 'Renseigne KINGDOM_CORE_TOKEN puis redémarre.' }],
};

export const offlineVoice: VoiceBridge = {
  status: () => ({ workers: [], ffmpeg: false, unplaced: [] }),
  refresh: () => {},
};
