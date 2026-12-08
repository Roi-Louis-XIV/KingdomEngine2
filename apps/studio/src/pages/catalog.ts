import type { StatDef, WorldDef } from '../../../../packages/engine/src/index.ts';
import { h, clear, field, selectField, toast, uniqueId } from '../ui.ts';
import { can, draft, touch } from '../store.ts';
import { conditionEditor, effectsEditor, soundField, textEditor, variableCondition, qtyMapEditor } from '../editors.ts';

const TABS = [
  ['objets', 'Objets'],
  ['statistiques', 'Statistiques'],
  ['bonus', 'Bonus'],
  ['metiers', 'Métiers'],
  ['variables', 'Variables du monde'],
  ['personnages', 'Personnages'],
  ['bestiaire', 'Bestiaire'],
  ['serment', 'Serment d’arrivée'],
  ['regles', 'Règles générales'],
] as const;

/** Catalogue global du monde : objets, statistiques, bonus, métiers, variables. */
export async function catalogPage(main: HTMLElement, params: string[]) {
  const d = await draft();
  const w = d.world;
  const tab = (params[0] as (typeof TABS)[number][0]) ?? 'objets';
  const body = h('div');
  clear(
    main,
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Objets & règles'), h('p', { class: 'muted' }, 'Tout ce que les bâtiments du monde partagent.'))),
      h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('a', { href: `#/catalogue/${id}`, role: 'tab', class: id === tab ? 'on' : '', 'aria-selected': String(id === tab) }, label))),
      body,
    ),
  );
  const changed = () => touch();
  const redraw = () => void catalogPage(main, params);
  switch (tab) {
    case 'objets':
      body.append(itemsTab(w, changed, redraw));
      break;
    case 'statistiques':
      body.append(
        listEditor(w.stats, 'statistique', () => ({ id: uniqueId('stat', w.stats.map((s) => s.id)), name: 'Nouvelle statistique', min: 0, max: 100, initial: 50, kind: 'gauge' as const }), (s) =>
          h(
            'div',
            { class: 'form' },
            h(
            'div',
            { class: 'row-fields' },
            field(s, 'emoji', { label: 'Symbole' }, changed),
            field(s, 'name', { label: 'Nom' }, changed),
            selectField('Type', s.kind ?? 'value', [{ value: 'gauge', label: 'Jauge' }, { value: 'currency', label: 'Monnaie' }, { value: 'value', label: 'Valeur' }], (v) => ((s.kind = v as 'gauge'), changed())),
            field(s, 'unit', { label: 'Unité', placeholder: 'écus' }, changed),
            field(s, 'min', { label: 'Minimum', type: 'number' }, changed),
            field(s, 'max', { label: 'Maximum', type: 'number' }, changed),
            field(s, 'initial', { label: 'Valeur de départ', type: 'number' }, changed),
            ),
            statExtras(s, changed, redraw),
          ),
          changed, redraw),
      );
      break;
    case 'bonus':
      body.append(
        h('p', { class: 'muted' }, 'Un bonus est temporaire. Deux bonus du même groupe ne se cumulent pas : le nouveau remplace l’ancien.'),
        listEditor(w.modifiers, 'bonus', () => ({ id: uniqueId('bonus', w.modifiers.map((s) => s.id)), name: 'Nouveau bonus', emoji: '✨', exclusiveGroup: 'repas' }), (m) =>
          h('div', { class: 'row-fields' }, field(m, 'emoji', { label: 'Symbole' }, changed), field(m, 'name', { label: 'Nom' }, changed), field(m, 'shortName', { label: 'Nom court (filtres)' }, changed), field(m, 'exclusiveGroup', { label: 'Groupe' }, changed), field(m, 'value', { label: 'Valeur', type: 'number', step: 0.01 }, changed)),
          changed, redraw),
      );
      break;
    case 'metiers':
      body.append(
        listEditor(w.jobs, 'métier', () => ({ id: uniqueId('metier', w.jobs.map((s) => s.id)), name: 'Nouveau métier', emoji: '⚒️', xpPerLevel: 100 }), (j) =>
          h('div', { class: 'row-fields' }, field(j, 'emoji', { label: 'Symbole' }, changed), field(j, 'name', { label: 'Nom' }, changed), field(j, 'xpPerLevel', { label: 'XP du niveau 1 au niveau 2', type: 'number', min: 1 }, changed), field(j as unknown as Record<string, unknown>, 'xpGrowth', { label: 'Chaque niveau coûte × (1.2 = +20 %)', type: 'number', min: 1, step: 0.05, placeholder: '1' }, changed), field(j, 'maxLevel', { label: 'Niveau maximum', type: 'number', min: 1, placeholder: 'Illimité' }, changed)),
          changed, redraw),
      );
      break;
    case 'variables':
      body.append(
        h('p', { class: 'muted' }, 'Les variables décrivent l’état du monde (phase du scénario, saison…). Les textes, ambiances et conditions peuvent en dépendre.'),
        listEditor(w.variables, 'variable', () => ({ id: uniqueId('variable', w.variables.map((s) => s.id)), name: 'Nouvelle variable', initial: 'a', options: [{ value: 'a', label: 'État A' }, { value: 'b', label: 'État B' }] }), (v) =>
          h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(v, 'name', { label: 'Nom' }, changed), v.options ? selectField('Valeur de départ', String(v.initial), v.options.map((o) => ({ value: o.value, label: o.label })), (x) => ((v.initial = x), changed())) : field(v, 'initial', { label: 'Valeur de départ' }, changed)),
            v.options
              ? h(
                  'div',
                  { class: 'opts' },
                  v.options.map((o, i) =>
                    h('div', { class: 'row-fields' }, field(o, 'label', { label: `Valeur ${i + 1}` }, changed), h('code', { class: 'muted' }, o.value), v.options!.length > 1 ? h('button', { class: 'icon-btn', 'aria-label': 'Retirer', onclick: () => (v.options!.splice(i, 1), changed(), redraw()) }, '✕') : null),
                  ),
                  h(
                    'button',
                    {
                      class: 'btn small',
                      onclick: () => {
                        const label = prompt('Nom de la nouvelle valeur ?');
                        if (!label) return;
                        v.options!.push({ value: uniqueId(label, v.options!.map((o) => o.value)), label });
                        changed();
                        redraw();
                      },
                    },
                    '+ Valeur',
                  ),
                )
              : null,
          ),
          changed, redraw),
      );
      break;
    case 'serment': {
      const ob = w.onboarding;
      if (!ob) {
        body.append(
          h(
            'div',
            { class: 'block' },
            h('p', null, 'Sans serment, tout le monde voit les bâtiments du monde sur Discord. Avec un serment, un salon d’arrivée affiche tes règles et un bouton : le joueur qui le jure reçoit le rôle des habitants (qui ouvre les bâtiments) et sa dotation de départ, une seule fois.'),
            can('editor')
              ? h('button', {
                  class: 'btn primary',
                  onclick: () => {
                    const money = w.stats.find((x) => x.kind === 'currency')?.id;
                    w.onboarding = {
                      enabled: true,
                      channelName: 'serment',
                      title: '📜 Le serment de ' + w.name,
                      text: 'Avant d’entrer, jure de respecter les autres habitants et leurs créations, de ne pas tricher, et de suivre les indications de l’équipe.',
                      button: 'Je le jure',
                      buttonEmoji: '✋',
                      roleName: '🛡️ Habitant',
                      confirmation: 'Bienvenue ! Les bâtiments du monde te sont maintenant ouverts.',
                      actions: money ? [{ type: 'stat.add', stat: money, amount: 100 }] : [],
                    };
                    changed();
                    redraw();
                  },
                }, 'Demander un serment')
              : null,
          ),
        );
        break;
      }
      body.append(
        h(
          'div',
          { class: 'form' },
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ob.enabled, onchange: (e: Event) => ((ob.enabled = (e.target as HTMLInputElement).checked), changed()) }), 'Serment obligatoire pour accéder aux bâtiments'),
          h('div', { class: 'row-fields' }, field(ob, 'title', { label: 'Titre' }, changed), field(ob, 'channelName', { label: 'Salon d’arrivée', hint: 'Nom du salon Discord' }, changed)),
          h('label', null, 'Texte du serment (tes règles)', textEditor(w, undefined, () => ob.text, (t) => ((ob.text = t), changed()), 6)),
          h('div', { class: 'row-fields' }, field(ob, 'button', { label: 'Bouton' }, changed), field(ob, 'buttonEmoji', { label: 'Symbole du bouton' }, changed), field(ob, 'roleName', { label: 'Rôle donné', hint: 'Créé par le bot s’il n’existe pas' }, changed)),
          h('label', null, 'Message de bienvenue', textEditor(w, undefined, () => ob.confirmation, (t) => ((ob.confirmation = t), changed()), 2)),
          h('div', null, h('b', null, 'Dotation de départ'), h('p', { class: 'muted small' }, 'Donnée une seule fois, au premier serment.'), effectsEditor(w, ob.actions, changed)),
          h('p', { class: 'muted' }, 'Après publication, utilise « Créer les salons manquants » puis « Remettre les salons en ordre » dans Discord & voix.'),
        ),
      );
      break;
    }
    case 'personnages': {
      const buildings = w.buildings.map((b) => ({ value: b.id, label: `${b.emoji ?? ''} ${b.name}`.trim() }));
      body.append(
        h('p', { class: 'muted' }, 'Chaque personnage a son Voice Worker, à son nom, dans le salon vocal où il se trouve (quand des joueurs y sont). Le personnage qui habite un bâtiment y joue l’ambiance ; s’il est absent, un autre personnage présent la joue ; sans personnage, le Voice Worker prend le nom du bâtiment. Il faut donc autant de Voice Workers que de personnages et de bâtiments occupés en même temps.'),
        !w.characters
          ? h('div', { class: 'card' }, h('p', null, 'Ce monde utilise encore le PNJ de chaque bâtiment (onglet Général du bâtiment).'), h('button', {
              class: 'btn',
              onclick: () => {
                w.characters = w.buildings.filter((b) => b.npc).map((b) => ({ id: uniqueId(b.npc!.name, []), name: b.npc!.name, emoji: b.npc!.emoji, title: b.npc!.title, home: b.id }));
                changed();
                redraw();
              },
            }, 'Créer les personnages à partir des PNJ des bâtiments'))
          : listEditor(w.characters, 'personnage', () => ({ id: uniqueId('pnj', w.characters!.map((c) => c.id)), name: 'Nouveau personnage', emoji: '🧑', home: w.buildings[0]?.id ?? '' }), (c) =>
              h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(c, 'emoji', { label: 'Symbole' }, changed), field(c, 'name', { label: 'Nom (celui du Voice Worker)' }, changed), field(c, 'title', { label: 'Titre' }, changed), selectField('Habite', c.home, buildings, (v) => ((c.home = v), changed()))),
                h('div', null, h('b', null, 'Déplacements'), h('p', { class: 'muted small' }, 'La première condition vraie l’emmène dans ce bâtiment ; sinon il est chez lui.')),
                (c.moves ?? []).map((m, i) =>
                  h(
                    'div',
                    { class: 'row-fields' },
                    selectField('Va à', m.building, buildings, (v) => ((m.building = v), changed()), { allowEmpty: 'Nulle part : il s’en va' }),
                    h('div', null, h('span', { class: 'field-label' }, 'Quand'), conditionEditor(w, undefined, m.when, (cond) => ((m.when = cond ?? m.when), changed()))),
                    h('button', { class: 'icon-btn', 'aria-label': 'Retirer ce déplacement', onclick: () => ((c.moves = c.moves!.filter((_, j) => j !== i)), changed(), redraw()) }, '×'),
                  ),
                ),
                h('button', {
                  class: 'btn small',
                  onclick: () => {
                    (c.moves ??= []).push({ building: w.buildings[0]?.id ?? '', when: { type: 'variable', variable: w.variables[0]?.id ?? '', op: 'eq', value: '' } });
                    changed();
                    redraw();
                  },
                }, '+ Déplacement'),
                h('div', null, h('b', null, 'Répliques de vie'), h('p', { class: 'muted small' }, 'Quand des joueurs sont avec lui, il en dit une au hasard de temps en temps (jamais deux fois de suite). Une condition limite une réplique à un moment du scénario.')),
                c.chatter
                  ? [
                      h('div', { class: 'row-fields' }, field(c.chatter, 'every', { label: 'Une réplique toutes les (secondes, en moyenne)', type: 'number', min: 20, placeholder: '90' }, changed)),
                      c.chatter.lines.map((l, i) =>
                        h(
                          'div',
                          { class: 'row-fields' },
                          field(l, 'sound', { label: i === 0 ? 'Son' : undefined, placeholder: 'clé du son' }, changed),
                          field(l, 'text', { label: i === 0 ? 'Texte (pour l’enregistrement)' : undefined }, changed),
                          variableCondition(w, l.when, (cond) => ((cond ? (l.when = cond) : delete l.when), changed(), redraw())),
                          h('button', { class: 'icon-btn', 'aria-label': 'Retirer cette réplique', onclick: () => (c.chatter!.lines.splice(i, 1), changed(), redraw()) }, '×'),
                        ),
                      ),
                    ]
                  : null,
                h('button', {
                  class: 'btn small',
                  onclick: () => {
                    (c.chatter ??= { lines: [] }).lines.push({ sound: `${c.id}-vie-${(c.chatter.lines.length + 1)}`, text: '' });
                    changed();
                    redraw();
                  },
                }, '+ Réplique de vie'),
              ),
              changed, redraw),
      );
      break;
    }
    case 'bestiaire': {
      const items = w.items.map((i) => ({ value: i.id, label: `${i.emoji ?? ''} ${i.name}`.trim() }));
      w.creatures ??= [];
      body.append(
        h('p', { class: 'muted' }, 'Les créatures que les joueurs affrontent au tour par tour. Un module « Combat » dans un bâtiment choisit lesquelles y rôdent, et quand. Dégâts d’un coup : attaque (±20 %) moins la moitié de la défense de la cible, au moins 1.'),
        listEditor(w.creatures, 'créature', () => ({ id: uniqueId('creature', w.creatures!.map((c) => c.id)), name: 'Nouvelle créature', emoji: '🐺', hp: 20, attack: 4, defense: 1, rewards: [] }), (c) =>
          h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(c, 'emoji', { label: 'Symbole' }, changed), field(c, 'name', { label: 'Nom' }, changed), field(c, 'description', { label: 'Description (à son apparition)' }, changed)),
            h('div', { class: 'row-fields' }, field(c, 'hp', { label: 'Points de vie', type: 'number', min: 1 }, changed), field(c, 'attack', { label: 'Attaque', type: 'number', min: 0 }, changed), field(c, 'defense', { label: 'Défense', type: 'number', min: 0 }, changed), field(c, 'dodge', { label: 'Esquive (0 à 0,9)', type: 'number', min: 0, max: 0.9, step: 0.05 }, changed)),
            h('div', { class: 'row-fields' }, soundField((c.sounds ??= {}), 'appear', 'Son d’apparition', [], changed), soundField(c.sounds, 'attack', 'Son quand elle attaque', [], changed), soundField(c.sounds, 'death', 'Son quand elle meurt', [], changed)),
            h('div', null, h('b', null, 'Récompenses de la victoire')),
            effectsEditor(w, c.rewards, changed),
            h('div', null, h('b', null, 'Butin'), h('p', { class: 'muted small' }, 'Chaque ligne est tirée à part : chance de 0 à 1 (0,5 = une fois sur deux).')),
            (c.loot ?? []).map((l, i) =>
              h(
                'div',
                { class: 'row-fields' },
                selectField('Objet', l.item, items, (v) => ((l.item = v), changed())),
                field(l, 'qty', { label: 'Quantité', type: 'number', min: 1 }, changed),
                field(l, 'chance', { label: 'Chance', type: 'number', min: 0.01, max: 1, step: 0.05 }, changed),
                h('button', { class: 'icon-btn', 'aria-label': 'Retirer ce butin', onclick: () => ((c.loot = c.loot!.filter((_, j) => j !== i)), changed(), redraw()) }, '×'),
              ),
            ),
            h('button', { class: 'btn small', onclick: () => ((c.loot ??= []).push({ item: w.items[0]?.id ?? '', qty: 1, chance: 0.5 }), changed(), redraw()) }, '+ Butin'),
            (() => {
              const o = { t: (c.taunts ?? []).join(' | ') };
              return field(o, 't', { label: 'Phrases quand elle attaque (séparées par |)', wide: true }, () => {
                const list = (o.t ?? '').split('|').map((x) => x.trim()).filter(Boolean);
                list.length ? (c.taunts = list) : delete c.taunts;
                changed();
              });
            })(),
          ),
          changed, redraw),
      );
      break;
    }
    case 'regles':
      body.append(
        h(
          'div',
          { class: 'form' },
          field(w, 'name', { label: 'Nom du monde' }, changed),
          field(w, 'description', { label: 'Description', type: 'textarea' }, changed),
          field(w.settings, 'maxActiveJobs', { label: 'Métiers exercés en même temps', type: 'number', min: 1, max: 10 }, changed),
          (() => {
            const bag = { capacity: w.settings.bag?.capacity };
            return field(bag, 'capacity', { label: 'Sac des joueurs : objets au plus (vide = illimité)', type: 'number', min: 1 }, () => {
              if (bag.capacity === undefined) delete w.settings.bag;
              else w.settings.bag = { capacity: Number(bag.capacity) };
              changed();
            });
          })(),
          gazetteSettings(w, changed),
          economySettings(w, changed),
          field(w.settings, 'voiceVolume', { label: 'Volume des voix des personnages (1 = normal, 0,5 = moitié moins fort ; vaut pour tous les bots vocaux)', type: 'number', min: 0.05, max: 2, step: 0.05 }, changed),
          field(w.settings, 'ambienceVolume', { label: 'Volume des ambiances et musiques de tous les lieux (1 = normal, 0,09 = très doux ; les voix ne changent pas)', type: 'number', min: 0, max: 2, step: 0.01 }, changed),
          field(w.settings, 'maxActivities', { label: 'Travaux menés de front par joueur (1 = un seul endroit à la fois ; vide = illimité ; les productions ne comptent pas)', type: 'number', min: 1, max: 20 }, changed),
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', checked: !!w.settings.jobsRequireJoin, onchange: (e: Event) => ((w.settings.jobsRequireJoin = (e.target as HTMLInputElement).checked || undefined), changed()) }),
            'Il faut prendre un métier pour faire ses travaux (et démissionner pour en changer)',
          ),
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', checked: !!w.settings.hideAboveLevel, onchange: (e: Event) => ((w.settings.hideAboveLevel = (e.target as HTMLInputElement).checked || undefined), changed()) }),
            'Cacher les travaux et recettes qui demandent un niveau de métier pas encore atteint',
          ),
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', checked: !!w.settings.voiceAlways, onchange: (e: Event) => ((w.settings.voiceAlways = (e.target as HTMLInputElement).checked || undefined), changed()) }),
            'Ambiance sonore permanente dans tous les salons vocaux',
          ),
          h('p', { class: 'field-hint' }, 'Un Voice Worker reste dans chaque bâtiment qui a une ambiance, même vide : il faut autant de Voice Workers que de bâtiments. Sinon, l’ambiance ne joue que là où il y a des joueurs.'),
        ),
        h(
          'div',
          { class: 'form' },
          h('h3', null, 'Fermeture du monde'),
          h('p', { class: 'muted' }, 'Fin de séance, maintenance… Tant que la condition est vraie, chaque bâtiment n’affiche plus que ce texte et aucune action n’est possible. Écris {salon.aide} pour un lien vers le salon d’aide (choisi dans Discord & voix).'),
          h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'checkbox',
              checked: !!w.closure,
              onchange: (e: Event) => {
                w.closure = (e.target as HTMLInputElement).checked ? { when: { type: 'variable', variable: w.variables[0]?.id ?? '', op: 'eq', value: '' }, text: '🔒 Le monde est fermé pour le moment. Rejoins {salon.aide} si tu as besoin d’aide.' } : undefined;
                changed();
                redraw();
              },
            }),
            'Prévoir une fermeture du monde',
          ),
          w.closure
            ? [
                h('div', null, h('b', null, 'Fermé quand'), conditionEditor(w, undefined, w.closure.when, (c) => ((w.closure!.when = c ?? w.closure!.when), changed()))),
                h('label', null, 'Texte affiché dans chaque bâtiment', textEditor(w, undefined, () => w.closure!.text, (t) => ((w.closure!.text = t), changed()), 5)),
              ]
            : null,
        ),
      );
      break;
  }
  if (!can('editor')) body.querySelectorAll('input, select, textarea, button').forEach((e) => ((e as HTMLInputElement).disabled = true));
}

