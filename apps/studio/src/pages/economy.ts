/**
 * Économie : le Trésor de la Couronne, l'argent en circulation, la Monnaie (métal, presse) et le registre des jours.
 * Le Roi y frappe de la monnaie, verse aux habitants, ou casse la presse pour lancer un événement.
 */
import { h, clear, toast, confirmDialog, modal, selectField } from '../ui.ts';
import { get, post } from '../api.ts';
import { can, server } from '../store.ts';

interface Crown {
  published: boolean;
  king: { player: string; name: string; since: number } | null;
  rates: { key: string; label: string; unit: 'pct' | 'coins'; min: number; max: number; value: number; base: number; decreed: boolean }[];
  domains: { id: string; name: string; emoji: string; status: 'couronne' | 'tutelle' | 'proprietaire' | 'a-batir'; owner?: string; forSale?: boolean; since?: number; price: number | null; tax: number | null; earned: number | null; paid: number | null; missed: number | null }[];
  history: { at: number; key: string; value: number; text: string }[];
  people: { id: string; name: string }[];
  myDiscordId: string | null;
  myName: string;
}

interface Day {
  day: string;
  money?: number;
  treasury?: number;
  actives?: number;
  crownIn: Record<string, number>;
  crownOut: Record<string, number>;
}
interface Eco {
  enabled: boolean;
  published: boolean;
  unit?: string;
  currency?: string | null;
  treasury?: number;
  money?: number;
  players?: number;
  active?: number;
  days?: Day[];
  press?: { brokenAt: number; progress: Record<string, number> } | null;
  mintCapacity?: number | null;
  stallPrices?: { item: string; name: string; avg: number; offers: number }[];
  settings?: { mintPerActive?: number; crownPays?: boolean; wealthTax?: { above: number; percent: number }; mint?: { repair: Record<string, number> } } | null;
  players_?: never;
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const fmt = (n: number) => n.toLocaleString('fr-FR');
const dayLabel = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, dd!)).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};

