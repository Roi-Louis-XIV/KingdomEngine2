/**
 * Serveur : version installée, version disponible sur GitHub, état de la mise à jour automatique, et demande de
 * mise à jour depuis le Studio (pratique depuis un téléphone).
 *
 * Le Studio ne met jamais le code à jour lui-même (il n'en a pas les droits) : il dépose une demande
 * (`<données>/.maj-demandee`) que le minuteur root `<nom>-auto-update` lit au passage suivant (5 minutes au plus).
 * Une demande passe outre l'attente « personne n'a joué depuis 15 minutes ». Le minuteur écrit son état dans
 * `<données>/.maj-auto-etat`. Rien ici ne bloque : une commande git qui échoue donne simplement un champ vide.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface SystemConfig {
  /** Dossier du code (dépôt git). */
  appDir: string;
  /** Dossier des données (base, demandes, état de la mise à jour automatique). */
  dataDir: string;
  version: string;
  startedAt: number;
}

export interface SystemStatus {
  version: string;
  startedAt: number;
  git: boolean;
  branch?: string;
  commit?: string;
  subject?: string;
  date?: string;
  upstream?: string;
  remoteCommit?: string;
  remoteSubject?: string;
  behind?: number;
  fetched: boolean;
  fetchError?: string;
  auto?: { at: number; message: string };
  failed?: string;
  requested?: { at: number; by: string };
}

function git(cwd: string, args: string[], timeout = 15_000): Promise<string | undefined> {
  return new Promise((done) => {
    execFile('git', args, { cwd, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out) => done(err ? undefined : out.trim()));
  });
}

export class System {
  private readonly config: SystemConfig;
  constructor(config: SystemConfig) {
    this.config = config;
  }

  private file(name: string) {
    return resolve(this.config.dataDir, name);
  }

  private read(name: string): string | undefined {
    try {
      return readFileSync(this.file(name), 'utf8').trim();
    } catch {
      return undefined;
    }
  }

  /** État complet ; `fetch` va d'abord voir ce qu'il y a de nouveau sur GitHub. */
  async status(fetch: boolean): Promise<SystemStatus> {
    const cwd = this.config.appDir;
    const out: SystemStatus = { version: this.config.version, startedAt: this.config.startedAt, git: existsSync(resolve(cwd, '.git')), fetched: false };
    if (out.git) {
      if (fetch) {
        const r = await git(cwd, ['fetch', '--quiet', 'origin'], 30_000);
        out.fetched = r !== undefined;
        if (!out.fetched) out.fetchError = 'GitHub injoignable depuis le serveur.';
      }
      out.branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
      const head = (await git(cwd, ['log', '-1', '--format=%h%x1f%s%x1f%cI']))?.split('\x1f');
      if (head) [out.commit, out.subject, out.date] = head;
      out.upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '@{u}']);
      if (out.upstream) {
        const remote = (await git(cwd, ['log', '-1', '--format=%h%x1f%s', '@{u}']))?.split('\x1f');
        if (remote) [out.remoteCommit, out.remoteSubject] = remote;
        const n = await git(cwd, ['rev-list', '--count', 'HEAD..@{u}']);
        if (n !== undefined) out.behind = Number(n);
      }
    }
    const etat = this.read('.maj-auto-etat');
    if (etat) {
      try {
        out.auto = { at: statSync(this.file('.maj-auto-etat')).mtimeMs, message: etat };
      } catch {
        /* rien */
      }
    }
    out.failed = this.read('.maj-auto-echec') || undefined;
    const req = this.read('.maj-demandee');
    if (req) {
      try {
        out.requested = JSON.parse(req) as { at: number; by: string };
      } catch {
        out.requested = { at: 0, by: '?' };
      }
    }
    return out;
  }

  /** Demande une mise à jour au minuteur (5 minutes au plus). */
  requestUpdate(by: string, now = Date.now()) {
    writeFileSync(this.file('.maj-demandee'), JSON.stringify({ at: now, by }));
  }

  /** Branche sans suivi (créée à la main) : la relier à la même branche sur GitHub. */
  async fixUpstream(): Promise<string> {
    const cwd = this.config.appDir;
    const branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!branch || branch === 'HEAD') throw new Error('Pas de branche en cours.');
    await git(cwd, ['fetch', '--quiet', 'origin'], 30_000);
    const ok = await git(cwd, ['branch', `--set-upstream-to=origin/${branch}`, branch]);
    if (ok === undefined) throw new Error(`La branche ${branch} n’existe pas sur GitHub.`);
    return `La branche ${branch} suit maintenant origin/${branch}.`;
  }
}