/** Liste d'éléments repliables avec ajout / suppression. */
function listEditor<T extends { id: string; name: string; emoji?: string }>(list: T[], noun: string, make: () => T, render: (x: T) => HTMLElement, changed: () => void, redraw: () => void) {
  return h(
    'div',
    { class: 'offers' },
    list.map((x, i) =>
      h(
        'details',
        { class: 'offer' },
        h('summary', null, `${x.emoji ?? ''} ${x.name}`, h('code', { class: 'muted' }, ` ${x.id}`)),
        render(x),
        h(
          'button',
          {
            class: 'btn ghost danger-text small',
            onclick: () => {
              if (!confirm(`Supprimer « ${x.name} » ? Les éléments qui l’utilisent seront signalés en erreur.`)) return;
              list.splice(i, 1);
              changed();
              redraw();
            },
          },
          `Supprimer ce ${noun}`,
        ),
      ),
    ),
    h('button', { class: 'btn small', onclick: () => (list.push(make()), changed(), redraw()) }, `+ Ajouter un ${noun}`),
  );
}

function itemsTab(w: WorldDef, changed: () => void, redraw: () => void) {
  let q = '';
  const list = h('div');
  const cats = [...new Set(w.items.map((i) => i.category ?? 'Sans catégorie'))];
  const draw = () =>
    clear(
      list,
      cats.map((cat) => {
        const items = w.items.filter((i) => (i.category ?? 'Sans catégorie') === cat && i.name.toLowerCase().includes(q.toLowerCase()));
        if (!items.length) return null;
        return h(
          'section',
          { class: 'block' },
          h('h2', null, cat, h('span', { class: 'muted' }, ` ${items.length}`)),
          items.map((it) =>
            h(
              'details',
              { class: 'offer' },
              h('summary', null, `${it.emoji ?? ''} ${it.name}`, it.consumable ? h('span', { class: 'tag ok' }, 'consommable') : null),
              h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(it, 'emoji', { label: 'Symbole' }, changed), field(it, 'name', { label: 'Nom' }, changed), field(it, 'category', { label: 'Catégorie' }, changed), field(it, 'baseValue', { label: 'Valeur de référence', type: 'number', min: 0 }, changed)),
                h('div', { class: 'row-fields' }, field(it, 'bulk', { label: 'Place dans le sac (défaut 1 ; 0 = ne compte pas)', type: 'number', min: 0 }, changed), field(it, 'bagBonus', { label: 'Agrandit le sac de… (sac, charrette)', type: 'number', min: 0 }, changed), field(it as unknown as Record<string, unknown>, 'bagSlot', { label: 'Emplacement (un seul compte : « transport », « sac »…)', placeholder: 'transport' }, changed)),
                field(it, 'description', { label: 'Description', type: 'textarea' }, changed),
                h(
                  'label',
                  { class: 'check' },
                  h('input', { type: 'checkbox', checked: !!it.consumable, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? (it.consumable = { effects: [] }) : delete it.consumable, changed(), draw()) }),
                  'Le joueur peut le consommer depuis son inventaire',
                ),
                it.consumable ? effectsEditor(w, it.consumable.effects, changed) : null,
                h(
                  'label',
                  { class: 'check' },
                  h('input', { type: 'checkbox', checked: !!it.tool, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? (it.tool = { maxDurability: 20 }) : delete it.tool, changed(), draw()) }),
                  'C’est un outil qui s’use',
                ),
                it.tool ? field(it.tool, 'maxDurability', { label: 'Durabilité maximale', type: 'number', min: 1, hint: 'Chaque joueur a sa propre durabilité. À 0, l’outil est cassé jusqu’à réparation.' }, changed) : null,
                h(
                  'button',
                  {
                    class: 'btn ghost danger-text small',
                    onclick: () => {
                      if (!confirm(`Supprimer « ${it.name} » ?`)) return;
                      w.items.splice(w.items.indexOf(it), 1);
                      changed();
                      redraw();
                    },
                  },
                  'Supprimer cet objet',
                ),
              ),
            ),
          ),
        );
      }),
    );
  draw();
  return h(
    'div',
    null,
    h(
      'div',
      { class: 'inline-form' },
      h('input', { class: 'search', type: 'search', placeholder: `Rechercher parmi ${w.items.length} objets…`, 'aria-label': 'Rechercher un objet', oninput: (e: Event) => ((q = (e.target as HTMLInputElement).value), draw()) }),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => {
            const name = prompt('Nom du nouvel objet ?');
            if (!name) return;
            w.items.push({ id: uniqueId(name, w.items.map((i) => i.id)), name, emoji: '📦', category: cats[0] ?? 'Divers' });
            changed();
            toast(`« ${name} » ajouté.`);
            redraw();
          },
        },
        'Nouvel objet',
      ),
    ),
    list,
  );
}