export async function economyPage(main: HTMLElement) {
  const s = server()!;
  const page = h('div', { class: 'page' });
  clear(main, page);
  const draw = async () => {
    const [e, crown] = await Promise.all([get<Eco>(`/api/servers/${s.id}/economy`), get<Crown>(`/api/servers/${s.id}/crown`)]);
    const unit = e.unit ?? '';
    const c = (n: number) => `${fmt(n)} ${unit}`;
    if (!e.published) return void clear(page, h('h1', null, 'La Couronne'), h('p', { class: 'muted' }, 'Publie d’abord ton monde.'));
    const days = e.days ?? [];
    const last = days.at(-1);
    const people = (e as unknown as { people: { id: string; name: string }[] }).people ?? [];
    const manager = can('manager');
    const mint = async () => {
      const f = { amount: 1000 };
      modal(
        'Frapper de la monnaie',
        h(
          'div',
          { class: 'form' },
          h('p', { class: 'muted' }, e.mintCapacity === null || e.mintCapacity === undefined ? 'Les pièces frappées vont au Trésor de la Couronne.' : `La frappe prend le métal du coffre de la Monnaie : il permet aujourd’hui ${c(e.mintCapacity)}.`),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Combien ?'), h('input', { type: 'number', min: 1, value: '1000', oninput: (ev: Event) => (f.amount = Number((ev.target as HTMLInputElement).value)) })),
        ),
        [{ label: 'Frapper', onclick: async (close) => {
          close();
          try {
            toast((await post<{ summary: string }>(`/api/servers/${s.id}/economy/mint`, { amount: f.amount })).summary);
            await draw();
          } catch (err) {
            toast((err as Error).message, 'error');
          }
        } }],
      );
    };
    const give = () => {
      const f = { player: people[0]?.id ?? '', amount: 0, reason: '' };
      modal(
        'Verser depuis le Trésor',
        h(
          'div',
          { class: 'form' },
          h('p', { class: 'muted' }, `Le Trésor contient ${c(e.treasury ?? 0)}. L’habitant reçoit un message privé. Un montant négatif reprend de l’argent pour le Trésor.`),
          selectField('Habitant', f.player, people.map((p) => ({ value: p.id, label: p.name })), (v) => (f.player = v)),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Montant'), h('input', { type: 'number', oninput: (ev: Event) => (f.amount = Number((ev.target as HTMLInputElement).value)) })),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Pour… (facultatif)'), h('input', { maxlength: 200, oninput: (ev: Event) => (f.reason = (ev.target as HTMLInputElement).value) })),
        ),
        [{ label: 'Verser', onclick: async (close) => {
          close();
          try {
            toast((await post<{ summary: string }>(`/api/servers/${s.id}/treasury`, { player: f.player, stat: e.currency, amount: Math.trunc(f.amount), reason: f.reason })).summary);
            await draw();
          } catch (err) {
            toast((err as Error).message, 'error');
          }
        } }],
      );
    };
    const max = Math.max(1, ...days.map((d) => Math.max(sum(d.crownIn), sum(d.crownOut))));
    clear(
      page,
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, '👑 La Couronne'), h('p', { class: 'muted' }, 'Le Roi gouverne le Royaume : il fixe les impôts par décret, tient le Trésor (la banque du Royaume, qui frappe la monnaie avec le métal de la Monnaie) et garde les lieux qui n’ont pas de propriétaire.'))),
      kingSection(crown, manager, s.id, draw),
      !e.enabled ? h('p', { class: 'note' }, 'L’économie de la Couronne n’est pas activée dans ce monde : l’argent est créé librement. Active-la dans Objets & règles › Règles, puis publie.') : null,
      h(
        'div',
        { class: 'eco-cards' },
        h('div', { class: 'eco-card gold' }, h('span', null, '👑 Trésor de la Couronne'), h('b', null, c(e.treasury ?? 0)), manager ? h('div', { class: 'inline-form' }, e.enabled ? h('button', { class: 'btn small', onclick: () => void mint() }, '⚒️ Frapper') : null, h('button', { class: 'btn small ghost', onclick: () => give() }, 'Verser à un habitant')) : null),
        h('div', { class: 'eco-card' }, h('span', null, '💰 Dans les bourses'), h('b', null, c(e.money ?? 0)), h('small', { class: 'muted' }, `${e.players ?? 0} habitants · ${e.active ?? 0} actifs · ${c(Math.round((e.money ?? 0) / Math.max(1, e.players ?? 0)))} en moyenne`)),
        e.mintCapacity !== null && e.mintCapacity !== undefined
          ? h(
              'div',
              { class: `eco-card${e.press ? ' alert' : ''}` },
              h('span', null, '🏛️ Monnaie royale'),
              h('b', null, e.press ? '⚠️ Presse cassée' : '✅ La presse tourne'),
              h('small', { class: 'muted' }, `Métal du coffre : de quoi frapper ${c(e.mintCapacity)}${last?.crownIn.frappe ? ` · frappé aujourd’hui ${c(last.crownIn.frappe)}` : ''}`),
              manager && !e.press
                ? h('button', { class: 'btn small ghost', onclick: async () => {
                    if (!(await confirmDialog('Casser la presse ?', 'Plus aucune pièce ne sera frappée tant que les habitants ne l’auront pas réparée (annonce sur Discord).', 'Casser la presse'))) return;
                    try {
                      toast((await post<{ summary: string }>(`/api/servers/${s.id}/economy/break`, {})).summary);
                      await draw();
                    } catch (err) {
                      toast((err as Error).message, 'error');
                    }
                  } }, '🔨 Casser la presse (événement)')
                : null,
            )
          : null,
      ),
      decreesSection(crown, manager, s.id, draw, unit),
      domainsSection(crown, unit),
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Où va l’argent de la Couronne, jour après jour'),
        days.length
          ? h(
              'table',
              { class: 'grid eco-table' },
              h('thead', null, h('tr', null, h('th', null, 'Jour'), h('th', null, 'Entrées du Trésor'), h('th', null, 'Sorties du Trésor'), h('th', { class: 'r' }, 'Trésor'), h('th', { class: 'r' }, 'Bourses'), h('th', { class: 'r' }, 'Actifs'))),
              h(
                'tbody',
                null,
                [...days].reverse().map((d) =>
                  h(
                    'tr',
                    null,
                    h('td', null, dayLabel(d.day)),
                    h('td', null, h('div', { class: 'eco-bar in' }, h('i', { style: `width:${(sum(d.crownIn) / max) * 100}%` })), h('small', { class: 'muted' }, Object.entries(d.crownIn).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ') || '—')),
                    h('td', null, h('div', { class: 'eco-bar out' }, h('i', { style: `width:${(sum(d.crownOut) / max) * 100}%` })), h('small', { class: 'muted' }, Object.entries(d.crownOut).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ') || '—')),
                    h('td', { class: 'r' }, d.treasury !== undefined ? fmt(d.treasury) : '…'),
                    h('td', { class: 'r' }, d.money !== undefined ? fmt(d.money) : '…'),
                    h('td', { class: 'r' }, d.actives !== undefined ? String(d.actives) : '…'),
                  ),
                ),
              ),
            )
          : h('p', { class: 'muted' }, 'Le registre commence au premier passage de l’horloge du monde.'),
        h('p', { class: 'muted small' }, 'Trésor, bourses et actifs sont relevés à la fin de chaque journée (« … » : journée en cours). Si l’argent des bourses grimpe beaucoup plus vite que le nombre d’habitants, il y a trop de monnaie : frappez moins, ou montez l’impôt sur la fortune.'),
      ),
      e.stallPrices?.length
        ? h(
            'section',
            { class: 'block' },
            h('h2', null, 'Prix moyens dans les échoppes'),
            h('p', { class: 'muted small' }, 'Un repère des prix : s’ils montent sans cesse, la monnaie perd de sa valeur.'),
            h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Objet'), h('th', { class: 'r' }, 'Prix moyen'), h('th', { class: 'r' }, 'Offres'))), h('tbody', null, e.stallPrices.map((p) => h('tr', null, h('td', null, p.name), h('td', { class: 'r' }, c(p.avg)), h('td', { class: 'r' }, String(p.offers)))))),
          )
        : null,
    );
  };
  await draw();
}

