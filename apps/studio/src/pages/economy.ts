/**
 * Économie : le Trésor de la Couronne, l'argent en circulation, la Monnaie (métal, presse) et le registre des jours.
 * Le Roi y frappe de la monnaie, verse aux habitants, ou casse la presse pour lancer un événement.
 */
import { h, clear, toast, confirmDialog, modal, selectField } from '../ui.ts';
import { get, post } from '../api.ts';
import { can, server } from '../store.ts';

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
    const e = await get<Eco>(`/api/servers/${s.id}/economy`);
    const unit = e.unit ?? '';
    const c = (n: number) => `${fmt(n)} ${unit}`;
    if (!e.published) return void clear(page, h('h1', null, 'Économie'), h('p', { class: 'muted' }, 'Publie d’abord ton monde.'));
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
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Économie'), h('p', { class: 'muted' }, 'La Couronne est la banque du Royaume : elle frappe la monnaie avec le métal de la Monnaie, paie les dépenses des lieux publics et encaisse leurs ventes et les impôts.'))),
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
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Jour après jour'),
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
