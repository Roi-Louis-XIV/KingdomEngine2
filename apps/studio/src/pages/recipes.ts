/**
 * Page « Recettes » : pour chaque objet, comment l'obtenir, à quoi il sert, et à quelles conditions (métier, niveau,
 * recette apprise, niveau du bâtiment…). Calculé par le codex du moteur sur le brouillon. Signale les objets que
 * personne ne peut obtenir. Gère aussi les recettes et plans à découvrir (world.knowledge).
 */
import type { KnowledgeDef, WorldDef } from '../../../../packages/engine/src/index.ts';
import { itemSources, itemUses, knowledgeSources, knowledgeUnlocks, type CodexEntry } from '../../../../packages/engine/src/index.ts';
import { h, clear, field, selectField, uniqueId } from '../ui.ts';
import { can, draft, touch } from '../store.ts';

function entries(list: CodexEntry[], empty: string) {
  if (!list.length) return h('p', { class: 'muted small' }, empty);
  return h(
    'ul',
    { class: 'plain codex' },
    list.map((e) =>
      h(
        'li',
        null,
        h('b', null, e.where),
        ' — ',
        e.how,
        e.needs ? h('div', { class: 'small' }, `Il faut : ${e.needs}`) : null,
        e.conditions.length ? h('div', { class: 'small cond' }, `Conditions : ${e.conditions.join(', ')}`) : null,
      ),
    ),
  );
}

export async function recipesPage(main: HTMLElement) {
  const d = await draft();
  const w: WorldDef = d.world;
  const editable = can('editor');
  let query = '';
  let filter: 'tous' | 'orphelins' = 'tous';
  const list = h('div');
  const knowBox = h('div');

  const drawItems = () => {
    const q = query.trim().toLowerCase();
    const rows = w.items
      .filter((i) => !q || `${i.name} ${i.id} ${i.category ?? ''}`.toLowerCase().includes(q))
      .map((i) => ({ i, src: itemSources(w, i.id), use: itemUses(w, i.id) }))
      .filter((r) => filter === 'tous' || !r.src.length);
    const orphans = w.items.filter((i) => !itemSources(w, i.id).length).length;
    clear(
      list,
      h(
        'div',
        { class: 'row-fields' },
        h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Chercher un objet'), h('input', { value: query, placeholder: 'planche, pain, épée…', oninput: (e: Event) => ((query = (e.target as HTMLInputElement).value), drawItems()) })),
        selectField('Afficher', filter, [{ value: 'tous', label: `Tous les objets (${w.items.length})` }, { value: 'orphelins', label: `⚠️ Introuvables (${orphans})` }], (v) => ((filter = v as typeof filter), drawItems())),
      ),
      rows.length ? null : h('p', { class: 'muted' }, 'Aucun objet.'),
      rows.slice(0, 200).map(({ i, src, use }) =>
        h(
          'details',
          { class: 'card' },
          h('summary', null, `${i.emoji ?? '📦'} ${i.name}`, h('span', { class: 'muted small' }, ` · ${src.length} façon(s) de l’obtenir · ${use.length} usage(s)`), src.length ? null : h('span', { class: 'tag warn' }, 'introuvable')),
          h('div', { class: 'two' }, h('div', null, h('h3', null, 'Comment l’obtenir'), entries(src, '⚠️ Aucune source : personne ne peut obtenir cet objet (sauf intervention du Studio).')), h('div', null, h('h3', null, 'À quoi il sert'), entries(use, 'Aucun usage.'))),
        ),
      ),
    );
  };

  const drawKnowledge = () => {
    const ks = w.knowledge ?? [];
    clear(
      knowBox,
      ks.map((k, i) =>
        h(
          'details',
          { class: 'card' },
          h('summary', null, `${k.emoji ?? '📜'} ${k.name}`, h('span', { class: 'muted small' }, ` · ${k.kind === 'plan' ? 'plan' : 'recette'}${k.shared ? ' · pour tout le Royaume' : ' · personnel'}`), knowledgeSources(w, k.id).length ? null : h('span', { class: 'tag warn' }, 'impossible à apprendre')),
          editable
            ? h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(k, 'name', { label: 'Nom' }, () => touch()), field(k, 'emoji', { label: 'Symbole' }, () => touch()), selectField('Type', k.kind ?? 'recette', [{ value: 'recette', label: 'Recette' }, { value: 'plan', label: 'Plan' }], (v) => ((k.kind = v as KnowledgeDef['kind']), touch()))),
                field(k, 'description', { label: 'Description' }, () => touch()),
                h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!k.shared, onchange: (e: Event) => ((k.shared = (e.target as HTMLInputElement).checked || undefined), touch()) }), 'Appris pour tout le Royaume (un plan trouvé profite à tous)'),
              )
            : null,
          h('div', { class: 'two' }, h('div', null, h('h3', null, 'Comment l’apprendre'), entries(knowledgeSources(w, k.id), '⚠️ Rien ne l’apprend : crée un parchemin (objet consommable dont l’effet est « Apprendre une recette ou un plan ») et place-le en butin.')), h('div', null, h('h3', null, 'Ce qu’il débloque'), entries(knowledgeUnlocks(w, k.id), 'Rien ne le demande encore : ajoute la condition « Recette ou plan connu » à un travail, une recette, un article ou un plan de construction.'))),
          editable ? h('button', { class: 'btn small danger', onclick: () => (w.knowledge!.splice(i, 1), w.knowledge!.length || delete w.knowledge, touch(), drawKnowledge()) }, 'Supprimer') : null,
        ),
      ),
      editable
        ? h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                (w.knowledge ??= []).push({ id: uniqueId('recette', (w.knowledge ?? []).map((k) => k.id)), name: 'Nouvelle recette', emoji: '📜', kind: 'recette' });
                touch();
                drawKnowledge();
              },
            },
            '+ Nouvelle recette ou plan',
          )
        : null,
    );
  };

  drawItems();
  drawKnowledge();
  clear(
    main,
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Recettes'), h('p', { class: 'muted' }, 'Pour chaque objet : comment l’obtenir, à quoi il sert, et ce qu’il faut (métier, niveau, recette apprise, bâtiment construit ou amélioré…). Calculé sur ton brouillon.'))),
      h('section', { class: 'block' }, h('h2', null, '📜 Recettes et plans à découvrir'), h('p', { class: 'muted' }, 'Ils s’apprennent en lisant un parchemin trouvé en fouillant, dans les ruines, en récompense… Les joueurs retrouvent ceux qu’ils connaissent dans leur Carnet de recettes.'), knowBox),
      h('section', { class: 'block' }, h('h2', null, '📦 Objets'), list),
    ),
  );
}
