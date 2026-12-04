import { h, clear, toast, field, modal, dateTime, selectField, ago } from '../ui.ts';
import { del, get, post, put } from '../api.ts';
import { state, loadSession } from '../store.ts';

const WEEK = 7 * 24 * 3600 * 1000;
export const isNew = (a: { createdAt: number }) => Date.now() - a.createdAt < WEEK;

const ROLES = [
  { value: 'viewer', label: 'Lecture — consulter' },
  { value: 'editor', label: 'Éditeur — modifier et publier le contenu' },
  { value: 'manager', label: 'Gestionnaire — en plus : joueurs, Discord, sons' },
  { value: 'owner', label: 'Propriétaire — en plus : accès et suppression' },
];

/** Administration de la plateforme : comptes, mondes, connexions Discord. */
export async function adminPage(main: HTMLElement) {
  const o = await get('/api/admin/overview');
  const newAccount = () => {
    const f = { username: '', discordId: '', password: '', displayName: '', platformAdmin: false };
    modal(
      'Nouveau compte',
      h(
        'div',
        { class: 'form' },
        field(f, 'username', { label: 'Identifiant' }, () => {}),
        field(f, 'displayName', { label: 'Nom affiché' }, () => {}),
        field(f, 'discordId', {
          label: 'Identifiant Discord',
          placeholder: '17 à 20 chiffres',
          hint: 'Recommandé : la personne se connecte avec Discord, sans mot de passe. Dans Discord : Mode développeur, puis clic droit sur son nom › Copier l’identifiant.',
        }, () => {}),
        field(f, 'password', { label: 'Mot de passe provisoire', type: 'password', hint: 'Facultatif si l’identifiant Discord est renseigné. Sinon 8 caractères minimum, à transmettre à la personne.' }, () => {}),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e: Event) => (f.platformAdmin = (e.target as HTMLInputElement).checked) }), 'Administrateur de la plateforme'),
      ),
      [{ label: 'Créer', onclick: async (close) => {
        try {
          await post('/api/admin/accounts', f);
          toast('Compte créé.');
          close();
          void adminPage(main);
        } catch (e) {
          toast((e as Error).message, 'error');
        }
      } }],
    );
  };
  clear(
    main,
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Administration'), h('p', { class: 'muted' }, `KingdomEngine ${o.version} · inscriptions ${o.registration ? 'ouvertes' : 'fermées'}`)), h('button', { class: 'btn primary', onclick: newAccount }, 'Nouveau compte')),
      serverBox(),
      h(
        'div',
        { class: 'columns' },
        h(
          'section',
          { class: 'block' },
          h('h2', null, 'Connexions Discord'),
          h('p', null, 'Bot principal : ', o.core.configured ? h('span', { class: `tag ${o.core.online ? 'ok' : 'bad'}` }, o.core.online ? `En ligne · ${o.core.tag}` : 'Hors ligne') : h('span', { class: 'tag' }, 'Non configuré (KINGDOM_CORE_TOKEN)')),
          h('p', null, `Voice Workers : ${o.workers.filter((w: any) => w.online).length} en ligne sur ${o.workers.length}. FFmpeg : ${o.ffmpeg ? 'disponible' : 'introuvable'}.`),
          o.workers.length ? h('ul', { class: 'plain' }, o.workers.map((w: any) => h('li', null, `${w.label} — ${w.online ? 'en ligne' : 'hors ligne'} · ${w.guilds.length} serveur(s)${w.presence ? ` · joue pour ${w.presence.name}` : ''}`))) : null,
        ),
        h(
          'section',
          { class: 'block' },
          h('h2', null, `Mondes (${o.servers.length})`),
          h('table', { class: 'grid' }, h('tbody', null, o.servers.map((s: any) => h('tr', null, h('td', null, s.name), h('td', { class: 'muted' }, s.guildId ?? 'sans Discord'), h('td', { class: 'r' }, `v${s.content.published?.version ?? '—'} · ${s.members} accès`), h('td', { class: 'r actions' }, s.guildId ? h('button', { class: 'btn small ghost', title: 'Libère le serveur Discord pour le relier à un autre monde', onclick: async () => {
            if (!confirm(`Détacher le serveur Discord ${s.guildId} du monde « ${s.name} » ? Le monde est conservé.`)) return;
            try {
              await put(`/api/servers/${s.id}`, { guildId: null });
              toast('Serveur Discord détaché.');
            } catch (e) {
              toast((e as Error).message, 'error');
            }
            void adminPage(main);
          } }, 'Détacher Discord') : null))))),
        ),
      ),
      o.requests.length
        ? h(
            'section',
            { class: 'block requests' },
            h('h2', null, `Demandes d’accès (${o.requests.length})`),
            h('p', { class: 'muted small' }, 'Ces personnes ont essayé de se connecter avec Discord, mais n’ont pas encore de compte (inscriptions fermées).'),
            h(
              'table',
              { class: 'grid' },
              h(
                'tbody',
                null,
                o.requests.map((q: any) =>
                  h(
                    'tr',
                    null,
                    h('td', null, h('span', { class: 'who-cell' }, q.avatarUrl ? h('img', { src: q.avatarUrl, alt: '', class: 'avatar', referrerpolicy: 'no-referrer' }) : h('span', { class: 'avatar' }, q.displayName[0]), h('span', null, h('b', null, q.displayName), h('small', { class: 'muted' }, ` @${q.username}`)))),
                    h('td', { class: 'muted', title: dateTime(q.lastAt) }, `${ago(q.lastAt)}${q.attempts > 1 ? ` · ${q.attempts} essais` : ''}`),
                    h(
                      'td',
                      { class: 'r actions' },
                      h('button', { class: 'btn small primary', onclick: () => acceptRequest(q, o.servers, () => void adminPage(main)) }, 'Créer son compte'),
                      h('button', { class: 'btn small ghost', onclick: async () => {
                        await del(`/api/admin/requests/${q.discordId}`).catch((e) => toast(e.message, 'error'));
                        void adminPage(main);
                      } }, 'Ignorer'),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
      h(
        'section',
        { class: 'block' },
        h('h2', null, `Comptes (${o.accounts.length})`),
        h('p', { class: 'muted small' }, o.accounts.filter(isNew).length ? `${o.accounts.filter(isNew).length} compte(s) créé(s) cette semaine, en haut de la liste. Pour qu’une personne voie un monde, donne-lui l’accès.` : 'Les comptes les plus récents sont en haut. Pour qu’une personne voie un monde, donne-lui l’accès.'),
        h(
          'table',
          { class: 'grid' },
          h('thead', null, h('tr', null, h('th', null, 'Compte'), h('th', null, 'Connexion'), h('th', null, 'Rôle'), h('th', null, 'Mondes'), h('th', null, 'Créé'), h('th', null, ''))),
          h(
            'tbody',
            null,
            o.accounts.map((a: any) =>
              h(
                'tr',
                null,
                h('td', null, a.displayName, h('small', { class: 'muted' }, ` ${a.username}`), isNew(a) ? h('span', { class: 'tag ok' }, 'Nouveau') : null),
                h('td', null, [a.discordId ? `Discord${a.discordName ? ` · ${a.discordName}` : ''}` : null, a.hasPassword ? 'mot de passe' : null].filter(Boolean).join(' + ') || '—', a.lastLoginAt ? h('small', { class: 'muted' }, ` · ${dateTime(a.lastLoginAt)}`) : null),
                h('td', null, a.platformRole === 'platform_admin' ? h('span', { class: 'tag ok' }, 'Administrateur') : 'Utilisateur'),
                h('td', null, a.servers ? String(a.servers) : h('span', { class: 'warn-text' }, 'aucun')),
                h('td', { title: dateTime(a.createdAt) }, ago(a.createdAt)),
                h(
                  'td',
                  { class: 'r actions' },
                  o.servers.length && a.platformRole !== 'platform_admin' ? h('button', { class: 'btn small primary', onclick: () => grantAccess(a, o.servers, () => void adminPage(main)) }, 'Donner l’accès') : null,
                  h('button', { class: 'btn small', onclick: () => {
                    const pw = prompt(`Nouveau mot de passe pour ${a.username} (8 caractères minimum) :`);
                    if (pw) void post(`/api/admin/accounts/${a.id}/password`, { password: pw }).then(() => toast('Mot de passe réinitialisé.')).catch((e) => toast(e.message, 'error'));
                  } }, 'Mot de passe'),
                  a.id !== state.account?.id
                    ? h('button', { class: 'btn small ghost danger-text', onclick: async () => {
                        if (!confirm(`Supprimer le compte ${a.username} ? Ses mondes sont conservés.`)) return;
                        await del(`/api/admin/accounts/${a.id}`).catch((e) => toast(e.message, 'error'));
                        void adminPage(main);
                      } }, 'Supprimer')
                    : null,
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Donne à un compte l'accès à un monde (rôle au choix), sans passer par les paramètres du monde. */
export function grantAccess(a: { username: string; displayName: string }, servers: { id: string; name: string }[], done: () => void) {
  const f = { server: servers[0]!.id, role: 'viewer' };
  modal(
    `Donner l’accès à ${a.displayName}`,
    h(
      'div',
      { class: 'form' },
      selectField('Monde', f.server, servers.map((s) => ({ value: s.id, label: s.name })), (v) => (f.server = v)),
      selectField('Rôle', f.role, ROLES, (v) => (f.role = v)),
      h('p', { class: 'field-hint' }, 'Lecture suffit pour superviser. Gestionnaire permet aussi d’intervenir sur les joueurs et de piloter les événements.'),
    ),
    [{ label: 'Donner l’accès', kind: 'primary', onclick: async (close) => {
      try {
        await put(`/api/servers/${f.server}/members`, { username: a.username, role: f.role });
        toast(`Accès donné à ${a.displayName}.`);
        close();
        await loadSession();
        done();
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    } }],
  );
}

/** Accepte une demande d'accès : crée le compte relié à son Discord et, au choix, lui ouvre un monde. */
export function acceptRequest(q: { discordId: string; displayName: string }, servers: { id: string; name: string }[], done: () => void) {
  const f = { serverId: servers[0]?.id ?? '', role: 'viewer' };
  modal(
    `Créer le compte de ${q.displayName}`,
    h(
      'div',
      { class: 'form' },
      h('p', null, 'Il se connectera avec son compte Discord, sans mot de passe.'),
      selectField('Lui donner accès à', f.serverId, [...servers.map((s) => ({ value: s.id, label: s.name })), { value: '', label: 'Aucun monde pour l’instant' }], (v) => (f.serverId = v)),
      selectField('Rôle', f.role, ROLES, (v) => (f.role = v)),
      h('p', { class: 'field-hint' }, 'Lecture suffit pour superviser. Gestionnaire permet aussi d’intervenir sur les joueurs et de piloter les événements.'),
    ),
    [{ label: 'Créer le compte', kind: 'primary', onclick: async (close) => {
      try {
        await post(`/api/admin/requests/${q.discordId}/accept`, f.serverId ? f : {});
        toast(`Compte de ${q.displayName} créé.`);
        close();
        await loadSession();
        done();
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    } }],
  );
}

interface SystemStatus {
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

/**
 * Serveur : version installée, version disponible sur GitHub, mise à jour en un bouton (pratique depuis un
 * téléphone). Le bouton dépose une demande : le minuteur du serveur la fait dans les 5 minutes.
 */
export function serverBox(): HTMLElement {
  const box = h('section', { class: 'block server-box' });
  let poll: number | undefined;
  const draw = async (fetch: boolean) => {
    let st: SystemStatus;
    try {
      st = await get<SystemStatus>(`/api/system${fetch ? '?fetch=1' : ''}`);
    } catch (e) {
      clear(box, h('h2', null, '🖥️ Serveur'), h('p', { class: 'muted' }, (e as Error).message));
      return;
    }
    const upToDate = st.upstream && st.behind === 0;
    const waiting = !!st.requested;
    clear(
      box,
      h('h2', null, '🖥️ Serveur'),
      !st.git
        ? h('p', { class: 'muted' }, 'Pas d’installation à mettre à jour ici.')
        : h(
            'div',
            { class: 'server-grid' },
            h('div', null, h('div', { class: 'muted small' }, 'Version en ligne'), h('div', { class: 'big' }, st.commit ?? '?'), h('div', { class: 'small' }, st.subject ?? ''), h('div', { class: 'muted small' }, `branche ${st.branch ?? '?'} · démarré ${ago(st.startedAt)}`)),
            h(
              'div',
              null,
              h('div', { class: 'muted small' }, 'Sur GitHub'),
              st.upstream
                ? [h('div', { class: 'big' }, st.remoteCommit ?? '?'), h('div', { class: 'small' }, upToDate ? '✅ Le serveur est à jour.' : `⬆️ ${st.behind} nouveauté${(st.behind ?? 0) > 1 ? 's' : ''} à installer`), st.remoteSubject && !upToDate ? h('div', { class: 'muted small' }, st.remoteSubject) : null]
                : h('div', { class: 'small warn-text' }, '⚠️ Cette branche ne suit aucune branche de GitHub : la mise à jour automatique ne peut rien faire.'),
              st.fetchError ? h('div', { class: 'small warn-text' }, st.fetchError) : null,
            ),
          ),
      st.auto ? h('p', { class: 'small' }, h('b', null, 'Dernier passage de la mise à jour automatique '), h('span', { class: 'muted' }, `(${ago(st.auto.at)}) : `), st.auto.message) : st.git ? h('p', { class: 'muted small' }, 'Pas encore de passage de la mise à jour automatique enregistré (il apparaîtra après la prochaine mise à jour du serveur).') : null,
      st.failed ? h('p', { class: 'small warn-text' }, `⚠️ La version ${st.failed} a échoué aux tests : elle n’est pas installée, l’ancienne reste en ligne.`) : null,
      waiting ? h('p', { class: 'small' }, `⏳ Mise à jour demandée ${ago(st.requested!.at)} par ${st.requested!.by} : le serveur s’en occupe dans les 5 minutes, puis redémarre (une minute environ). Ensuite, pense à republier le monde si son modèle a changé.`) : null,
      st.git
        ? h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn ghost', onclick: () => void draw(true) }, '🔄 Vérifier sur GitHub'),
            st.upstream
              ? h(
                  'button',
                  {
                    class: 'btn primary',
                    disabled: waiting || upToDate,
                    onclick: async () => {
                      try {
                        await post('/api/system/update', {});
                        toast('Mise à jour demandée : le serveur s’en occupe dans les 5 minutes.');
                        await draw(false);
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    },
                  },
                  upToDate ? 'À jour' : '⬆️ Mettre à jour maintenant',
                )
              : h(
                  'button',
                  {
                    class: 'btn primary',
                    onclick: async () => {
                      try {
                        toast((await post<{ summary: string }>('/api/system/upstream', {})).summary);
                        await draw(true);
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    },
                  },
                  '🔗 Relier la branche à GitHub',
                ),
          )
        : null,
      h('p', { class: 'muted small' }, 'La mise à jour installe le programme (moteur, bot, Studio). Les modèles de mondes, eux, ne changent en jeu qu’une fois republiés : Publier › choisir le modèle › Reprendre › Publier.'),
    );
    // Une demande en cours : on regarde toutes les 20 secondes (le serveur redémarre, puis la version change).
    window.clearTimeout(poll);
    if (waiting) poll = window.setTimeout(() => (box.isConnected ? void draw(false).catch(() => {}) : undefined), 20_000);
  };
  void draw(true);
  return box;
}
