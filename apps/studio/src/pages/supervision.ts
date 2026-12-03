/**
 * Supervision : un seul tableau pour suivre la partie en direct.
 * Une ligne par joueur : lieu, métier, bourse, XP, quête en cours et son avancement, quêtes réussies,
 * participation à chaque objectif collectif. Données rafraîchies toutes les 10 s.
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
  objectives: { key: string; building: string; name: string; emoji: string; open: boolean; percent: number; completed: boolean; total: number; count: number }[];
  quests: { id: string; name: string; difficulty: number }[];
};

type SortKey = 'name' | 'seen' | 'ecus' | 'xp' | 'quests' | 'contrib';

export async function supervisionPage(main: HTMLElement) {
  const s = server()!;
  let data: Sup = await get(`/api/servers/${s.id}/supervision`);
  let sort: SortKey = 'xp';
  let filter = '';
  let open: string | null = null; // joueur dont on déplie le détail des quêtes
  const page = h('div', { class: 'page sup' });
  clear(main, page);

  const stars = (n: number) => '⭐'.repeat(Math.max(1, Math.min(3, n)));
  const questName = (id: string) => data.quests.find((q) => q.id === id)?.name ?? id;
  const totalContrib = (p: Sup['players'][number]) => Object.values(p.contributions).reduce((a, b) => a + b, 0);

  const draw = () => {
    const objs = data.objectives.filter((o) => o.open || o.total > 0 || o.percent > 0);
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
    const withQuest = data.players.filter((p) => p.quest && !p.quest.done).length;
    const toClaim = data.players.filter((p) => p.quest?.done).length;
    const doneTotal = data.players.reduce((a, p) => a + p.questsDone.length, 0);

    clear(
      page,
      h(
        'header',
        { class: 'page-head' },
        h('div', null, h('h1', null, 'Supervision'), h('p', { class: 'muted' }, 'Toute la partie d’un coup d’œil. Mise à jour toutes les 10 secondes. Clique sur un joueur pour ouvrir sa fiche.')),
      ),
      h(
        'div',
        { class: 'sup-kpis' },
        kpi(String(data.players.length), 'joueurs'),
        kpi(String(withQuest), 'quêtes en cours'),
        kpi(String(toClaim), 'récompenses à récupérer', toClaim ? 'warn' : ''),
        kpi(String(doneTotal), 'quêtes réussies'),
      ),
      data.objectives.length
        ? h(
            'section',
            { class: 'block' },
            h('h2', null, 'Objectifs collectifs'),
            h('p', { class: 'muted' }, 'Les tâches communes du village (fête, récolte, urgences, chantier). Ce ne sont pas des quêtes : tout le monde y dépose.'),
            h(
              'div',
              { class: 'sup-objs' },
              [...data.objectives]
                .sort((a, b) => Number(b.open && !b.completed) - Number(a.open && !a.completed))
                .map((o) =>
                h(
                  'div',
                  { class: `sup-obj${o.completed ? ' ok' : ''}${o.open && !o.completed ? ' live' : ''}${!o.open && !o.total && !o.percent ? ' idle' : ''}` },
                  h('div', { class: 'sup-obj-head' }, h('b', null, `${o.emoji} ${o.name}`), h('span', { class: 'muted' }, o.building)),
                  h('div', null, o.completed ? h('span', { class: 'tag ok' }, 'réussi') : o.open ? h('span', { class: 'tag live' }, '● ouvert maintenant') : h('span', { class: 'tag' }, o.total || o.percent ? 'fermé' : 'pas encore ouvert')),
                  h('div', { class: 'bar' }, h('i', { style: `width:${o.percent}%` })),
                  h('div', { class: 'sup-obj-foot' }, h('b', null, o.completed ? '✅ Réussi' : `${o.percent} %`), h('span', { class: 'muted' }, `${o.total} dépôt(s) · ${o.count} joueur(s)`)),
                ),
              ),
            ),
          )
        : null,
      h(
        'section',
        { class: 'block' },
        h('div', { class: 'sup-bar' }, h('h2', null, 'Joueurs'), h('input', { class: 'search', type: 'search', placeholder: 'Filtrer…', value: filter, oninput: (e: Event) => ((filter = (e.target as HTMLInputElement).value), draw()) })),
        players.length
          ? h(
              'div',
              { class: 'sup-scroll' },
              h(
                'table',
                { class: 'grid sup-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    th('Joueur', 'name'),
                    th('Dernier lieu · vu', 'seen'),
                    th('Métier'),
                    th('Écus', 'ecus', 'r'),
                    th('XP', 'xp', 'r'),
                    th('Quête en cours'),
                    th('Réussies', 'quests', 'r'),
                    objs.map((o) => h('th', { class: 'r obj', title: `${o.name} (${o.building})` }, o.emoji || '🎯', h('small', null, o.name))),
                    objs.length ? th('Total dépôts', 'contrib', 'r') : null,
                  ),
                ),
                h(
                  'tbody',
                  null,
                  players.flatMap((p) => {
                    const q = p.quest;
                    const prog = q ? q.steps.reduce((a, x) => a + x.n, 0) / Math.max(1, q.steps.reduce((a, x) => a + x.target, 0)) : 0;
                    const row = h(
                      'tr',
                      { class: 'clickable', onclick: () => (location.hash = `#/joueur/${p.id}`) },
                      h('td', null, h('span', { class: 'who-cell' }, p.avatarUrl ? h('img', { src: p.avatarUrl, alt: '', class: 'avatar' }) : h('span', { class: 'avatar' }, p.name[0]), p.name)),
                      h('td', null, p.building ?? h('span', { class: 'muted' }, '—'), h('div', { class: 'muted small' }, ago(p.lastSeen))),
                      h('td', null, p.jobs.length ? p.jobs.map((j) => `${j.emoji} ${j.name} ${j.level}`).join(', ') : h('span', { class: 'muted' }, 'Aucun')),
                      h('td', { class: 'r' }, String(p.stats.ecus ?? 0)),
                      h('td', { class: 'r' }, String(p.stats.xp ?? 0)),
                      h(
                        'td',
                        { class: 'sup-quest', title: q ? q.steps.map((x) => `${x.n >= x.target ? '✅' : '▫️'} ${x.label} (${x.n}/${x.target})`).join('\n') : '' },
                        q
                          ? [
                              h('div', null, q.name, q.done ? h('span', { class: 'tag warn' }, '🎁 à récupérer') : null),
                              q.done ? null : h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(prog * 100)}%` })),
                              q.done ? null : h('div', { class: 'muted small' }, q.steps.map((x) => `${x.n}/${x.target}`).join(' · '), ` · depuis ${ago(q.since)}`),
                            ]
                          : h('span', { class: 'muted' }, 'Aucune'),
                      ),
                      h(
                        'td',
                        { class: 'r' },
                        h(
                          'button',
                          {
                            class: 'btn small',
                            disabled: !p.questsDone.length,
                            onclick: (e: Event) => {
                              e.stopPropagation();
                              open = open === p.id ? null : p.id;
                              draw();
                            },
                          },
                          `${p.questsDone.length} ${open === p.id ? '▴' : '▾'}`,
                        ),
                      ),
                      objs.map((o) => h('td', { class: `r obj${p.contributions[o.key] ? '' : ' muted'}` }, p.contributions[o.key] ? String(p.contributions[o.key]) : '·')),
                      objs.length ? h('td', { class: 'r' }, h('b', null, String(totalContrib(p)))) : null,
                    );
                    if (open !== p.id) return [row];
                    const detail = h(
                      'tr',
                      { class: 'sup-detail' },
                      h(
                        'td',
                        { colspan: String(8 + objs.length) },
                        h('b', null, `Quêtes réussies par ${p.name} : `),
                        p.questsDone.map((id) => h('span', { class: 'tag ok' }, `${stars(data.quests.find((q) => q.id === id)?.difficulty ?? 1)} ${questName(id)}`)),
                      ),
                    );
                    return [row, detail];
                  }),
                ),
              ),
            )
          : emptyState('Aucun joueur', 'Les joueurs apparaissent ici dès leur première entrée dans un lieu sur Discord.'),
      ),
      data.quests.length
        ? h(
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
                data.quests
                  .map((q) => ({ q, by: data.players.filter((p) => p.questsDone.includes(q.id)), cur: data.players.filter((p) => p.quest?.id === q.id && !p.quest.done) }))
                  .filter((x) => x.by.length || x.cur.length)
                  .map(({ q, by, cur }) =>
                    h(
                      'tr',
                      null,
                      h('td', null, `${stars(q.difficulty)} ${q.name}`),
                      h('td', null, by.length ? by.map((p) => p.name).join(', ') : h('span', { class: 'muted' }, '—')),
                      h('td', null, cur.length ? cur.map((p) => p.name).join(', ') : h('span', { class: 'muted' }, '—')),
                    ),
                  ),
              ),
            ),
          )
        : null,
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