/** Évolution automatique et paliers d'une statistique (ex. l'ivresse redescend et change le travail). */
function statExtras(s: StatDef, changed: () => void, redraw: () => void): HTMLElement {
  const drift = h(
    'label',
    { class: 'check' },
    h('input', { type: 'checkbox', checked: !!s.drift, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? (s.drift = { amount: -5, everySec: 60 }) : delete s.drift, changed(), redraw()) }),
    'Évolue toute seule avec le temps',
  );
  const floor = h(
    'label',
    { class: 'check' },
    h('input', { type: 'checkbox', checked: !!s.floorAtMin, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? (s.floorAtMin = true) : delete s.floorAtMin, changed()) }),
    'Une baisse s’arrête au minimum au lieu d’être refusée (ex. boire de l’eau quand on est presque sobre)',
  );
  return h(
    'div',
    { class: 'stack stat-extras' },
    floor,
    drift,
    s.drift
      ? h('div', { class: 'row-fields' }, field(s.drift, 'amount', { label: 'De combien (négatif = redescend)', type: 'number' }, changed), field(s.drift, 'everySec', { label: 'Toutes les (secondes)', type: 'number', min: 5 }, changed), field(s.drift, 'restSec', { label: 'Seulement au repos : après (secondes sans baisser, vide = toujours)', type: 'number', min: 0 }, changed))
      : null,
    h('div', null, h('b', null, 'Paliers'), h('p', { class: 'muted small' }, 'À partir d’un seuil, le travail des métiers change : rendement (1 = normal, 0,8 = −20 %, 1,1 = +10 %), risque de tout rater (0 à 1), ou plus de travail du tout. Le palier le plus haut atteint s’applique.')),
    (s.levels ?? []).map((l, i) =>
      h(
        'div',
        { class: 'card soft' },
        h(
          'div',
          { class: 'row-fields' },
          field(l, 'from', { label: 'À partir de', type: 'number' }, changed),
          field(l, 'emoji', { label: 'Symbole' }, changed),
          field(l, 'name', { label: 'Nom', placeholder: 'Éméché' }, changed),
          field(l, 'yield', { label: 'Rendement', type: 'number', step: 0.05, min: 0 }, changed),
          field(l, 'fumble', { label: 'Risque de tout rater', type: 'number', step: 0.05, min: 0, max: 1 }, changed),
          h('button', { class: 'icon-btn', 'aria-label': 'Retirer ce palier', onclick: () => ((s.levels = s.levels!.filter((_, j) => j !== i)), s.levels.length || delete s.levels, changed(), redraw()) }, '×'),
        ),
        h('div', { class: 'row-fields' }, field(l, 'text', { label: 'Phrase pour le joueur', wide: true }, changed), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!l.blocksWork, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? (l.blocksWork = true) : delete l.blocksWork, changed()) }), 'Plus de travail possible')),
      ),
    ),
    h('button', { class: 'btn small', onclick: () => ((s.levels ??= []).push({ from: (s.levels.at(-1)?.from ?? 0) + 25, name: 'Nouveau palier' }), changed(), redraw()) }, '+ Ajouter un palier'),
  );
}

