/**
 * Studio — expéditions (map.expeditions) : où elles partent, les conditions de départ, le but à atteindre et sa
 * réserve, les rencontres en chemin. Utilisé par la page « Carte ». Rien n'est propre au Royaume.
 */
import type { ExpeditionEncounterDef, ExplorationDef, MapDef, WorldDef } from '../../../../packages/engine/src/index.ts';
import { h, clear, field, selectField, uniqueId } from '../ui.ts';
import { conditionEditor, effectsEditor, opts, qtyMapEditor, textEditor } from '../editors.ts';
import { lootTable } from './monde.ts';

type Changed = () => void;

/** Deux nombres (x, y) : les terres sauvages vont au-delà du bord, donc aussi en négatif. */
function xyInput(label: string, t: { x: number; y: number }, changed: Changed): HTMLElement {
  const num = (k: 'x' | 'y') =>
    h('input', {
      type: 'number',
      step: 1,
      value: String(t[k]),
      style: 'width:5.5em',
      onchange: (e: Event) => {
        t[k] = Math.round(Number((e.target as HTMLInputElement).value) || 0);
        changed();
      },
    });
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('span', { class: 'row-fields' }, 'colonne ', num('x'), ' ligne ', num('y')));
}

/** « 12 pas au nord-est » (à vol d'oiseau, pour se repérer). */
function distance(x: ExplorationDef): string {
  const d = x.destination;
  if (!d) return '';
  const dx = d.x - x.start.x;
  const dy = d.y - x.start.y;
  const ns = dy < 0 ? 'nord' : dy > 0 ? 'sud' : '';
  const ew = dx > 0 ? 'est' : dx < 0 ? 'ouest' : '';
  const dir = ns && ew && Math.min(Math.abs(dx), Math.abs(dy)) * 2 >= Math.max(Math.abs(dx), Math.abs(dy)) ? `${ns}-${ew}` : Math.abs(dy) >= Math.abs(dx) ? ns : ew;
  return `${Math.abs(dx) + Math.abs(dy)} pas environ${dir ? ` au ${dir}` : ''}`;
}

/** Salons où une expédition se prépare : les bâtiments qui affichent le widget « Expéditions ». */
function hubs(w: WorldDef) {
  const list = w.buildings.filter((b) => b.screens.some((s) => JSON.stringify(s).includes('"expedition"')));
  return (list.length ? list : w.buildings).map((b) => ({ value: b.id, label: `${b.emoji ?? '🏠'} ${b.name}` }));
}

function encounterEditor(w: WorldDef, e: ExpeditionEncounterDef, changed: Changed, remove: () => void): HTMLElement {
  const other = h('div');
  const drawOther = () =>
    clear(
      other,
      e.when
        ? h(
            'div',
            { class: 'form' },
            h('b', null, 'Sinon (la condition n’est pas remplie)'),
            textEditor(w, undefined, () => e.otherwise?.text ?? '', (t) => ((e.otherwise = { text: t, actions: e.otherwise?.actions ?? [] }), changed()), 2),
            effectsEditor(w, (e.otherwise ??= { text: '', actions: [] }).actions, changed),
          )
        : h('p', { class: 'muted small' }, 'Ajoute une condition (une arme…) pour prévoir ce qui arrive quand elle n’est pas remplie.'),
    );
  drawOther();
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${e.emoji ?? '❗'} ${e.name}`, h('span', { class: 'muted small' }, ` · ${e.chance} % par pas${e.when ? ' · à condition' : ''}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(e, 'name', { label: 'Nom' }, changed), field(e, 'emoji', { label: 'Emoji' }, changed), field(e, 'chance', { label: 'Chance à chaque pas sur une case nouvelle (%)', type: 'number', min: 0, max: 100 }, changed)),
      h('b', null, 'Ce qui arrive'),
      textEditor(w, undefined, () => e.text, (t) => ((e.text = t), changed()), 2),
      effectsEditor(w, e.actions, changed),
      h('b', null, 'Condition (facultative : avoir une arme, un niveau…)'),
      conditionEditor(w, undefined, e.when, (c) => {
        e.when = c;
        if (!c) delete e.otherwise;
        changed();
        drawOther();
      }),
      other,
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer cette rencontre'),
    ),
  );
}