const ago = (t: number) => {
  const d = Math.round((Date.now() - t) / 86_400_000);
  return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} jours`;
};

/** Le Roi : qui il est, et le désigner (un habitant, ou soi-même). */
function kingSection(c: Crown, manager: boolean, sid: string, redraw: () => Promise<void>): HTMLElement {
  const crown = async (player: string | null, name?: string) => {
    try {
      toast((await post<{ summary: string }>(`/api/servers/${sid}/crown/king`, { player, name })).summary);
      await redraw();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const choice = { player: c.king?.player ?? c.people[0]?.id ?? '' };
  return h(
    'section',
    { class: 'block king-block' },
    h('div', { class: 'king-crest' }, '👑'),
    h(
      'div',
      null,
      h('h2', null, c.king ? `Sa Majesté ${c.king.name}` : 'Le trône est vide'),
      h('p', { class: 'muted' }, c.king ? `Roi depuis ${ago(c.king.since)}. Sur Discord, il porte le rôle « 👑 Roi » (doré, affiché à part), son nom est sur la Place et signe la gazette et les décrets ; la salle du trône (sur la Place) n’est ouverte qu’à lui.` : 'Désigne le Roi : il reçoit le rôle « 👑 Roi » sur Discord, et lui seul entre dans la salle du trône.'),
      manager
        ? h(
            'div',
            { class: 'inline-form' },
            c.myDiscordId && c.king?.player !== c.myDiscordId ? h('button', { class: 'btn primary small', onclick: async () => {
              if (await confirmDialog('Vous couronner ?', `Vous devenez le Roi du Royaume (annonce sur Discord, rôle « 👑 Roi »).`, 'Me couronner')) await crown(c.myDiscordId, c.myName);
            } }, '👑 Me couronner') : null,
            c.people.length ? selectField(null, choice.player, c.people.map((p) => ({ value: p.id, label: p.name })), (v) => (choice.player = v)) : null,
            c.people.length ? h('button', { class: 'btn small', onclick: async () => {
              const p = c.people.find((x) => x.id === choice.player);
              if (p && (await confirmDialog(`Couronner ${p.name} ?`, 'Annonce sur Discord, rôle « 👑 Roi » donné (et retiré à l’ancien Roi).', 'Couronner'))) await crown(p.id, p.name);
            } }, 'Couronner cet habitant') : null,
            c.king ? h('button', { class: 'btn small ghost', onclick: async () => {
              if (await confirmDialog('Laisser le trône vide ?', 'Le rôle « 👑 Roi » est retiré.', 'Vider le trône')) await crown(null);
            } }, 'Vider le trône') : null,
          )
        : null,
      !c.myDiscordId && manager ? h('p', { class: 'muted small' }, 'Pour vous couronner vous-même, reliez votre compte Discord (Mon profil).') : null,
    ),
  );
}

/** Décrets : chaque taux en vigueur, modifiable ; le changement est annoncé à tous sur Discord. */
function decreesSection(c: Crown, manager: boolean, sid: string, redraw: () => Promise<void>, unit: string): HTMLElement {
  const fmt2 = (r: Crown['rates'][number], v: number) => (r.unit === 'pct' ? `${v} %` : `${v.toLocaleString('fr-FR')} ${unit}`);
  return h(
    'section',
    { class: 'block' },
    h('h2', null, '📜 Décrets : les taux du Royaume'),
    h('p', { class: 'muted small' }, 'Un décret change un taux tout de suite, sans republier, et il est annoncé sur Discord au nom du Roi. « Barème » : la valeur prévue dans le monde.'),
    h(
      'table',
      { class: 'grid' },
      h('thead', null, h('tr', null, h('th', null, 'Taux'), h('th', { class: 'r' }, 'En vigueur'), h('th', { class: 'r' }, 'Barème'), manager ? h('th', null, 'Nouveau taux') : null)),
      h(
        'tbody',
        null,
        c.rates.map((r) => {
          const input = h('input', { type: 'number', min: r.min, max: r.max, step: r.unit === 'pct' ? 0.5 : 1, value: String(r.value), class: 'input small-input' }) as HTMLInputElement;
          return h(
            'tr',
            null,
            h('td', null, r.label),
            h('td', { class: 'r' }, h('b', { class: r.decreed ? 'gold' : '' }, fmt2(r, r.value))),
            h('td', { class: 'r muted' }, fmt2(r, r.base)),
            manager
              ? h('td', null, h('div', { class: 'inline-form' }, input, h('button', { class: 'btn small', onclick: async () => {
                  const v = Number(input.value);
                  if (v === r.value) return toast('C’est déjà le taux en vigueur.');
                  if (!(await confirmDialog('Promulguer ce décret ?', `${r.label} : ${fmt2(r, r.value)} → ${fmt2(r, v)}. Annoncé à tous sur Discord.`, 'Promulguer'))) return;
                  try {
                    toast((await post<{ summary: string }>(`/api/servers/${sid}/crown/decree`, { key: r.key, value: v })).summary);
                    await redraw();
                  } catch (err) {
                    toast((err as Error).message, 'error');
                  }
                } }, '📜 Promulguer')))
              : null,
          );
        }),
      ),
    ),
    c.history.length ? h('details', null, h('summary', null, `Décrets passés (${c.history.length})`), h('ul', { class: 'plain' }, c.history.map((d) => h('li', null, h('span', { class: 'muted small' }, `${new Date(d.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · `), d.text.replace(/\*\*/g, ''))))) : null,
  );
}

/** Domaines : à qui est chaque bâtiment. */
function domainsSection(c: Crown, unit: string): HTMLElement {
  const label = { couronne: '🏛️ À la Couronne', tutelle: '⚖️ Sous tutelle, à vendre', proprietaire: '🏠 Propriétaire', 'a-batir': '🏗️ À bâtir' } as const;
  const order = { proprietaire: 0, tutelle: 1, couronne: 2, 'a-batir': 3 } as const;
  const list = [...c.domains].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
  return h(
    'section',
    { class: 'block' },
    h('h2', null, '🏰 Les domaines'),
    h('p', { class: 'muted small' }, `${c.domains.filter((d) => d.status === 'couronne' || d.status === 'tutelle').length} lieux à la Couronne (leurs ventes vont au Trésor, qui paie leurs dépenses) · ${c.domains.filter((d) => d.status === 'proprietaire').length} à des propriétaires.`),
    h(
      'table',
      { class: 'grid' },
      h('thead', null, h('tr', null, h('th', null, 'Lieu'), h('th', null, 'À qui'), h('th', { class: 'r' }, 'Prix du titre'), h('th', { class: 'r' }, 'Impôt par jour'), h('th', { class: 'r' }, 'Ventes · impôts payés'))),
      h(
        'tbody',
        null,
        list.map((d) =>
          h(
            'tr',
            null,
            h('td', null, `${d.emoji} ${d.name}`),
            h('td', null, d.status === 'proprietaire' ? `🏠 ${d.owner}${d.forSale ? ' · 🏷️ à vendre' : ''}${d.missed ? ` · ⚠️ ${d.missed} impayé(s)` : ''}` : d.status === 'tutelle' ? `${label.tutelle} (ancien : ${d.owner})` : label[d.status]),
            h('td', { class: 'r' }, d.price !== null ? `${d.price.toLocaleString('fr-FR')} ${unit}` : '—'),
            h('td', { class: 'r' }, d.tax !== null ? `${d.tax.toLocaleString('fr-FR')}` : '—'),
            h('td', { class: 'r muted' }, d.status === 'proprietaire' ? `${(d.earned ?? 0).toLocaleString('fr-FR')} · ${(d.paid ?? 0).toLocaleString('fr-FR')}` : '—'),
          ),
        ),
      ),
    ),
  );
}
