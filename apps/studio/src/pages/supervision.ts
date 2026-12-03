/**
 * Supervision : suivre la partie en direct, d'un coup d'œil.
 * - Joueurs : une ligne compacte par joueur ; le détail (quêtes réussies, dépôts par objectif) se déplie.
 * - Objectifs collectifs : une carte chacun (ouvert, avancement, meilleurs contributeurs).
 * - Quêtes : qui a réussi quoi, qui l'a en cours.
 * Données rafraîchies toutes les 10 s.
 */
import { h, clear, ago, emptyState } from '../ui.ts';
import { get } from '../api.ts';
import { server } from '../store.ts';

type Sup = {
  players: {
    id: string;
    name: string;
    avatarUrl: string | null;
    lastSeen: number | null;
    building: string | null;
    stats: Record<string, number>;
    jobs: { name: string; emoji: string; level: number }[];
    quest: { id: string; name: string; done: boolean; since: number; steps: { label: string; n: number; target: number }[] } | null;
    questsDone: string[];
    contributions: Record<string, number>;
  }[];
  objectives: { key: string; building: string; name: string; emoji: string; open: boolean; percent: number; completed: boolean; total: number; count: number; top?: { name: string; qty: number }[] }[];
  quests: { id: string; name: string; difficulty: number }[];
};

type SortKey = 'name' | 'seen' | 'ecus' | 'xp' | 'quests' | 'contrib';

