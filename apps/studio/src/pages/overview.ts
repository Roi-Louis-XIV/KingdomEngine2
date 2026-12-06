import { h, clear, ago, toast, emptyState, modal, selectField, confirmDialog } from '../ui.ts';
import { del, get, post } from '../api.ts';
import { can, server } from '../store.ts';
import { go } from '../main.ts';

/** Vue d'ensemble : santé du monde, alertes, scénario, réserves, postes et activité en direct. */
export async function overviewPage(main: HTMLElement) {
  const s = server()!;
  const page = h('div', { class: 'page' });
  main.append(page);
  let alive = true;

  /** Remettre du stock (ou en retirer) dans une réserve de bâtiment. */
  /** Verser de l'argent du Trésor de la Couronne à un habitant. */
  const treasuryGive = (t: { amount: number; currency: string; unit?: string; players: { id: string; name: string }[] }) => {
    const f = { player: t.players[0]?.id ?? '', amount: 0, reason: '' };
    modal(
      'Verser depuis le Trésor de la Couronne',
      h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, `Le Trésor contient ${t.amount} ${t.unit ?? ''}. L’habitant reçoit un message privé. Un montant négatif reprend de l’argent pour le Trésor.`),
        selectField('Habitant', f.player, t.players.map((p) => ({ value: p.id, label: p.name })), (v) => (f.player = v)),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Montant'), h('input', { type: 'number', oninput: (e: Event) => (f.amount = Number((e.target as HTMLInputElement).value)) })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Pour… (facultatif, dit à l’habitant)'), h('input', { maxlength: 200, placeholder: 'Ex. récompense pour le pont', oninput: (e: Event) => (f.reason = (e.target as HTMLInputElement).value) })),
      ),
      [
        {
          label: 'Verser',
          onclick: async (close) => {
            close();
            try {
              toast((await post(`/api/servers/${s.id}/treasury`, { player: f.player, stat: t.currency, amount: Math.trunc(f.amount), reason: f.reason })).summary);
              await draw();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          },
        },
      ],
    );
  };
  /** Poster une commande à la main (tableau des commandes du bâtiment). */
  const postContract = async (b: any, module: string) => {
    const w = (await get(`/api/servers/${s.id}/world`)).world;
    const items = (w?.items ?? []).map((i: any) => ({ value: i.id, label: `${i.emoji ?? ''} ${i.name}`.trim() }));
    const f = { item: items[0]?.value ?? '', qty: 10, price: '', note: '' };
    modal(
      `Nouvelle commande · ${b.name}`,
      h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Elle s’affiche au tableau des commandes du bâtiment et est annoncée. Le joueur qui la remplit est payé à chaque livraison, plus la prime.'),
        selectField('Objet', f.item, items, (v) => (f.item = v)),
        h(
          'div',
          { class: 'row-fields' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Quantité'), h('input', { type: 'number', min: 1, value: '10', oninput: (e: Event) => (f.qty = Number((e.target as HTMLInputElement).value)) })),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Prix par objet (vide = automatique)'), h('input', { type: 'number', min: 0, oninput: (e: Event) => (f.price = (e.target as HTMLInputElement).value) })),
        ),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Un mot (facultatif)'), h('input', { maxlength: 200, placeholder: 'Ex. pour la fête de la moisson', oninput: (e: Event) => (f.note = (e.target as HTMLInputElement).value) })),
      ),
      [
        {
          label: 'Poster la commande',
          onclick: async (close) => {
            close();
            try {
              toast((await post(`/api/servers/${s.id}/buildings/${b.id}/contracts`, { module, item: f.item, qty: Math.trunc(f.qty), unitPrice: f.price, note: f.note })).summary);
              await draw();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          },
        },
      ],
    );
  };
  const restock = async (b: any, inv: any, item?: { item: string; name: string; qty: number }) => {
    let items: { value: string; label: string }[] = [];
    if (!item) {
      const w = (await get(`/api/servers/${s.id}/world`)).world;
      items = (w?.items ?? []).map((i: any) => ({ value: i.id, label: `${i.emoji ?? ''} ${i.name}`.trim() }));
    }
    const f = { item: item?.item ?? items[0]?.value ?? '', qty: 10 };
    modal(
      item ? `${item.name} · ${b.name}` : `Ajouter un objet · ${inv.name}`,
      h(
        'div',
        { class: 'form' },
        item ? h('p', { class: 'muted' }, `En réserve : ${item.qty}. Une quantité négative en retire.`) : selectField('Objet', f.item, items, (v) => (f.item = v)),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Quantité à ajouter (négatif pour retirer)'), h('input', { type: 'number', value: '10', oninput: (e: Event) => (f.qty = Number((e.target as HTMLInputElement).value)) })),
      ),
      [
        {
          label: 'Appliquer',
          onclick: async (close) => {
            close();
            try {
              const r = await post(`/api/servers/${s.id}/buildings/${b.id}/stock`, { inventory: inv.id, item: f.item, qty: Math.trunc(f.qty) });
              toast(r.summary);
              await draw();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          },
        },
      ],
    );
  };

  const draw = async () => {
    let o: any;
    try {
      o = await get(`/api/servers/${s.id}/overview`);
    } catch (e) {
      clear(page, h('p', { class: 'bad' }, (e as Error).message));
      return;
    }
    if (!alive) return;
    const scroll = main.scrollTop;
    clear(
      page,
      h(
        'header',
        { class: 'page-head' },
        h('div', null, h('h1', null, s.name), h('p', { class: 'muted' }, o.published ? `Version ${o.content.published?.version} en ligne` : 'Aucune version publiée', o.discord.guildId ? '' : ' — pas encore relié à Discord')),
        h(
          'dl',
          { class: 'ledger' },
          h('div', null, h('dt', null, 'Joueurs'), h('dd', null, String(o.counts.players))),
          h('div', null, h('dt', null, 'Actifs aujourd’hui'), h('dd', null, String(o.counts.activeToday))),
          h('div', null, h('dt', null, 'Bâtiments'), h('dd', null, String(o.counts.buildings))),
          h('div', null, h('dt', null, 'Objets'), h('dd', null, String(o.counts.items))),
        ),
      ),
      o.live && (o.live.weather || o.live.running.length)
        ? h(
            'button',
            { class: 'live-strip', onclick: () => go('direct') },
            o.live.weather ? h('span', { class: 'live-weather' }, o.live.weather.label) : null,
            o.live.running.length
              ? o.live.running.map((e: any) => h('span', { class: `pill ${e.status === 'running' ? 'live' : 'warn'}` }, `${e.emoji} ${e.name}${e.status === 'paused' ? ' (en pause)' : ''}`))
              : h('span', { class: 'muted' }, 'Aucun événement en cours'),
            h('span', { class: 'live-link' }, 'Piloter'),
          )
        : null,
      o.alerts.length
        ? h(
            'section',
            { class: 'alerts', 'aria-label': 'Points d’attention' },
            o.alerts.map((a: any) =>
              h(
                'button',
                {
                  class: `alert ${a.level}`,
                  onclick: () => {
                    if (!a.link) return;
                    if (a.link.startsWith('building:')) go(`batiment/${a.link.slice(9)}`);
                    else go(a.link === 'publish' ? 'publier' : a.link);
                  },
                },
                a.text,
              ),
            ),
          )
        : null,
      o.variables.length
        ? h(
            'section',
            { class: 'block' },
            h('h2', null, 'Scénario en cours'),
            o.variables.map((v: any) =>
              h(
                'div',
                { class: 'variable' },
                h('span', { class: 'variable-name' }, v.name),
                v.options
                  ? h(
                      'div',
                      { class: 'segmented', role: 'radiogroup', 'aria-label': v.name },
                      v.options.map((opt: any) =>
                        h(
                          'button',
                          {
                            class: opt.value === v.value ? 'on' : '',
                            role: 'radio',
                            'aria-checked': String(opt.value === v.value),
                            disabled: !can('manager'),
                            title: can('manager') ? 'Change immédiatement le monde pour tous les joueurs' : 'Droit gestionnaire requis',
                            onclick: async () => {
                              if (opt.value === v.value) return;
                              try {
                                await post(`/api/servers/${s.id}/variables`, { variable: v.id, value: opt.value });
                                toast(`${v.name} : ${opt.label}`);
                                void draw();
                              } catch (e) {
                                toast((e as Error).message, 'error');
                              }
                            },
                          },
                          opt.label,
                        ),
                      ),
                    )
                  : h('b', null, String(v.value)),
              ),
            ),
          )
        : null,
      h(
        'div',
        { class: 'columns' },
        h(
          'section',
          { class: 'block' },
          o.treasury
            ? h(
                'div',
                { class: 'treasury' },
                h('div', null, h('span', { class: 'muted small' }, '👑 Trésor de la Couronne'), h('b', null, `${o.treasury.amount} ${o.treasury.unit ?? ''}`), h('small', { class: 'muted' }, 'Prix des titres de propriété et impôts. Distinct de ta bourse de joueur.')),
                h('div', { class: 'inline-form' }, can('manager') && o.treasury.currency ? h('button', { class: 'btn small', onclick: () => void treasuryGive(o.treasury) }, '👑 Verser à un habitant') : null, h('a', { class: 'btn small ghost', href: '#/couronne' }, '♛ La Couronne')),
              )
            : null,
          h('h2', null, 'Bâtiments en direct'),
          o.buildings.length
            ? o.buildings.map((b: any) =>
                h(
                  'article',
                  { class: 'live-building' },
                  h(
                    'h3',
                    null,
                    h('a', { href: `#/batiment/${b.id}` }, `${b.emoji} ${b.name}`),
                    b.channels.voice ? h('span', { class: 'tag ok' }, 'Discord') : h('span', { class: 'tag' }, 'Sans salon'),
                    b.levels > 1 ? h('span', { class: 'tag' }, `🔨 niveau ${b.level}/${b.levels}${b.upgrade !== null ? ` · amélioration ${b.upgrade} %` : ''}`) : null,
                    b.levels > 1 && can('manager')
                      ? h(
                          'select',
                          {
                            class: 'small',
                            title: 'Fixer le niveau du bâtiment',
                            onchange: async (e: Event) => {
                              try {
                                toast((await post(`/api/servers/${s.id}/buildings/${b.id}/level`, { level: Number((e.target as HTMLSelectElement).value) })).summary);
                                await draw();
                              } catch (err) {
                                toast((err as Error).message, 'error');
                              }
                            },
                          },
                          Array.from({ length: b.levels }, (_, i) => h('option', { value: String(i + 1), selected: i + 1 === b.level }, `Niveau ${i + 1}`)),
                        )
                      : null,
                  ),
                  b.stations.map((m: any) =>
                    h(
                      'div',
                      { class: 'stations' },
                      m.stations.map((st: any, i: number) =>
                        h(
                          'div',
                          { class: `station ${!st ? 'free' : st.ready ? 'ready' : 'busy'}` },
                          h('span', null, `${m.stationName} ${i + 1}`),
                          h('b', null, !st ? 'Libre' : st.ready ? `${st.recipe} prêt` : `${st.recipe} · ${countdown(st.endsAt)}`),
                          st ? h('small', null, `par ${st.by}`) : null,
                        ),
                      ),
                    ),
                  ),
                  b.objectives.map((ob: any) =>
                    h(
                      'div',
                      { class: 'objective-line' },
                      h('span', null, ob.name),
                      h('span', { class: 'bar', role: 'meter', 'aria-valuenow': ob.percent, 'aria-valuemax': 100, 'aria-label': ob.name }, h('i', { style: `width:${ob.percent}%` })),
                      h('b', null, ob.completed ? 'Atteint' : `${ob.percent} %`),
                      h('small', { class: 'muted' }, `${ob.contributors} contributeur(s)`),
                    ),
                  ),
                  b.stalls?.length
                    ? h(
                        'details',
                        { class: 'stock' },
                        h('summary', null, `🏪 ${b.stalls.length} échoppe(s) de joueurs`),
                        h(
                          'ul',
                          { class: 'plain' },
                          b.stalls.map((st: any) => h('li', null, h('b', null, st.name), h('span', { class: 'muted small' }, ` · ${st.owner} · ${st.stored} objet(s) rangé(s) · gagné ${st.earned}`), st.forSale.length ? h('div', { class: 'small' }, `En vente : ${st.forSale.join(', ')}`) : null)),
                        ),
                      )
                    : null,
                  b.lord?.crown
                    ? h('div', { class: 'objective-line' }, h('span', null, '👑 Sous la tutelle du Roi'), h('small', { class: 'muted' }, `depuis ${ago(b.lord.since)} · ancien propriétaire : ${b.lord.from} · à vendre`))
                    : b.lord
                    ? h(
                        'div',
                        { class: 'objective-line' },
                        h('span', null, `🏠 Propriétaire : ${b.lord.name}`),
                        h('small', { class: 'muted' }, `depuis ${ago(b.lord.since)} · ventes ${b.lord.earned} · dépenses ${b.lord.spent} · impôts payés ${b.lord.paid}${b.lord.missed ? ` · ⚠️ ${b.lord.missed} impayé(s)` : ''}${b.lord.forSale ? ' · 🏷️ à vendre' : ''}`),
                        can('manager')
                          ? h('button', { class: 'btn small ghost', onclick: async () => {
                              if (!(await confirmDialog('Retirer le titre ?', `${b.lord.name} ne sera plus propriétaire de ${b.name}. Le prix du titre n’est pas rendu.`, 'Retirer le titre'))) return;
                              try {
                                toast((await del(`/api/servers/${s.id}/buildings/${b.id}/lord`)).summary);
                                await draw();
                              } catch (e) {
                                toast((e as Error).message, 'error');
                              }
                            } }, 'Retirer le titre')
                          : null,
                      )
                    : null,
                  (b.contracts ?? []).map((c: any) =>
                    h(
                      'details',
                      { class: 'stock', open: c.list.length > 0 },
                      h('summary', null, `📜 Commandes `, h('span', { class: 'muted' }, `${c.list.length} en cours`)),
                      h(
                        'ul',
                        { class: 'plain' },
                        c.list.map((x: any) =>
                          h(
                            'li',
                            null,
                            h('b', null, `${x.qty - x.delivered} ${x.itemName ?? x.item}`),
                            h('span', { class: 'muted small' }, ` · ${x.delivered}/${x.qty} livrés · ${x.unitPrice} pièce${x.bonus ? ` + prime ${x.bonus}` : ''}${x.holderName ? ` · prise par ${x.holderName}` : ''}${x.origin === 'studio' ? ' · postée à la main' : ''}`),
                            can('manager')
                              ? h('button', { class: 'btn small ghost', onclick: async () => {
                                  try {
                                    toast((await del(`/api/servers/${s.id}/buildings/${b.id}/contracts/${c.module}/${x.id}`)).summary);
                                    await draw();
                                  } catch (e) {
                                    toast((e as Error).message, 'error');
                                  }
                                } }, 'Retirer')
                              : null,
                          ),
                        ),
                      ),
                      can('manager') ? h('button', { class: 'btn small', onclick: () => void postContract(b, c.module) }, '＋ Poster une commande') : null,
                    ),
                  ),
                  b.stocks.map((inv: any) =>
                    h(
                      'details',
                      { class: 'stock', open: inv.items.some((x: any) => x.urgency === 0) },
                      h('summary', null, inv.name, ' ', h('span', { class: 'muted' }, `${inv.items.filter((x: any) => x.urgency === 0).length} en alerte${inv.max ? ` · ${inv.max} max par objet` : ''}`)),
                      h(
                        'ul',
                        { class: can('manager') ? 'bars edit' : 'bars' },
                        inv.items.map((it: any) =>
                          h(
                            'li',
                            { class: `u${it.urgency}` },
                            h('span', null, it.name),
                            h('span', { class: 'bar', role: 'meter', 'aria-valuenow': it.qty, 'aria-valuemax': it.target || it.qty, 'aria-label': it.name }, h('i', { style: `width:${Math.min(100, it.target ? (it.qty / it.target) * 100 : 100)}%` })),
                            h('b', null, it.target ? `${it.qty}/${it.target}` : String(it.qty)),
                            can('manager') ? h('button', { class: 'btn small', title: 'Remettre du stock', onclick: () => void restock(b, inv, it) }, '±') : null,
                          ),
                        ),
                      ),
                      can('manager') ? h('button', { class: 'btn small', onclick: () => void restock(b, inv) }, '＋ Ajouter un objet') : null,
                      can('manager') && inv.missing?.length
                        ? h(
                            'button',
                            {
                              class: 'btn small',
                              title: inv.missing.map((x: any) => `${x.item} +${x.qty}`).join(', '),
                              onclick: async () => {
                                try {
                                  for (const x of inv.missing) await post(`/api/servers/${s.id}/buildings/${b.id}/stock`, { inventory: inv.id, item: x.item, qty: x.qty });
                                  toast(`${inv.name} : ${inv.missing.length} objet(s) complété(s) jusqu’au stock de départ.`);
                                  await draw();
                                } catch (e) {
                                  toast((e as Error).message, 'error');
                                }
                              },
                            },
                            `↺ Compléter jusqu’au stock de départ (${inv.missing.length})`,
                          )
                        : null,
                    ),
                  ),
                ),
              )
            : emptyState('Aucun bâtiment', 'Ce monde est vide pour l’instant.', { label: 'Créer un bâtiment', onclick: () => go('batiments') }),
        ),
        h(
          'section',
          { class: 'block' },
          h('h2', null, 'Activité récente'),
          o.activity.length
            ? h(
                'ol',
                { class: 'feed' },
                o.activity.map((a: any) =>
                  h(
                    'li',
                    null,
                    h('time', { title: new Date(a.at).toLocaleString('fr-FR') }, ago(a.at)),
                    a.playerName ? h('a', { href: `#/joueur/${a.playerId}`, class: 'who' }, a.playerName) : h('span', { class: 'who' }, 'Monde'),
                    h('span', null, stripMd(a.text)),
                  ),
                ),
              )
            : h('p', { class: 'muted' }, 'Rien pour l’instant. Les actions des joueurs apparaîtront ici en direct.'),
        ),
      ),
    );
    main.scrollTop = scroll;
  };
  await draw();
  const timer = setInterval(() => void draw(), 5000);
  return () => {
    alive = false;
    clearInterval(timer);
  };
}

export const stripMd = (s: string) => s.replace(/^📣 /, '').replace(/\*\*|__|`/g, '').replace(/<@(\d+)>/g, '@$1');
const countdown = (t: number) => {
  const s = Math.max(0, Math.round((t - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