function expeditionEditor(w: WorldDef, m: MapDef, x: ExplorationDef, changed: Changed, remove: () => void): HTMLElement {
  const levels = w.quests?.levels ?? [];
  const slots = [...new Set(w.items.map((i) => i.equipment?.slot).filter((s): s is string => !!s))];
  const d = (x.destination ??= { x: x.start.x, y: x.start.y - 6, name: 'Un lieu oublié', emoji: '🏁' });
  const encBox = h('div', { class: 'offers' });
  const drawEnc = () =>
    clear(
      encBox,
      (x.encounters ?? []).map((e) => encounterEditor(w, e, changed, () => ((x.encounters = x.encounters!.filter((y) => y !== e)), changed(), drawEnc()))),
      h('button', { class: 'btn small', onclick: () => ((x.encounters ??= []).push({ id: uniqueId('rencontre', (x.encounters ?? []).map((y) => y.id)), name: 'Une rencontre', emoji: '❗', chance: 15, text: '', actions: [] }), changed(), drawEnc()) }, '+ Rencontre'),
    );
  drawEnc();
  const hub = w.buildings.find((b) => b.id === x.from);
  const summary = [hub ? `${hub.emoji ?? ''} ${hub.name}` : x.from, x.minLevel && levels[x.minLevel - 1] ? `niveau ${levels[x.minLevel - 1]!.name}` : '', x.equipment?.length ? x.equipment.join(', ') : '', x.provisions?.qty ? `${x.provisions.qty} vivres` : '', distance(x)].filter(Boolean).join(' · ');
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${x.emoji ?? '🧭'} ${x.name}`, h('span', { class: 'muted small' }, ` · ${summary}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(x, 'name', { label: 'Nom' }, changed), field(x, 'emoji', { label: 'Emoji' }, changed)),
      field(x, 'description', { label: 'Description (affichée dans le salon d’expédition)', type: 'textarea' }, changed),
      field(x, 'objective', { label: 'But annoncé au joueur (« Retrouver le campement… »)' }, changed),
      h('h4', null, '🚪 Départ'),
      h('div', { class: 'row-fields' }, selectField('Salon d’expédition où elle se prépare', x.from, hubs(w), (v) => ((x.from = v), changed())), xyInput('Case où commence la marche', x.start, changed)),
      h('h4', null, '✅ Conditions pour partir'),
      h(
        'div',
        { class: 'row-fields' },
        selectField('Niveau du joueur au moins', String(x.minLevel ?? ''), levels.map((l, i) => ({ value: String(i + 1), label: `${l.emoji ?? ''} ${l.name}`.trim() })), (v) => ((x.minLevel = v ? Number(v) : undefined), changed()), { allowEmpty: 'Aucun' }),
      ),
      slots.length ? h('b', null, 'Équipement à posséder (un objet de chaque emplacement)') : '',
      slots.length ? h('div', { class: 'row-fields' }, slots.map((s) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!x.equipment?.includes(s), onchange: (e: Event) => ((x.equipment = (e.target as HTMLInputElement).checked ? [...(x.equipment ?? []), s] : (x.equipment ?? []).filter((y) => y !== s)), x.equipment.length || delete x.equipment, changed()) }), s))) : '',
      h('b', null, 'Vivres consommés au départ'),
      h(
        'div',
        { class: 'row-fields' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Combien'), h('input', { type: 'number', min: 0, value: String(x.provisions?.qty ?? 0), onchange: (e: Event) => { const n = Number((e.target as HTMLInputElement).value) || 0; if (n > 0) x.provisions = { items: x.provisions?.items ?? [], qty: n }; else delete x.provisions; changed(); } })),
      ),
      h('p', { class: 'muted small' }, 'Pris parmi ces objets, dans l’ordre :'),
      h('div', { class: 'row-fields' }, w.items.filter((i) => i.category === 'Nourriture' || i.consumable || x.provisions?.items.includes(i.id)).slice(0, 40).map((i) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!x.provisions?.items.includes(i.id), onchange: (e: Event) => { const items = (e.target as HTMLInputElement).checked ? [...(x.provisions?.items ?? []), i.id] : (x.provisions?.items ?? []).filter((y) => y !== i.id); x.provisions = { items, qty: x.provisions?.qty ?? 1 }; changed(); } }), `${i.emoji ?? ''} ${i.name}`))),
      h('b', null, 'Objets à avoir sur soi (gardés : une corde, une torche…)'),
      qtyMapEditor(w, (x.items ??= {}), changed, { qty: 'Combien', add: '+ Objet' }),
      h('b', null, 'Coûts au départ (endurance…)'),
      effectsEditor(w, (x.costs ??= []), changed),
      h('h4', null, '🏁 Le but'),
      h('div', { class: 'row-fields' }, field(d, 'name', { label: 'Nom du lieu' }, changed), field(d, 'emoji', { label: 'Emoji' }, changed), xyInput('Case du lieu', d, changed)),
      h('p', { class: 'muted small' }, `Depuis le départ : ${distance(x)}. Pendant la marche, le joueur voit dans quelle direction il se trouve. Si la case est infranchissable, c’est la plus proche qui compte.`),
      h('b', null, 'Récit à l’arrivée'),
      textEditor(w, undefined, () => d.text ?? '', (t) => ((d.text = t), changed()), 2),
      h('b', null, 'Pour chaque joueur, la première fois (XP, écus…)'),
      effectsEditor(w, (d.actions ??= []), changed),
      h('b', null, 'Réserve commune du lieu (chaque arrivée en emporte la moitié ; les pillards en prennent avec le temps)'),
      lootTable(w, () => (d.stock ??= []), changed),
      h('b', null, 'Butin tiré pour chaque joueur, la première fois (facultatif)'),
      lootTable(w, () => (d.loot ??= []), changed),
      h('h4', null, '❗ Rencontres en chemin'),
      h('p', { class: 'muted small' }, 'Au plus une rencontre par pas, sur une case pas encore vue ; chacune au plus une fois par expédition.'),
      encBox,
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer cette expédition'),
    ),
  );
}

/** Section « Expéditions » de la page Carte. */
export function expeditionsSection(w: WorldDef, m: MapDef, changed: Changed): HTMLElement {
  const box = h('div', { class: 'offers' });
  const draw = () =>
    clear(
      box,
      (m.expeditions ?? []).length ? '' : h('p', { class: 'muted' }, 'Aucune expédition pour l’instant.'),
      (m.expeditions ?? []).map((x) => expeditionEditor(w, m, x, changed, () => ((m.expeditions = m.expeditions!.filter((y) => y !== x)), changed(), draw()))),
      h(
        'button',
        {
          class: 'btn small',
          onclick: () => {
            const from = hubs(w)[0]?.value ?? '';
            (m.expeditions ??= []).push({ id: uniqueId('expedition', (m.expeditions ?? []).map((y) => y.id)), name: 'Nouvelle expédition', emoji: '🧭', from, start: { x: m.origin.x, y: -1 }, objective: 'Atteindre un lieu oublié.', destination: { x: m.origin.x, y: -8, name: 'Un lieu oublié', emoji: '🏁' }, encounters: [] });
            changed();
            draw();
          },
        },
        '+ Expédition',
      ),
    );
  draw();
  return box;
}