export async function supervisionPage(main: HTMLElement) {
  const s = server()!;
  let data: Sup = await get(`/api/servers/${s.id}/supervision`);
  let sort: SortKey = 'xp';
  let filter = '';
  const open = new Set<string>(); // joueurs dépliés
  const page = h('div', { class: 'page sup' });
  clear(main, page);

  const stars = (n: number) => '⭐'.repeat(Math.max(1, Math.min(3, n)));
  const questName = (id: string) => data.quests.find((q) => q.id === id)?.name ?? id;
  const totalContrib = (p: Sup['players'][number]) => Object.values(p.contributions).reduce((a, b) => a + b, 0);
  const objName = (key: string) => data.objectives.find((o) => o.key === key)?.name ?? key;
  // Noms de lieux souvent longs (« Forge du Dragon Noir ») : le début, le nom complet en survol.
  const short = (t: string | null, n = 18) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : (t ?? '—'));

  const objectivesBlock = () => {
    if (!data.objectives.length) return null;
    const list = [...data.objectives].sort((a, b) => Number(b.open && !b.completed) - Number(a.open && !a.completed) || Number(b.completed) - Number(a.completed));
    return h(
      'section',
      { class: 'block' },
      h('h2', null, 'Objectifs collectifs'),
      h('p', { class: 'muted' }, 'Les tâches communes du village (fête, récolte, urgences, chantier). Ce ne sont pas des quêtes : tout le monde y dépose.'),
      h(
        'div',
        { class: 'sup-objs' },
        list.map((o) =>
          h(
            'div',
            { class: `sup-obj${o.completed ? ' ok' : ''}${o.open && !o.completed ? ' live' : ''}${!o.open && !o.total && !o.percent ? ' idle' : ''}` },
            h('div', { class: 'sup-obj-head' }, h('b', null, o.name), h('span', { class: 'muted' }, short(o.building, 22))),
            h('div', null, o.completed ? h('span', { class: 'tag ok' }, '✅ réussi') : o.open ? h('span', { class: 'tag live' }, '● ouvert maintenant') : h('span', { class: 'tag' }, o.total || o.percent ? 'fermé' : 'pas encore ouvert')),
            h('div', { class: 'bar' }, h('i', { style: `width:${o.percent}%` })),
            h('div', { class: 'sup-obj-foot' }, h('b', null, `${o.percent} %`), h('span', { class: 'muted' }, `${o.total} dépôt(s) · ${o.count} joueur(s)`)),
            o.top?.length ? h('div', { class: 'sup-top muted' }, o.top.slice(0, 4).map((t) => `${t.name} ${t.qty}`).join(' · ')) : null,
          ),
        ),
      ),
    );
  };

  const playersBlock = () => {
    const players = data.players
      .filter((p) => p.name.toLowerCase().includes(filter.toLowerCase()))
      .sort((a, b) => {
        switch (sort) {
          case 'name':
            return a.name.localeCompare(b.name);
          case 'seen':
            return (b.lastSeen ?? 0) - (a.lastSeen ?? 0);
          case 'ecus':
            return (b.stats.ecus ?? 0) - (a.stats.ecus ?? 0);
          case 'quests':
            return b.questsDone.length - a.questsDone.length;
          case 'contrib':
            return totalContrib(b) - totalContrib(a);
          default:
            return (b.stats.xp ?? 0) - (a.stats.xp ?? 0);
        }
      });
    const th = (label: string, key?: SortKey, cls = '') =>
      h('th', { class: `${cls}${key ? ' sortable' : ''}${key === sort ? ' sorted' : ''}`, onclick: key ? () => ((sort = key), draw()) : null, title: key ? 'Trier' : null }, label, key === sort ? ' ▾' : '');
    const COLS = 9;
    return h(
      'section',
      { class: 'block' },
      h('div', { class: 'sup-bar' }, h('h2', null, 'Joueurs'), h('input', { class: 'search', type: 'search', placeholder: 'Filtrer…', value: filter, oninput: (e: Event) => ((filter = (e.target as HTMLInputElement).value), draw()) })),
      players.length
        ? h(
            'table',
            { class: 'grid sup-table' },
            h('thead', null, h('tr', null, th('Joueur', 'name'), th('Lieu', 'seen'), th('Métier'), th('Écus', 'ecus', 'r'), th('XP', 'xp', 'r'), th('Quête en cours'), th('Réussies', 'quests', 'r'), th('Dépôts', 'contrib', 'r'), h('th'))),
            h(
              'tbody',
              null,
              players.flatMap((p) => {
                const q = p.quest;
                const prog = q ? q.steps.reduce((a, x) => a + x.n, 0) / Math.max(1, q.steps.reduce((a, x) => a + x.target, 0)) : 0;
                const isOpen = open.has(p.id);
                const toggle = (e: Event) => {
                  e.stopPropagation();
                  if (isOpen) open.delete(p.id);
                  else open.add(p.id);
                  draw();
                };
                const row = h(
                  'tr',
                  { class: 'clickable', onclick: () => (location.hash = `#/joueur/${p.id}`), title: 'Ouvrir la fiche du joueur' },
                  h('td', { class: 'nowrap' }, h('span', { class: 'who-cell' }, p.avatarUrl ? h('img', { src: p.avatarUrl, alt: '', class: 'avatar' }) : h('span', { class: 'avatar' }, p.name[0]), p.name)),
                  h('td', { class: 'nowrap', title: `${p.building ?? ''} · vu ${ago(p.lastSeen)}` }, short(p.building), h('span', { class: 'muted small' }, ` · ${ago(p.lastSeen)}`)),
                  h('td', { class: 'nowrap' }, p.jobs.length ? p.jobs.map((j) => `${j.emoji} ${j.name} ${j.level}`).join(', ') : h('span', { class: 'muted' }, '—')),
                  h('td', { class: 'r' }, String(p.stats.ecus ?? 0)),
                  h('td', { class: 'r' }, h('b', null, String(p.stats.xp ?? 0))),
                  h(
                    'td',
                    { class: 'sup-quest', title: q ? q.steps.map((x) => `${x.n >= x.target ? '✅' : '▫️'} ${x.label} (${x.n}/${x.target})`).join('\n') : '' },
                    q
                      ? h(
                          'div',
                          { class: 'sup-q' },
                          h('span', { class: 'sup-q-name' }, q.name),
                          q.done
                            ? h('span', { class: 'tag warn' }, '🎁 à récupérer')
                            : [h('span', { class: 'bar' }, h('i', { style: `width:${Math.round(prog * 100)}%` })), h('span', { class: 'muted small' }, q.steps.map((x) => `${x.n}/${x.target}`).join(' · '))],
                        )
                      : h('span', { class: 'muted' }, '—'),
                  ),
                  h('td', { class: 'r' }, String(p.questsDone.length)),
                  h('td', { class: 'r' }, String(totalContrib(p))),
                  h('td', { class: 'r' }, h('button', { class: 'btn small', onclick: toggle, title: 'Détail : quêtes réussies et dépôts' }, isOpen ? '▴' : '▾')),
                );
                if (!isOpen) return [row];
                const contrib = Object.entries(p.contributions).sort((a, b) => b[1] - a[1]);
                return [
                  row,
                  h(
                    'tr',
                    { class: 'sup-detail' },
                    h(
                      'td',
                      { colspan: String(COLS) },
                      h(
                        'div',
                        { class: 'sup-detail-grid' },
                        h('div', null, h('b', null, 'Quêtes réussies'), p.questsDone.length ? h('div', null, p.questsDone.map((id) => h('span', { class: 'tag ok' }, `${stars(data.quests.find((x) => x.id === id)?.difficulty ?? 1)} ${questName(id)}`))) : h('p', { class: 'muted' }, 'Aucune pour l’instant.')),
                        h('div', null, h('b', null, 'Dépôts dans les objectifs'), contrib.length ? h('div', null, contrib.map(([k, n]) => h('span', { class: 'tag' }, `${objName(k)} : ${n}`))) : h('p', { class: 'muted' }, 'Aucun dépôt pour l’instant.')),
                      ),
                    ),
                  ),
                ];
              }),
            ),
          )
        : emptyState('Aucun joueur', 'Les joueurs apparaissent ici dès leur première entrée dans un lieu sur Discord.'),
    );
  };

  const questsBlock = () => {
    const rows = data.quests
      .map((q) => ({ q, by: data.players.filter((p) => p.questsDone.includes(q.id)), cur: data.players.filter((p) => p.quest?.id === q.id && !p.quest.done) }))
      .filter((x) => x.by.length || x.cur.length);
    if (!rows.length) return null;
    return h(
      'section',
      { class: 'block' },
      h('h2', null, 'Quêtes'),
      h('p', { class: 'muted' }, 'Qui a réussi quoi, et qui l’a en cours.'),
      h(
        'table',
        { class: 'grid compact' },
        h('thead', null, h('tr', null, h('th', null, 'Quête'), h('th', null, 'Réussie par'), h('th', null, 'En cours chez'))),
        h(
          'tbody',
          null,
          rows.map(({ q, by, cur }) =>
            h(
              'tr',
              null,
              h('td', { class: 'nowrap' }, `${stars(q.difficulty)} ${q.name}`),
              h('td', null, by.length ? by.map((p) => p.name).join(', ') : h('span', { class: 'muted' }, '—')),
              h('td', null, cur.length ? cur.map((p) => p.name).join(', ') : h('span', { class: 'muted' }, '—')),
            ),
          ),
        ),
      ),
    );
  };

  const draw = () => {
    const withQuest = data.players.filter((p) => p.quest && !p.quest.done).length;
    const toClaim = data.players.filter((p) => p.quest?.done).length;
    const doneTotal = data.players.reduce((a, p) => a + p.questsDone.length, 0);
    const openObjs = data.objectives.filter((o) => o.open && !o.completed).length;
    clear(
      page,
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Supervision'), h('p', { class: 'muted' }, 'Toute la partie d’un coup d’œil, mise à jour toutes les 10 secondes. Clique sur un joueur pour ouvrir sa fiche, sur ▾ pour son détail.'))),
      h(
        'div',
        { class: 'sup-kpis' },
        kpi(String(data.players.length), 'joueurs'),
        kpi(String(openObjs), 'objectifs ouverts', openObjs ? 'live' : ''),
        kpi(String(withQuest), 'quêtes en cours'),
        kpi(String(toClaim), 'récompenses à récupérer', toClaim ? 'warn' : ''),
        kpi(String(doneTotal), 'quêtes réussies'),
      ),
      playersBlock(),
      objectivesBlock(),
      questsBlock(),
    );
  };

  draw();
  const poll = setInterval(() => {
    if (document.activeElement instanceof HTMLInputElement && page.contains(document.activeElement) && document.activeElement.value) return;
    void get<Sup>(`/api/servers/${s.id}/supervision`)
      .then((d) => {
        data = d;
        draw();
      })
      .catch(() => {});
  }, 10_000);
  return () => clearInterval(poll);
}

function kpi(value: string, label: string, cls = '') {
  return h('div', { class: `sup-kpi ${cls}` }, h('b', null, value), h('span', null, label));
}