/** Réglages de la gazette du Royaume (publiée chaque jour dans son salon Discord). */
function gazetteSettings(w: WorldDef, changed: () => void): HTMLElement {
  const box = h('fieldset', { class: 'sub-form' });
  const draw = () => {
    const g = w.gazette;
    clear(
      box,
      h('legend', null, '📰 Gazette du Royaume'),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: !!g && g.enabled !== false, onchange: (e: Event) => {
          const on = (e.target as HTMLInputElement).checked;
          if (on) w.gazette = { ...(w.gazette ?? { hour: 20 }), enabled: true };
          else if (w.gazette) w.gazette.enabled = false;
          changed();
          draw();
        } }),
        'Publier chaque jour une gazette (nouvelles du jour, habitants à l’honneur, chiffres) dans son salon Discord, créé automatiquement',
      ),
      g && g.enabled !== false
        ? [
            h(
              'div',
              { class: 'row-fields' },
              field(g as Record<string, unknown>, 'hour', { label: 'Heure de publication (0 à 23)', type: 'number', min: 0, max: 23 }, changed),
              field(g as Record<string, unknown>, 'minute', { label: 'Minute (0 à 59)', type: 'number', min: 0, max: 59 }, changed),
              field(g as Record<string, unknown>, 'title', { label: 'Titre (défaut « 📰 La Gazette du Royaume »)' }, changed),
              field(g as Record<string, unknown>, 'channel', { label: 'Nom du salon (défaut la-gazette-du-royaume)' }, changed),
            ),
            field(g as Record<string, unknown>, 'intro', { label: 'Texte d’ouverture ({date} = date du jour)', type: 'textarea' }, changed),
            field(g as Record<string, unknown>, 'outro', { label: 'Texte de fin', type: 'textarea' }, changed),
            h(
              'label',
              { class: 'check' },
              h('input', { type: 'checkbox', checked: g.skipQuiet !== false, onchange: (e: Event) => ((g.skipQuiet = (e.target as HTMLInputElement).checked ? undefined : false), changed()) }),
              'Pas d’édition les jours où il ne s’est rien passé',
            ),
            h('p', { class: 'muted small' }, 'Aperçu et publication immédiate : Discord & voix › Gazette.'),
          ]
        : null,
    );
  };
  draw();
  return box;
}

/** Économie de la Couronne : frappe, Trésor public, impôt sur la fortune, Monnaie (métal, presse). */
function economySettings(w: WorldDef, changed: () => void): HTMLElement {
  const box = h('fieldset', { class: 'sub-form' });
  const cur = w.stats.find((s) => s.kind === 'currency')?.id ?? w.stats[0]?.id ?? '';
  const draw = () => {
    const e = w.economy;
    const mintBuildings = w.buildings.filter((b) => b.modules.some((m) => m.type === 'inventory'));
    clear(
      box,
      h('legend', null, '👑 Économie de la Couronne'),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: !!e, onchange: (ev: Event) => {
          if ((ev.target as HTMLInputElement).checked) w.economy = { currency: cur, startTreasury: 5000, mintPerActive: 100, crownPays: true };
          else delete w.economy;
          changed();
          draw();
        } }),
        'La Couronne est la banque du Royaume : elle frappe la monnaie et tient le Trésor public',
      ),
      e
        ? [
            h(
              'div',
              { class: 'row-fields' },
              selectField('Monnaie', e.currency, w.stats.map((s) => ({ value: s.id, label: s.name })), (v) => ((e.currency = v), changed())),
              field(e as unknown as Record<string, unknown>, 'startTreasury', { label: 'Trésor au lancement', type: 'number', min: 0 }, changed),
              field(e as unknown as Record<string, unknown>, 'mintPerActive', { label: 'Frappe par habitant actif et par jour', type: 'number', min: 0 }, changed),
              field(e as unknown as Record<string, unknown>, 'upkeepPercentPerLevel', { label: 'Entretien : impôt des propriétaires +% par niveau (défaut 50)', type: 'number', min: 0 }, changed),
            ),
            h(
              'label',
              { class: 'check' },
              h('input', { type: 'checkbox', checked: !!e.crownPays, onchange: (ev: Event) => ((e.crownPays = (ev.target as HTMLInputElement).checked || undefined), changed()) }),
              'Le Trésor paie les commandes, rachats et paies des lieux sans propriétaire, et encaisse leurs ventes (sinon, l’argent est créé)',
            ),
            (() => {
              const t = { above: e.wealthTax?.above, percent: e.wealthTax?.percent };
              const set = () => {
                if (t.percent) e.wealthTax = { above: Number(t.above ?? 0), percent: Number(t.percent) };
                else delete e.wealthTax;
                changed();
              };
              return h('div', { class: 'row-fields' }, field(t as Record<string, unknown>, 'above', { label: 'Impôt sur la fortune : au-delà de…', type: 'number', min: 0 }, set), field(t as Record<string, unknown>, 'percent', { label: '… prélever chaque jour (%) — vide : aucun', type: 'number', min: 0, max: 100 }, set));
            })(),
            h(
              'label',
              { class: 'check' },
              h('input', { type: 'checkbox', checked: !!e.mint, onchange: (ev: Event) => {
                const b = mintBuildings[0];
                const inv = b?.modules.find((m) => m.type === 'inventory')?.id;
                if ((ev.target as HTMLInputElement).checked && b && inv) e.mint = { building: b.id, inventory: inv, recipes: [], repair: {}, breakChance: 0.1 };
                else delete e.mint;
                changed();
                draw();
              } }),
              'Frapper demande du métal (la Monnaie) : pris dans un coffre, et sa presse peut casser',
            ),
            e.mint
              ? (() => {
                  const m = e.mint!;
                  const b = w.buildings.find((x) => x.id === m.building);
                  return [
                    h(
                      'div',
                      { class: 'row-fields' },
                      selectField('Lieu de la Monnaie', m.building, mintBuildings.map((x) => ({ value: x.id, label: x.name })), (v) => {
                        m.building = v;
                        m.inventory = w.buildings.find((x) => x.id === v)?.modules.find((x) => x.type === 'inventory')?.id ?? '';
                        changed();
                        draw();
                      }),
                      selectField('Coffre (réserve du lieu)', m.inventory, (b?.modules ?? []).filter((x) => x.type === 'inventory').map((x) => ({ value: x.id, label: x.name })), (v) => ((m.inventory = v), changed())),
                      field(m as unknown as Record<string, unknown>, 'breakChance', { label: 'Chance que la presse casse chaque jour (0 à 1)', type: 'number', min: 0, max: 1, step: 0.05 }, changed),
                    ),
                    h('h4', null, 'Recettes de frappe (dans l’ordre)'),
                    ...m.recipes.map((r, i) =>
                      h(
                        'div',
                        { class: 'sub-form' },
                        qtyMapEditor(w, r.inputs, changed, { qty: 'Quantité', add: '+ Métal…' }),
                        h('div', { class: 'row-fields' }, field(r as unknown as Record<string, unknown>, 'coins', { label: '→ pièces frappées', type: 'number', min: 1 }, changed), h('button', { class: 'btn small ghost', onclick: () => (m.recipes.splice(i, 1), changed(), draw()) }, 'Retirer')),
                      ),
                    ),
                    h('button', { class: 'btn small', onclick: () => (m.recipes.push({ inputs: {}, coins: 10 }), changed(), draw()) }, '+ Recette de frappe'),
                    h('h4', null, 'Pour réparer la presse'),
                    qtyMapEditor(w, m.repair, changed, { qty: 'Quantité', add: '+ Matériau…' }),
                    h('p', { class: 'muted small' }, 'Widget « Monnaie royale » : Trésor, métal du coffre, presse à réparer. Repères de quête : « mint:repair » (objets livrés), « mint:repaired ».'),
                  ];
                })()
              : null,
            h('p', { class: 'muted small' }, 'Tableau de bord : Superviser › La Couronne (Roi, décrets, domaines, frapper, verser, casser la presse).'),
          ]
        : null,
    );
  };
  draw();
  return box;
}
