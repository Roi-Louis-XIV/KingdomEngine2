import type { Block, BuildingDef, ButtonDef, ModuleDef, ScreenDef, WidgetDef, WorldDef, SoundChoice } from '../../../../packages/engine/src/index.ts';
import { DEFAULT_ENTRANCE_TEXT } from '../../../../packages/engine/src/index.ts';
import { h, clear, field, selectField, toast, modal, confirmDialog, emptyState, uniqueId } from '../ui.ts';
import { get } from '../api.ts';
import { can, draft, server, state, touch } from '../store.ts';
import { soundField, effectsEditor, qtyMapEditor, opts, variableCondition, conditionEditor, buttonEditor, textEditor } from '../editors.ts';
import { Emulator } from '../preview.ts';
import { go } from '../main.ts';

const MODULE_TYPES: { type: ModuleDef['type']; label: string; text: string }[] = [
  { type: 'inventory', label: 'Réserve', text: 'Un stock partagé du bâtiment, avec des objectifs indicatifs.' },
  { type: 'shop', label: 'Boutique', text: 'Vendre des articles sur place (effets immédiats) ou à emporter.' },
  { type: 'buyback', label: 'Rachat', text: 'Acheter des ressources aux joueurs à un prix qui suit les besoins.' },
  { type: 'production', label: 'Atelier de production', text: 'Postes partagés, recettes par niveau, durée et expérience.' },
  { type: 'dialogue', label: 'Dialogue', text: 'Un personnage avec des sujets de conversation.' },
  { type: 'dice', label: 'Jeu de dés', text: 'Un duel de dés contre un personnage.' },
  { type: 'stalls', label: 'Échoppes des joueurs', text: 'Chaque joueur bâtit son échoppe ici, y range ses affaires et met en vente ce qu’il veut à son prix : les autres lui achètent même quand il est absent.' },
  { type: 'contracts', label: 'Commandes du bâtiment', text: 'Quand la réserve passe sous sa cible, le bâtiment publie une commande : un joueur l’accepte, livre depuis son sac et il est payé (prime à la fin). Tu peux aussi poster des commandes à la main (Supervision).' },
  { type: 'ads', label: 'Petites annonces', text: '« Je cherche 10 lingots », « Je vends 5 épées » : l’argent ou les objets sont mis de côté, les autres répondent même si l’auteur est absent.' },
  { type: 'lordship', label: 'Titre de propriété', text: 'Un joueur achète le bâtiment à la Couronne : toutes ses ventes lui reviennent, il paie la paie des employés, les commandes, les rachats, son fournisseur et l’impôt du Roi. Inactif une semaine : à vendre ; deux semaines : tutelle du Roi.' },
  { type: 'trade', label: 'Échange entre joueurs', text: 'Deux joueurs présents échangent des objets ou de la monnaie (ou font un cadeau) : tout passe d’un coup à l’acceptation.' },
  { type: 'diceDuel', label: 'Duel de dés entre joueurs', text: 'Deux joueurs présents misent la même somme et lancent leurs dés : le plus gros total gagne tout.' },
  { type: 'activity', label: 'Activités', text: 'Récoltes et travaux temporisés, avec résultats aléatoires et outils.' },
  { type: 'objective', label: 'Objectif collectif', text: 'Tous les joueurs apportent des ressources vers un but commun.' },
  { type: 'combat', label: 'Combat', text: 'Chasse aux créatures du bestiaire et duels entre joueurs, au tour par tour.' },
];
const moduleLabel = (t: string) => MODULE_TYPES.find((m) => m.type === t)?.label ?? t;

/** Liste des bâtiments. */
export async function buildingsPage(main: HTMLElement) {
  const d = await draft();
  const w = d.world;
  const create = () => {
    const f = { name: '', emoji: '🏠' };
    modal(
      'Nouveau bâtiment',
      h('div', { class: 'form' }, field(f, 'name', { label: 'Nom', required: true, placeholder: 'La Forge' }, () => {}), field(f, 'emoji', { label: 'Symbole' }, () => {})),
      [
        {
          label: 'Créer',
          onclick: (close) => {
            if (!f.name.trim()) return toast('Donne un nom au bâtiment.', 'error');
            const id = uniqueId(f.name, w.buildings.map((b) => b.id));
            w.buildings.push(blankBuilding(id, f.name.trim(), f.emoji));
            touch();
            close();
            go(`batiment/${id}`);
          },
        },
      ],
    );
  };
  clear(
    main,
    h(
      'div',
      { class: 'page' },
      h(
        'header',
        { class: 'page-head' },
        h('div', null, h('h1', null, 'Bâtiments'), h('p', { class: 'muted' }, 'Chaque bâtiment est une interface Discord : des modules (boutique, atelier, dialogue…) et des écrans.')),
        can('editor') ? h('button', { class: 'btn primary', onclick: create }, 'Nouveau bâtiment') : null,
      ),
      w.buildings.length
        ? h(
            'div',
            { class: 'cards' },
            w.buildings.map((b) =>
              h(
                'a',
                { class: 'card building-card', href: `#/batiment/${b.id}` },
                h('span', { class: 'big-emoji', 'aria-hidden': 'true' }, b.emoji ?? '🏠'),
                h('b', null, b.name),
                h('span', { class: 'muted' }, b.npc ? `Tenu par ${b.npc.name}` : 'Sans personnage'),
                h('span', { class: 'chips' }, b.modules.map((m) => h('span', { class: 'chip static' }, moduleLabel(m.type)))),
                h('small', { class: 'muted' }, `${b.screens.length} écran(s)`),
              ),
            ),
          )
        : emptyState('Aucun bâtiment', 'Crée ton premier bâtiment : il aura son salon vocal et son salon texte sur Discord.', can('editor') ? { label: 'Nouveau bâtiment', onclick: create } : undefined),
    ),
  );
}

function blankBuilding(id: string, name: string, emoji: string): BuildingDef {
  return {
    id,
    name,
    emoji,
    accentColor: 0x6fb59a,
    modules: [],
    homeScreen: 'accueil',
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [{ type: 'container', children: [{ type: 'text', text: `## ${emoji} ${name}\n*Bienvenue, {player} !*` }] }, { type: 'notice' }],
      },
    ],
  };
}

function defaultModule(type: ModuleDef['type'], b: BuildingDef, w: WorldDef): ModuleDef {
  const id = uniqueId(moduleLabel(type), b.modules.map((m) => m.id));
  const inv = b.modules.find((m) => m.type === 'inventory')?.id ?? '';
  const cur = w.stats.find((s) => s.kind === 'currency')?.id ?? w.stats[0]?.id ?? '';
  switch (type) {
    case 'inventory':
      return { type, id, name: 'Réserve', emoji: '📦', initial: {}, targets: {} };
    case 'shop':
      return { type, id, name: 'Boutique', inventory: inv, currency: cur, offers: [] };
    case 'buyback':
      return { type, id, name: 'Rachat', inventory: inv, currency: cur, prices: {}, emptyFactor: 1.5, tiers: [{ maxRatio: 0.25, factor: 1.3 }, { maxRatio: 0.5, factor: 1.15 }, { maxRatio: 0.8, factor: 1 }], aboveFactor: 0.8, quantities: [1, 5, 10] };
    case 'production':
      return { type, id, name: 'Atelier', stationName: 'Poste', stationCount: 2, inputInventory: inv, outputInventory: inv, xp: { start: 10, collect: 5 }, recipes: [] };
    case 'dialogue':
      return { type, id, name: 'Discussion', speaker: { name: b.npc?.name ?? 'Personnage', emoji: '💬' }, start: 'accueil', nodes: [{ id: 'accueil', title: '💬 Discussion', lines: ['« Bonjour, voyageur ! »'], choices: [] }] };
    case 'dice':
      return { type, id, name: 'Dés', dice: 2, faces: 6, opponent: b.npc?.name ?? 'Le tavernier', texts: { win: '🏆 **Tu as gagné !**', lose: '😤 **Perdu !**', draw: '🤝 **Égalité !**' } };
    case 'diceDuel':
      return { type, id, name: 'Duel', emoji: '⚔️', dice: 2, faces: 6, currency: cur, stakes: [5, 10, 20, 50], expireSec: 30 };
    case 'trade':
      return { type, id, name: 'Échange', emoji: '🤝', currency: cur, expireSec: 60 };
    case 'stalls':
      return { type, id, name: 'Échoppes', emoji: '🏪', currency: cur, buildCost: {}, buildPrice: 20, capacity: 100, maxListings: 3 };
    case 'contracts':
      return { type, id, name: 'Commandes', emoji: '📜', inventory: inv, currency: cur, batch: 20, maxOpen: 4, bonusPercent: 20, holdMinutes: 120, expireHours: 48 };
    case 'ads':
      return { type, id, name: 'Petites annonces', emoji: '📌', currency: cur, maxPerPlayer: 3, durationHours: 72 };
    case 'lordship':
      return { type, id, name: 'Propriété', emoji: '👑', currency: cur, price: 10000, tax: 100, periodHours: 24, graceMissed: 1, forSaleDays: 7, crownDays: 14, ...(inv ? { supplier: { name: 'Le charretier', emoji: '🐴', inventory: inv, priceFactor: 2, maxPerDay: 50 } } : {}) };
    case 'activity':
      return { type, id, name: 'Activités', activities: [newActivity(w, [])] };
    case 'combat': {
      const gauge = w.stats.find((s) => s.kind === 'gauge');
      return {
        type,
        id,
        name: '⚔️ Arène',
        health: w.stats.find((s) => /sant|vie/i.test(s.name))?.id ?? gauge?.id ?? w.stats[0]?.id ?? '',
        base: { attack: 3, defense: 1, dodge: 0.05 },
        encounters: (w.creatures ?? []).slice(0, 1).map((c) => ({ creature: c.id, weight: 1 })),
        cooldownSec: 30,
        defeat: { health: 10, actions: [] },
        ...(cur ? { heal: { currency: cur, costPerPoint: 1 } } : {}),
      };
    }
    case 'objective':
      return { type, id, name: 'Objectif collectif', goals: w.items[0] ? { [w.items[0].id]: 50 } : {}, quantities: [1, 5, 10], currency: cur || undefined, unitRewards: {} };
  }
}

function newActivity(w: WorldDef, taken: string[]) {
  const energy = w.stats.find((s) => s.kind === 'gauge');
  return {
    id: uniqueId('activite', taken),
    name: 'Nouvelle activité',
    emoji: '⛏️',
    durationSec: 60,
    cooldownSec: 30,
    costs: energy ? [{ type: 'stat.add' as const, stat: energy.id, amount: -5 }] : [],
    rolls: 1,
    results: [{ weight: 1, label: 'Réussite', actions: w.items[0] ? [{ type: 'item.give' as const, item: w.items[0].id, qty: 1 }] : [] }],
  };
}

// ---------------------------------------------------------------------------
// Éditeur d'un bâtiment
// ---------------------------------------------------------------------------

const TABS = [
  ['general', 'Général'],
  ['modules', 'Fonctionnement'],
  ['ecrans', 'Écrans Discord'],
  ['audio', 'Audio'],
  ['avance', 'Avancé'],
] as const;

export async function buildingPage(main: HTMLElement, params: string[]) {
  const d = await draft();
  const w = d.world;
  const b = w.buildings.find((x) => x.id === params[0]);
  if (!b) return void clear(main, emptyState('Bâtiment introuvable', 'Il a peut-être été supprimé.', { label: 'Retour aux bâtiments', onclick: () => go('batiments') }));
  const tab = (params[1] as (typeof TABS)[number][0]) ?? 'general';
  const editable = can('editor');
  const sounds = await get(`/api/servers/${server()!.id}/audio`).then((r) => r.sounds.map((s: any) => s.key) as string[]).catch(() => []);

  const emu = new Emulator(w, b.id);
  let pending: number | undefined;
  const changed = () => {
    touch();
    clearTimeout(pending);
    pending = window.setTimeout(() => emu.update(w), 250);
  };

  const body = h('div', { class: 'editor-body' });
  const page = h(
    'div',
    { class: 'page wide' },
    h('a', { href: '#/batiments', class: 'back' }, '‹ Bâtiments'),
    h(
      'header',
      { class: 'page-head' },
      h('div', null, h('h1', null, `${b.emoji ?? ''} ${b.name}`), h('p', { class: 'muted' }, `Commande Discord : /${b.id}`)),
      editable
        ? h(
            'button',
            {
              class: 'btn ghost danger-text',
              onclick: async () => {
                if (!(await confirmDialog('Supprimer ce bâtiment ?', `« ${b.name} », ses modules et ses écrans seront retirés du brouillon. La progression des joueurs n’est pas touchée.`, 'Supprimer'))) return;
                w.buildings.splice(w.buildings.indexOf(b), 1);
                touch();
                go('batiments');
              },
            },
            'Supprimer',
          )
        : null,
    ),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      TABS.map(([id, label]) => h('a', { href: `#/batiment/${b.id}/${id}`, role: 'tab', class: id === tab ? 'on' : '', 'aria-selected': String(id === tab) }, label)),
    ),
    h('div', { class: 'split' }, body, h('aside', { class: 'preview-pane', 'aria-label': 'Aperçu Discord' }, h('h2', { class: 'pane-title' }, 'Aperçu en direct'), h('p', { class: 'muted small' }, 'Le vrai moteur, sur ton brouillon. Clique comme un joueur.'))),
  );
  clear(main, page);
  emu.mount(page.querySelector('.preview-pane') as HTMLElement);
  if (!editable) body.append(h('p', { class: 'note' }, 'Lecture seule : l’édition demande le droit éditeur.'));

  switch (tab) {
    case 'general':
      body.append(generalTab(w, b, changed));
      break;
    case 'modules':
      body.append(modulesTab(w, b, changed, sounds));
      break;
    case 'ecrans':
      body.append(screensTab(w, b, changed, sounds));
      break;
    case 'audio':
      body.append(audioTab(w, b, changed, sounds));
      break;
    case 'avance':
      body.append(advancedTab(w, b, changed));
      break;
  }
  if (!editable) body.querySelectorAll('input, select, textarea, button').forEach((e) => ((e as HTMLInputElement).disabled = true));
  return () => emu.destroy();
}

function generalTab(w: WorldDef, b: BuildingDef, changed: () => void) {
  b.npc ??= undefined;
  const npc = (b.npc ??= { name: '' }) as NonNullable<BuildingDef['npc']>;
  const onNpc = () => {
    if (!npc.name) delete b.npc;
    else b.npc = npc;
    changed();
  };
  const entrance = (b.entrance ?? {}) as NonNullable<BuildingDef['entrance']>;
  const onEntrance = () => {
    if (Object.keys(entrance).length) b.entrance = entrance;
    else delete b.entrance;
    changed();
  };
  return h(
    'div',
    { class: 'form' },
    h('section', { class: 'block' }, h('h2', null, 'Identité'), h('div', { class: 'row-fields' }, field(b, 'name', { label: 'Nom' }, changed), field(b, 'emoji', { label: 'Symbole' }, changed), field(b, 'accentColor', { label: 'Couleur des encadrés', type: 'color' }, changed))),
    h(
      'section',
      { class: 'block' },
      h('h2', null, 'Personnage'),
      h('p', { class: 'muted' }, 'Le personnage tient le bâtiment. Son nom est repris par le bot vocal qui l’incarne.'),
      h('div', { class: 'row-fields' }, field(npc, 'name', { label: 'Nom', placeholder: 'Edgar Brassebarbe' }, onNpc), field(npc, 'title', { label: 'Rôle', placeholder: 'Tavernier' }, onNpc), field(npc, 'emoji', { label: 'Symbole' }, onNpc)),
    ),
    h(
      'section',
      { class: 'block' },
      h('h2', null, 'Entrée du bâtiment'),
      h(
        'p',
        { class: 'muted' },
        'Sur Discord, on entre par le salon vocal du bâtiment : son salon texte apparaît alors, avec ce panneau. Le clic sur le bouton ouvre l’écran d’accueil, visible du seul joueur. En quittant le salon vocal, tout disparaît.',
      ),
      field(entrance, 'text', { label: 'Texte du panneau', type: 'textarea', placeholder: DEFAULT_ENTRANCE_TEXT }, onEntrance),
      h('div', { class: 'row-fields' }, field(entrance, 'button', { label: 'Bouton', placeholder: 'Entrer' }, onEntrance), field(entrance, 'buttonEmoji', { label: 'Symbole du bouton', placeholder: '🚪' }, onEntrance)),
    ),
    h(
      'section',
      { class: 'block' },
      h('h2', null, 'Écran d’accueil'),
      selectField('Écran affiché à l’ouverture', b.homeScreen, b.screens.map((s) => ({ value: s.id, label: s.name })), (v) => ((b.homeScreen = v), changed())),
    ),
    h(
      'section',
      { class: 'block' },
      h('h2', null, '🔁 Bâtiment reproductible'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!b.repeatable, onchange: (e: Event) => ((b.repeatable = (e.target as HTMLInputElement).checked || undefined), changed()) }), 'Modèle : on peut en bâtir autant que de bons emplacements (camp de bûcherons, mine, ferme…)'),
      h('p', { class: 'muted small' }, 'Le modèle lui-même n’a pas de salon. Chaque chantier achevé (page Carte › Bâtiments à construire) crée un exemplaire indépendant, nommé d’après l’endroit : sa réserve, son niveau, son propriétaire, ses salons. Une règle qui cite ce bâtiment (« niveau du camp ≥ 2 ») vise l’exemplaire où l’on se trouve.'),
    ),
    levelsEditor(w, b, changed),
  );
  void w;
}

function modulesTab(w: WorldDef, b: BuildingDef, changed: () => void, sounds: string[]) {
  const box = h('div', { class: 'modules' });
  const draw = () =>
    clear(
      box,
      b.modules.length ? null : h('p', { class: 'muted' }, 'Ce bâtiment ne fait encore rien. Ajoute un module ci-dessous.'),
      b.modules.map((m, i) =>
        h(
          'details',
          { class: 'module', open: b.modules.length <= 2 },
          h('summary', null, h('b', null, m.name), h('span', { class: 'chip static' }, moduleLabel(m.type)), h('code', { class: 'muted' }, m.id)),
          moduleEditor(w, b, m, changed, sounds),
          h(
            'div',
            { class: 'module-foot' },
            h(
              'button',
              {
                class: 'btn ghost danger-text small',
                onclick: async () => {
                  if (!(await confirmDialog('Retirer ce module ?', `« ${m.name} » sera retiré. Les écrans qui l’utilisent seront signalés en erreur jusqu’à correction.`, 'Retirer'))) return;
                  b.modules.splice(i, 1);
                  changed();
                  draw();
                },
              },
              'Retirer le module',
            ),
          ),
        ),
      ),
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Assistants'),
        h('p', { class: 'muted' }, 'Crée en un clic le module, ses écrans Discord et le bouton d’accès depuis l’accueil. Tout reste modifiable ensuite.'),
        h(
          'div',
          { class: 'module-picker' },
          ASSISTANTS.map((a) =>
            h(
              'button',
              {
                class: 'picker assistant',
                onclick: () => {
                  const screenId = a.run(w, b);
                  changed();
                  draw();
                  toast(`${a.label} ajouté(e) : écran « ${b.screens.find((s) => s.id === screenId)?.name} » et bouton sur l’accueil.`);
                },
              },
              h('b', null, a.label),
              h('span', null, a.text),
            ),
          ),
        ),
      ),
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Ajouter un module seul'),
        h(
          'div',
          { class: 'module-picker' },
          MODULE_TYPES.map((t) =>
            h(
              'button',
              {
                class: 'picker',
                onclick: () => {
                  b.modules.push(defaultModule(t.type, b, w));
                  changed();
                  draw();
                },
              },
              h('b', null, t.label),
              h('span', null, t.text),
            ),
          ),
        ),
      ),
    );
  draw();
  return box;
}

function moduleEditor(w: WorldDef, b: BuildingDef, m: ModuleDef, changed: () => void, sounds: string[]): HTMLElement {
  const invs = b.modules.filter((x) => x.type === 'inventory').map((x) => ({ value: x.id, label: x.name }));
  const stats = opts.stats(w);
  const name = field(m, 'name', { label: 'Nom' }, changed);
  switch (m.type) {
    case 'inventory':
      return h(
        'div',
        { class: 'form' },
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Symbole' }, changed)),
        h('p', { class: 'muted' }, 'Les objectifs servent à afficher les priorités et à calculer les prix de rachat. Le stock max limite chaque objet (vide : sans limite ; les niveaux du bâtiment peuvent l’agrandir).'),
        field(m, 'max', { label: 'Stock max par objet', type: 'number', min: 1 }, changed),
        h('div', { class: 'two' }, h('div', null, h('h3', null, 'Stock de départ'), qtyMapEditor(w, m.initial, changed, { qty: 'Quantité', add: '+ Ajouter un objet…' })), h('div', null, h('h3', null, 'Objectifs'), qtyMapEditor(w, m.targets, changed, { qty: 'Objectif', add: '+ Ajouter un objectif…' }))),
      );
    case 'shop': {
      const list = h('div', { class: 'offers' });
      const drawOffers = () =>
        clear(
          list,
          m.offers.map((o, i) =>
            h(
              'details',
              { class: 'offer' },
              h('summary', null, `${o.emoji ?? ''} ${o.name}`, h('span', { class: 'muted' }, ` — ${o.price} · ${o.category ?? 'sans catégorie'}`)),
              h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(o, 'name', { label: 'Nom' }, changed), field(o, 'emoji', { label: 'Symbole' }, changed), field(o, 'category', { label: 'Catégorie' }, changed), field(o, 'price', { label: 'Prix', type: 'number', min: 0 }, changed)),
                selectField('Prélevé dans la réserve', o.stockItem, opts.items(w), (v) => ((o.stockItem = v), changed()), { hint: 'Chaque vente retire une unité de cet objet de la réserve.' }),
                h('h3', null, 'Proposé seulement si…'),
                conditionEditor(w, b, o.when, (c) => (c ? (o.when = c) : delete o.when, changed())),
                h('h3', null, 'Effets sur place'),
                effectsEditor(w, o.effects, changed, sounds),
                h(
                  'label',
                  { class: 'check' },
                  h('input', {
                    type: 'checkbox',
                    checked: !!o.takeaway,
                    onchange: (e: Event) => {
                      if ((e.target as HTMLInputElement).checked) o.takeaway = { item: w.items.find((x) => x.consumable)?.id ?? w.items[0]?.id ?? '', surcharge: 1 };
                      else delete o.takeaway;
                      changed();
                      drawOffers();
                    },
                  }),
                  'Aussi à emporter',
                ),
                o.takeaway
                  ? h('div', { class: 'row-fields' }, selectField('Objet remis au joueur', o.takeaway.item, opts.items(w), (v) => ((o.takeaway!.item = v), changed())), field(o.takeaway, 'surcharge', { label: 'Supplément', type: 'number', min: 0 }, changed))
                  : null,
                h('button', { class: 'btn ghost danger-text small', onclick: () => (m.offers.splice(i, 1), changed(), drawOffers()) }, 'Retirer cet article'),
              ),
            ),
          ),
          h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                m.offers.push({ id: uniqueId('article', m.offers.map((x) => x.id)), name: 'Nouvel article', emoji: '🛒', stockItem: w.items[0]?.id ?? '', price: 5, effects: [] });
                changed();
                drawOffers();
                (list.lastElementChild?.previousElementSibling as HTMLDetailsElement | null)?.setAttribute('open', '');
              },
            },
            '+ Ajouter un article',
          ),
        );
      drawOffers();
      return h('div', { class: 'form' }, h('div', { class: 'row-fields' }, name, selectField('Réserve utilisée', m.inventory, invs, (v) => ((m.inventory = v), changed())), selectField('Monnaie', m.currency, stats, (v) => ((m.currency = v), changed()))), h('h3', null, 'Articles'), list);
    }
    case 'buyback':
      return h(
        'div',
        { class: 'form' },
        h('div', { class: 'row-fields' }, name, selectField('Réserve alimentée', m.inventory, invs, (v) => ((m.inventory = v), changed())), selectField('Monnaie', m.currency, stats, (v) => ((m.currency = v), changed()))),
        h('h3', null, 'Prix de base'),
        qtyMapEditor(w, m.prices, changed, { qty: 'Prix', add: '+ Racheter un objet…' }),
        h('h3', null, 'Variation selon la réserve'),
        h('p', { class: 'muted' }, 'Le prix de base est multiplié selon le remplissage de la réserve par rapport à son objectif.'),
        h(
          'div',
          { class: 'row-fields' },
          field(m, 'emptyFactor', { label: 'Si la réserve est vide', type: 'number', step: 0.05 }, changed),
          ...m.tiers.map((t) => field(t, 'factor', { label: `Jusqu’à ${Math.round(t.maxRatio * 100)} %`, type: 'number', step: 0.05 }, changed)),
          field(m, 'aboveFactor', { label: 'Au-delà', type: 'number', step: 0.05 }, changed),
        ),
      );
    case 'production': {
      const list = h('div', { class: 'offers' });
      const drawRecipes = () =>
        clear(
          list,
          m.recipes.map((r, i) =>
            h(
              'details',
              { class: 'offer' },
              h('summary', null, `${r.emoji ?? ''} ${r.name}`, h('span', { class: 'muted' }, ` — niveau ${r.level} · ${r.durationSec} s`)),
              h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(r, 'name', { label: 'Nom' }, changed), field(r, 'emoji', { label: 'Symbole' }, changed), field(r, 'level', { label: 'Niveau requis', type: 'number', min: 1 }, changed), field(r, 'durationSec', { label: 'Durée (secondes)', type: 'number', min: 1 }, changed)),
                h('div', { class: 'two' }, h('div', null, h('h3', null, 'Ingrédients'), qtyMapEditor(w, r.inputs, changed, { qty: 'Qté', add: '+ Ingrédient…' })), h('div', null, h('h3', null, 'Production'), qtyMapEditor(w, r.outputs, changed, { qty: 'Qté', add: '+ Produit…' }))),
                h('h3', null, 'Proposée seulement si… (recette apprise, niveau du bâtiment…)'),
                conditionEditor(w, b, r.when, (c) => (c ? (r.when = c) : delete r.when, changed())),
                h('button', { class: 'btn ghost danger-text small', onclick: () => (m.recipes.splice(i, 1), changed(), drawRecipes()) }, 'Retirer cette recette'),
              ),
            ),
          ),
          h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                m.recipes.push({ id: uniqueId('recette', m.recipes.map((x) => x.id)), name: 'Nouvelle recette', level: 1, durationSec: 60, inputs: {}, outputs: {} });
                changed();
                drawRecipes();
              },
            },
            '+ Ajouter une recette',
          ),
        );
      drawRecipes();
      m.labels ??= {};
      return h(
        'div',
        { class: 'form' },
        h('div', { class: 'row-fields' }, name, field(m, 'stationName', { label: 'Nom d’un poste', placeholder: 'Marmite' }, changed), field(m, 'stationCount', { label: 'Nombre de postes', type: 'number', min: 1, max: 10 }, changed), field(m.labels, 'start', { label: 'Bouton de lancement', placeholder: 'Lancer' }, changed), soundField(m, 'startSound', 'Bruitage au lancement (salon vocal)', sounds, changed)),
        h(
          'div',
          { class: 'row-fields' },
          selectField('Métier requis', m.job ?? '', opts.jobs(w), (v) => (v ? (m.job = v) : delete m.job, changed()), { allowEmpty: 'Aucun' }),
          selectField('Ingrédients pris dans', m.inputInventory, invs, (v) => ((m.inputInventory = v), changed())),
          selectField('Production déposée dans', m.outputInventory, invs, (v) => ((m.outputInventory = v), changed())),
        ),
        h('div', { class: 'row-fields' }, field(m.xp, 'start', { label: 'XP au lancement', type: 'number', min: 0 }, changed), field(m.xp, 'collect', { label: 'XP à la récupération', type: 'number', min: 0 }, changed)),
        h('h3', null, 'Recettes'),
        list,
      );
    }
    case 'dialogue': {
      const list = h('div', { class: 'offers' });
      const drawNodes = () =>
        clear(
          list,
          m.nodes.map((n, i) =>
            h(
              'details',
              { class: 'offer' },
              h('summary', null, n.title, n.id === m.start ? h('span', { class: 'tag ok' }, 'départ') : null),
              h(
                'div',
                { class: 'form' },
                field(n, 'title', { label: 'Titre du sujet' }, changed),
                h('h3', null, 'Répliques'),
                h('p', { class: 'muted small' }, 'Plusieurs répliques = une différente à chaque visite.'),
                n.lines.map((line, j) =>
                  typeof line === 'string'
                    ? h('div', { class: 'line-row' }, h('textarea', { rows: 2, oninput: (e: Event) => ((n.lines[j] = (e.target as HTMLTextAreaElement).value), changed()) }, line), h('button', { class: 'icon-btn', 'aria-label': 'Retirer', onclick: () => (n.lines.splice(j, 1), changed(), drawNodes()) }, '✕'))
                    : h('p', { class: 'note' }, `Réplique conditionnelle (${line.cases.length} variantes) — modifiable dans l’onglet Avancé.`),
                ),
                h('button', { class: 'btn small', onclick: () => (n.lines.push('« … »'), changed(), drawNodes()) }, '+ Réplique'),
                h('h3', null, 'Choix proposés'),
                n.choices.map((c, j) =>
                  h(
                    'div',
                    { class: 'row-fields choice' },
                    field(c, 'emoji', { label: 'Symbole' }, changed),
                    field(c, 'label', { label: 'Libellé' }, changed),
                    selectField('Mène vers', c.screen ? `ecran:${c.screen}` : c.goto ? `sujet:${c.goto}` : '', [...m.nodes.map((x) => ({ value: `sujet:${x.id}`, label: `Sujet : ${x.title}` })), ...b.screens.map((s) => ({ value: `ecran:${s.id}`, label: `Écran : ${s.name}` }))], (v) => {
                      delete c.goto;
                      delete c.screen;
                      if (v.startsWith('sujet:')) c.goto = v.slice(6);
                      if (v.startsWith('ecran:')) c.screen = v.slice(6);
                      changed();
                    }),
                    h('button', { class: 'icon-btn', 'aria-label': 'Retirer ce choix', onclick: () => (n.choices.splice(j, 1), changed(), drawNodes()) }, '✕'),
                  ),
                ),
                n.choices.length < 10 ? h('button', { class: 'btn small', onclick: () => (n.choices.push({ label: 'Nouveau choix', goto: m.start }), changed(), drawNodes()) }, '+ Choix') : null,
                n.id !== m.start ? h('button', { class: 'btn ghost danger-text small', onclick: () => (m.nodes.splice(i, 1), changed(), drawNodes()) }, 'Retirer ce sujet') : null,
              ),
            ),
          ),
          h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                m.nodes.push({ id: uniqueId('sujet', m.nodes.map((x) => x.id)), title: 'Nouveau sujet', lines: ['« … »'], choices: [] });
                changed();
                drawNodes();
              },
            },
            '+ Ajouter un sujet',
          ),
        );
      drawNodes();
      return h('div', { class: 'form' }, h('div', { class: 'row-fields' }, name, field(m.speaker, 'name', { label: 'Personnage' }, changed), field(m.speaker, 'emoji', { label: 'Symbole' }, changed)), field(m, 'narration', { label: 'Description de la scène', type: 'textarea' }, changed), h('h3', null, 'Sujets'), list);
    }
    case 'activity': {
      const list = h('div', { class: 'offers' });
      const tools = w.items.filter((i) => i.tool).map((i) => ({ value: i.id, label: `${i.emoji ?? ''} ${i.name}` }));
      const drawActs = () =>
        clear(
          list,
          m.activities.map((a, i) =>
            h(
              'details',
              { class: 'offer' },
              h('summary', null, `${a.emoji ?? ''} ${a.name}`, h('span', { class: 'muted' }, ` — ${a.durationSec ? `${a.durationSec} s` : 'immédiat'} · recharge ${a.cooldownSec} s`)),
              h(
                'div',
                { class: 'form' },
                h('div', { class: 'row-fields' }, field(a, 'emoji', { label: 'Symbole' }, changed), field(a, 'name', { label: 'Nom' }, changed), field(a, 'durationSec', { label: 'Durée (s, 0 = immédiat)', type: 'number', min: 0 }, changed), field(a, 'cooldownSec', { label: 'Recharge (s)', type: 'number', min: 0 }, changed)),
                field(a, 'description', { label: 'Description' }, changed),
                h('h3', null, 'Accessible si'),
                conditionEditor(w, b, a.when, (c) => (c ? (a.when = c) : delete a.when, changed())),
                h('div', { class: 'row-fields' }, field(a, 'lockedText', { label: 'Message si indisponible', placeholder: 'Explication automatique' }, changed), field(a, 'maxConcurrent', { label: 'Joueurs en même temps (max)', type: 'number', min: 0, placeholder: 'Illimité' }, changed)),
                h('h3', null, 'Coûts au lancement'),
                effectsEditor(w, a.costs, changed, sounds),
                h(
                  'div',
                  { class: 'row-fields' },
                  selectField('Outil nécessaire', a.tool?.item ?? '', tools, (v) => (v ? (a.tool = { item: v, wear: a.tool?.wear ?? 1 }) : delete a.tool, changed(), drawActs()), { allowEmpty: 'Aucun' }),
                  a.tool ? field(a.tool, 'wear', { label: 'Usure par lancement', type: 'number', min: 0 }, changed) : null,
                  selectField('Métier qui gagne l’XP', a.job?.id ?? '', opts.jobs(w), (v) => (v ? (a.job = { id: v, xp: a.job?.xp ?? 10 }) : delete a.job, changed(), drawActs()), { allowEmpty: 'Aucun' }),
                  a.job ? field(a.job, 'xp', { label: 'XP gagnée', type: 'number', min: 0 }, changed) : null,
                ),
                h('h3', null, 'Résultats possibles'),
                h('p', { class: 'muted small' }, 'Chaque tirage choisit un résultat selon son poids. Le hasard est tiré au lancement.'),
                h('div', { class: 'row-fields' }, field(a, 'rolls', { label: 'Nombre de tirages', type: 'number', min: 1, max: 5 }, changed)),
                a.results.map((r, j) => {
                  const total = a.results.reduce((s, x) => s + Math.max(0, x.weight), 0) || 1;
                  return h(
                    'div',
                    { class: 'result' },
                    h(
                      'div',
                      { class: 'row-fields' },
                      field(r, 'label', { label: 'Libellé' }, changed),
                      field(r, 'weight', { label: `Poids (${Math.round((Math.max(0, r.weight) / total) * 100)} %)`, type: 'number', min: 0 }, () => (changed(), drawActs())),
                      a.results.length > 1 ? h('button', { class: 'icon-btn', 'aria-label': 'Retirer ce résultat', onclick: () => (a.results.splice(j, 1), changed(), drawActs()) }, '✕') : null,
                    ),
                    effectsEditor(w, r.actions, changed, sounds),
                  );
                }),
                h('button', { class: 'btn small', onclick: () => (a.results.push({ weight: 1, label: 'Autre résultat', actions: [] }), changed(), drawActs()) }, '+ Résultat'),
                w.modifiers.length
                  ? h(
                      'div',
                      { class: 'field' },
                      h('span', { class: 'field-label' }, 'Bonus qui augmentent les objets obtenus'),
                      h('div', { class: 'chips' }, w.modifiers.map((md) => h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: !!a.boostedBy?.includes(md.id), onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; a.boostedBy = (a.boostedBy ?? []).filter((x) => x !== md.id).concat(on ? [md.id] : []); if (!a.boostedBy.length) delete a.boostedBy; changed(); } }), `${md.emoji ?? ''} ${md.name}`))),
                    )
                  : null,
                h('button', { class: 'btn ghost danger-text small', onclick: () => (m.activities.splice(i, 1), changed(), drawActs()) }, 'Retirer cette activité'),
              ),
            ),
          ),
          h('button', { class: 'btn small', onclick: () => (m.activities.push(newActivity(w, m.activities.map((x) => x.id))), changed(), drawActs()) }, '+ Ajouter une activité'),
        );
      drawActs();
      return h('div', { class: 'form' }, name, h('h3', null, 'Activités'), list);
    }
    case 'objective':
      m.onComplete ??= { actions: [] };
      m.unitRewards ??= {};
      return h(
        'div',
        { class: 'form' },
        name,
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Description'), textEditor(w, b, () => m.description ?? '', (t) => ((m.description = t), changed()), 2)),
        h('div', { class: 'two' }, h('div', null, h('h3', null, 'Ressources visées'), qtyMapEditor(w, m.goals, changed, { qty: 'Quantité', add: '+ Ressource…' })), h('div', null, h('h3', null, 'Récompense par unité'), selectField('Monnaie', m.currency ?? '', stats, (v) => (v ? (m.currency = v) : delete m.currency, changed()), { allowEmpty: 'Aucune récompense' }), qtyMapEditor(w, m.unitRewards, changed, { qty: 'Par unité', add: '+ Récompense…' }))),
        h('h3', null, 'Quand l’objectif est atteint'),
        effectsEditor(w, m.onComplete.actions, changed, sounds),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Annonce'), textEditor(w, b, () => m.onComplete?.announce ?? '', (t) => ((m.onComplete!.announce = t), changed()), 2)),
      );
    case 'dice':
      return h(
        'div',
        { class: 'form' },
        h('div', { class: 'row-fields' }, name, field(m, 'opponent', { label: 'Adversaire' }, changed), field(m, 'dice', { label: 'Dés par joueur', type: 'number', min: 1, max: 5 }, changed), field(m, 'faces', { label: 'Faces', type: 'number', min: 2, max: 100 }, changed)),
        typeof m.texts.win === 'string' ? field(m.texts, 'win', { label: 'Texte de victoire' }, changed) : null,
        typeof m.texts.lose === 'string' ? field(m.texts, 'lose', { label: 'Texte de défaite' }, changed) : null,
        typeof m.texts.draw === 'string' ? field(m.texts, 'draw', { label: 'Texte d’égalité' }, changed) : null,
      );
    case 'diceDuel': {
      const stakes = h('input', { class: 'input', value: (m.stakes ?? [5, 10, 20, 50]).join(', '), onchange: (e: Event) => {
        const list = (e.target as HTMLInputElement).value.split(/[,; ]+/).map(Number).filter((n) => n > 0);
        m.stakes = list.length ? list : undefined;
        changed();
      } });
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Un joueur choisit un adversaire parmi ceux qui sont dans le salon vocal du lieu, puis une mise. L’adversaire accepte ou refuse ; à l’acceptation, les deux mises sont prélevées, chacun lance ses dés et le plus gros total remporte tout (égalité : on relance). Ce n’est pas un travail : il ne compte pas dans la limite des travaux.'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), field(m, 'dice', { label: 'Dés par joueur', type: 'number', min: 1, max: 5 }, changed), field(m, 'faces', { label: 'Faces', type: 'number', min: 2, max: 100 }, changed)),
        h('div', { class: 'row-fields' }, selectField('Monnaie misée', m.currency, opts.stats(w), (v) => ((m.currency = v), changed())), h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Mises proposées (séparées par des virgules)'), stakes), field(m, 'expireSec', { label: 'Délai pour accepter (secondes)', type: 'number', min: 5, max: 600 }, changed)),
        h('div', { class: 'row-fields' }, selectField('Écran du jeu (un défi reçu s’affiche en bannière sur les autres écrans)', m.screen ?? '', b.screens.map((x) => ({ value: x.id, label: x.name })), (v) => (v ? (m.screen = v) : delete m.screen, changed()), { allowEmpty: 'Aucun' }), soundField(m, 'sound', 'Son du lancer des dés (salon vocal)', sounds, changed)),
      );
    }
    case 'stalls':
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Chaque joueur bâtit son échoppe dans ce lieu (matériaux de son sac et prix), y range ses affaires en plus de son sac, et met en vente ce qu’il veut au prix qu’il veut. Les autres achètent même quand il est absent : l’argent va directement dans sa bourse. Les outils ne vont pas en échoppe. Repères de quête : « stall:build », « stall:sell », « stall:buy ». Widget : « Échoppes des joueurs ».'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), selectField('Monnaie des ventes', m.currency, opts.stats(w), (v) => ((m.currency = v), changed()))),
        h('h3', null, 'Pour bâtir son échoppe'),
        qtyMapEditor(w, m.buildCost, changed, { qty: 'Quantité', add: '+ Ajouter un matériau…' }),
        h(
          'div',
          { class: 'row-fields' },
          field(m, 'buildPrice', { label: 'Prix', type: 'number', min: 0 }, changed),
          field(m, 'capacity', { label: 'Objets rangés au plus', type: 'number', min: 1 }, changed),
          field(m, 'maxListings', { label: 'Objets différents en vente au plus (défaut 3)', type: 'number', min: 1, max: 25 }, changed),
          field(m, 'taxPercent', { label: 'Taxe du marché (%)', type: 'number', min: 0, max: 100 }, changed),
        ),
        stallLevelsEditor(w, m, changed),
      );
    case 'contracts':
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Quand un objet de la réserve passe sous sa cible (onglet de la réserve), une commande est publiée (annoncée dans le salon d’annonces). Un joueur l’accepte : elle lui est réservée le temps indiqué. Il livre depuis son sac, en une ou plusieurs fois, et il est payé à chaque livraison ; une prime récompense qui la termine. Repères de quête : « contract:deliver », « contract:done ». Widget : « Commandes du bâtiment ».'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), selectField('Réserve à remplir', m.inventory, b.modules.filter((x) => x.type === 'inventory').map((x) => ({ value: x.id, label: x.name })), (v) => ((m.inventory = v), changed())), selectField('Monnaie payée', m.currency, opts.stats(w), (v) => ((m.currency = v), changed()))),
        h(
          'div',
          { class: 'row-fields' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Commandes automatiques sous la cible'), h('select', { class: 'input', onchange: (e: Event) => ((e.target as HTMLSelectElement).value === 'non' ? (m.auto = false) : delete m.auto, changed()) }, h('option', { value: 'oui', selected: m.auto !== false }, 'Oui'), h('option', { value: 'non', selected: m.auto === false }, 'Non (seulement à la main)'))),
          field(m, 'batch', { label: 'Objets au plus par commande', type: 'number', min: 1 }, changed),
          field(m, 'maxOpen', { label: 'Commandes ouvertes au plus', type: 'number', min: 1, max: 12 }, changed),
        ),
        h(
          'div',
          { class: 'row-fields' },
          field(m, 'priceFactor', { label: 'Prix = valeur de l’objet × (défaut 1,5)', type: 'number', min: 0, step: 0.1 }, changed),
          field(m, 'bonusPercent', { label: 'Prime à la fin (% du total)', type: 'number', min: 0, max: 500 }, changed),
          field(m, 'holdMinutes', { label: 'Minutes pour livrer après avoir accepté', type: 'number', min: 5 }, changed),
          field(m, 'expireHours', { label: 'Heures avant qu’une commande disparaisse', type: 'number', min: 1 }, changed),
        ),
        h('h3', null, 'Prix fixés à la main (par objet livré)'),
        qtyMapEditor(w, (m.prices ??= {}), changed, { qty: 'Prix', add: '+ Fixer le prix d’un objet…' }),
      );
    case 'ads':
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, '« Je cherche » : l’argent (quantité × prix) est mis de côté à la publication ; qui fournit l’objet est payé tout de suite, et les objets attendent l’auteur dans « Mes annonces ». « Je vends » : les objets sont mis de côté ; qui achète paie l’auteur tout de suite. À l’expiration, ce qui reste revient à l’auteur. Un bouton permet d’écrire à l’auteur en message privé. Repères : « ad:post », « ad:fill ». Widget : « Petites annonces ».'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), selectField('Monnaie', m.currency, opts.stats(w), (v) => ((m.currency = v), changed())), field(m, 'maxPerPlayer', { label: 'Annonces en cours par joueur', type: 'number', min: 1, max: 10 }, changed), field(m, 'durationHours', { label: 'Durée d’une annonce (heures)', type: 'number', min: 1 }, changed)),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Catégories qu’on ne peut pas annoncer (séparées par des virgules)'), h('input', { class: 'input', value: (m.excludeCategories ?? []).join(', '), onchange: (e: Event) => {
          const list = (e.target as HTMLInputElement).value.split(',').map((x) => x.trim()).filter(Boolean);
          list.length ? (m.excludeCategories = list) : delete m.excludeCategories;
          changed();
        } })),
      );
    case 'lordship':
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Un joueur achète le bâtiment (l’argent va au Trésor de la Couronne). Toutes les ventes du lieu lui reviennent, et la taxe du marché si le lieu a des échoppes. Il paie ce que le lieu dépense : la paie des employés (productions), les commandes livrées par les joueurs, les rachats, son fournisseur ; et l’impôt du Roi à chaque période. Personne ne peut le lui racheter tant qu’il joue et paie. Absent X jours ou impôt impayé : à vendre (il reste propriétaire jusqu’à l’achat). Absent Y jours ou trop d’impayés : tutelle du Roi. Dans l’inventaire, sa fiche montre l’état de ses bâtiments. Texte : {building.lord} ; condition « Être propriétaire ». Repère : « lord:claim ». Widget : « Titre de propriété ».'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), field(m, 'title', { label: `Titre (défaut « Propriétaire de ${b.name} »)` }, changed), selectField('Monnaie', m.currency, opts.stats(w), (v) => ((m.currency = v), changed()))),
        h(
          'div',
          { class: 'row-fields' },
          field(m, 'price', { label: 'Prix du titre', type: 'number', min: 0 }, changed),
          field(m, 'tax', { label: 'Impôt du Roi', type: 'number', min: 0 }, changed),
          field(m, 'periodHours', { label: 'Toutes les (heures)', type: 'number', min: 1 }, changed),
          field(m, 'sharePercent', { label: 'Part des ventes pour lui (%, défaut 100)', type: 'number', min: 0, max: 100 }, changed),
          field(m, 'graceMissed', { label: 'Impayés tolérés', type: 'number', min: 0, max: 10 }, changed),
          field(m, 'maxPerPlayer', { label: 'Bâtiments au plus par joueur', type: 'number', min: 1, max: 10 }, changed),
        ),
        h('div', { class: 'row-fields' }, field(m, 'forSaleDays', { label: 'Jours d’absence avant la mise en vente (défaut 7)', type: 'number', min: 1 }, changed), field(m, 'crownDays', { label: 'Jours d’absence avant la tutelle du Roi (défaut 14)', type: 'number', min: 2 }, changed)),
        h('h3', null, 'Fournisseur (PNJ)'),
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', checked: !!m.supplier, onchange: (e: Event) => {
            const inv = b.modules.find((x) => x.type === 'inventory')?.id;
            if ((e.target as HTMLInputElement).checked && inv) m.supplier = { name: 'Le charretier', emoji: '🐴', inventory: inv, priceFactor: 2, maxPerDay: 50 };
            else delete m.supplier;
            changed();
          } }),
          'Le propriétaire peut engager un fournisseur qui livre chaque jour la quantité choisie, payée au prix fort',
        ),
        m.supplier
          ? h(
              'div',
              { class: 'row-fields' },
              field(m.supplier as unknown as Record<string, unknown>, 'name', { label: 'Nom du fournisseur' }, changed),
              field(m.supplier as unknown as Record<string, unknown>, 'emoji', { label: 'Emoji' }, changed),
              selectField('Réserve livrée', m.supplier.inventory, b.modules.filter((x) => x.type === 'inventory').map((x) => ({ value: x.id, label: x.name })), (v) => ((m.supplier!.inventory = v), changed())),
              field(m.supplier as unknown as Record<string, unknown>, 'priceFactor', { label: 'Prix = valeur × (défaut 2)', type: 'number', min: 1, step: 0.1 }, changed),
              field(m.supplier as unknown as Record<string, unknown>, 'maxPerDay', { label: 'Par objet et par jour, au plus', type: 'number', min: 1 }, changed),
            )
          : null,
        h('h3', null, 'Matériaux à fournir en plus du prix'),
        qtyMapEditor(w, (m.costs ??= {}), changed, { qty: 'Quantité', add: '+ Ajouter un matériau…' }),
        h('h3', null, 'Titre réservé à… (facultatif)'),
        conditionEditor(w, b, m.when, (c) => (c ? (m.when = c) : delete m.when, changed())),
      );
    case 'trade':
      return h(
        'div',
        { class: 'form' },
        h('p', { class: 'muted' }, 'Un joueur choisit un autre joueur présent dans le salon vocal du lieu, ce qu’il donne (un objet de son sac ou de la monnaie) et ce qu’il demande en retour (ou rien : un cadeau). L’autre accepte ou refuse ; à l’acceptation, tout passe d’un coup. Repère de quête : « trade ».'),
        h('div', { class: 'row-fields' }, name, field(m, 'emoji', { label: 'Emoji' }, changed), selectField('Monnaie échangeable', m.currency, opts.stats(w), (v) => ((m.currency = v), changed())), field(m, 'expireSec', { label: 'Délai pour répondre (secondes)', type: 'number', min: 10, max: 600 }, changed)),
        h(
          'div',
          { class: 'row-fields' },
          selectField('Écran de l’échange (une proposition reçue s’affiche en bannière sur les autres écrans)', m.screen ?? '', b.screens.map((x) => ({ value: x.id, label: x.name })), (v) => (v ? (m.screen = v) : delete m.screen, changed()), { allowEmpty: 'Aucun' }),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Catégories qui ne s’échangent pas (séparées par des virgules)'), h('input', { class: 'input', value: (m.excludeCategories ?? []).join(', '), onchange: (e: Event) => {
            const list = (e.target as HTMLInputElement).value.split(',').map((x) => x.trim()).filter(Boolean);
            list.length ? (m.excludeCategories = list) : delete m.excludeCategories;
            changed();
          } })),
        ),
      );
    case 'combat':
      return combatEditor(w, b, m, changed, name, sounds);
  }
}

/** Module de combat : caractéristiques de base, rencontres, défaite, soins, duels. */
function combatEditor(w: WorldDef, b: BuildingDef, m: Extract<ModuleDef, { type: 'combat' }>, changed: () => void, name: HTMLElement, sounds: string[]): HTMLElement {
  const stats = opts.stats(w);
  const creatures = (w.creatures ?? []).map((c) => ({ value: c.id, label: `${c.emoji ?? ''} ${c.name}`.trim() }));
  m.defeat ??= { health: 10, actions: [] };
  const enc = h('div', { class: 'stack' });
  const drawEnc = () =>
    clear(enc).append(
      ...(creatures.length ? [] : [h('p', { class: 'muted' }, 'Le bestiaire est vide : ajoute d’abord des créatures (Catalogue › Bestiaire).')]),
      ...m.encounters.map((e, i) =>
        h(
          'div',
          { class: 'card soft' },
          h('div', { class: 'row-fields' }, selectField('Créature', e.creature, creatures, (v) => ((e.creature = v), changed())), field(e, 'weight', { label: 'Fréquence (poids)', type: 'number', min: 0 }, changed), h('button', { class: 'btn ghost danger-text small', onclick: () => (m.encounters.splice(i, 1), changed(), drawEnc()) }, 'Retirer')),
          h('span', { class: 'field-label' }, 'Apparaît seulement si…'),
          conditionEditor(w, b, e.when, (c) => (c ? (e.when = c) : delete e.when, changed())),
        ),
      ),
      creatures.length ? h('button', { class: 'btn small', onclick: () => (m.encounters.push({ creature: creatures[0]!.value, weight: 1 }), changed(), drawEnc()) }, '+ Ajouter une rencontre') : null!,
    );
  drawEnc();

  const duelBox = h('div', { class: 'stack' });
  const drawDuels = () => {
    clear(duelBox).append(
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!m.duels, onchange: (ev: Event) => { (ev.target as HTMLInputElement).checked ? (m.duels = { hp: 30, rewards: [], turnSec: 90 }) : delete m.duels; changed(); drawDuels(); } }), 'Autoriser les duels entre joueurs présents dans le bâtiment'),
    );
    if (m.duels)
      duelBox.append(
        h('div', { class: 'row-fields' }, field(m.duels, 'hp', { label: 'Points de vie de chaque duelliste', type: 'number', min: 1 }, changed), field(m.duels, 'turnSec', { label: 'Temps pour jouer (secondes)', type: 'number', min: 15 }, changed)),
        h('p', { class: 'muted' }, 'Les duels ont leur propre jauge : on n’y risque pas sa santé. Qui ne joue pas à temps perd le duel.'),
        h('span', { class: 'field-label' }, 'Récompense du vainqueur'),
        effectsEditor(w, m.duels.rewards, changed),
        h('span', { class: 'field-label' }, 'Duels possibles seulement si…'),
        conditionEditor(w, b, m.duels.when, (c) => (c ? (m.duels!.when = c) : delete m.duels!.when, changed())),
      );
  };
  drawDuels();

  const healBox = h('div', { class: 'stack' });
  const drawHeal = () => {
    clear(healBox).append(
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!m.heal, onchange: (ev: Event) => { (ev.target as HTMLInputElement).checked ? (m.heal = { currency: w.stats.find((s) => s.kind === 'currency')?.id ?? '', costPerPoint: 1 }) : delete m.heal; changed(); drawHeal(); } }), 'Proposer des soins payants dans l’arène'),
    );
    if (m.heal) healBox.append(h('div', { class: 'row-fields' }, selectField('Monnaie', m.heal.currency, stats, (v) => ((m.heal!.currency = v), changed())), field(m.heal, 'costPerPoint', { label: 'Prix par point de santé', type: 'number', min: 0 }, changed), field(m.heal, 'label', { label: 'Libellé du bouton', placeholder: 'Se faire soigner' }, changed)));
  };
  drawHeal();

  return h(
    'div',
    { class: 'form' },
    h('div', { class: 'row-fields' }, name, selectField('Santé du joueur', m.health, stats, (v) => ((m.health = v), changed()), { hint: 'Les créatures font baisser cette statistique.' })),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Phrase d’ambiance (sous le titre)'), textEditor(w, b, () => m.description ?? '', (t) => ((m.description = t || undefined), changed()), 1)),
    h('h3', null, 'Le joueur'),
    h('div', { class: 'row-fields' }, field(m.base, 'attack', { label: 'Attaque de base', type: 'number', min: 0 }, changed), field(m.base, 'defense', { label: 'Défense de base', type: 'number', min: 0 }, changed), field(m.base, 'dodge', { label: 'Esquive (0 à 0,9)', type: 'number', min: 0, max: 0.9, step: 0.05 }, changed)),
    h('p', { class: 'muted' }, 'S’y ajoute l’équipement : le meilleur objet de chaque emplacement (arme, armure…), réglé dans Catalogue › Objets.'),
    h('h3', null, 'Rencontres'),
    enc,
    h('div', { class: 'row-fields' }, field(m, 'cooldownSec', { label: 'Repos entre deux combats (s)', type: 'number', min: 0 }, changed), field(m, 'fleeChance', { label: 'Chance de fuite (0 à 1, défaut 0,6)', type: 'number', min: 0, max: 1, step: 0.05 }, changed)),
    h('span', { class: 'field-label' }, 'Coût pour chercher un adversaire'),
    effectsEditor(w, (m.costs ??= []), changed),
    h('span', { class: 'field-label' }, 'Chasse possible seulement si…'),
    conditionEditor(w, b, m.when, (c) => (c ? (m.when = c) : delete m.when, changed())),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Message quand la chasse est fermée'), textEditor(w, b, () => m.lockedText ?? '', (t) => ((m.lockedText = t || undefined), changed()), 1)),
    h('h3', null, 'Défaite'),
    field(m.defeat, 'health', { label: 'La santé remonte à', type: 'number', min: 1 }, changed),
    h('span', { class: 'field-label' }, 'Pénalité (une perte impossible est ignorée)'),
    effectsEditor(w, m.defeat.actions, changed),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Texte de défaite'), textEditor(w, b, () => m.defeat?.text ?? '', (t) => ((m.defeat!.text = t || undefined), changed()), 1)),
    h('h3', null, 'Soins'),
    healBox,
    h('h3', null, 'Duels'),
    duelBox,
    h('h3', null, 'Sons'),
    h('p', { class: 'muted' }, 'Joués dans le salon vocal du bâtiment. Laisse vide pour aucun son. Une créature peut avoir ses propres sons (Bestiaire).'),
    (() => {
      const snd = (m.sounds ??= {});
      const f = (k: keyof typeof snd, label: string) => soundField(snd, k, label, sounds, changed);
      return h(
        'div',
        { class: 'row-fields' },
        f('appear', 'Une créature surgit'), f('hit', 'Coup porté'), f('crit', 'Coup critique'), f('miss', 'Coup esquivé'), f('guard', 'Mise en garde'), f('hurt', 'Le joueur est touché'),
        f('heal', 'Soin'), f('flee', 'Fuite'), f('victory', 'Victoire'), f('defeat', 'Défaite'), f('challenge', 'Défi lancé'), f('duelStart', 'Début du duel'), f('duelWin', 'Fin du duel'),
      );
    })(),
  );
}

// ---------------------------------------------------------------------------
// Assistants : module + écrans + accès depuis l'accueil
// ---------------------------------------------------------------------------

function ensureModule<T extends ModuleDef['type']>(w: WorldDef, b: BuildingDef, type: T): Extract<ModuleDef, { type: T }> {
  const m = defaultModule(type, b, w) as Extract<ModuleDef, { type: T }>;
  b.modules.push(m);
  return m;
}

function ensureInventory(w: WorldDef, b: BuildingDef): string {
  return b.modules.find((m) => m.type === 'inventory')?.id ?? ensureModule(w, b, 'inventory').id;
}

function addScreen(b: BuildingDef, name: string, blocks: Block[]): string {
  const id = uniqueId(name, b.screens.map((s) => s.id));
  b.screens.push({ id, name, blocks });
  return id;
}

/** Ajoute sur l'écran d'accueil une ligne avec un bouton vers l'écran créé. */
function linkFromHome(b: BuildingDef, title: string, text: string, screen: string, label: string) {
  const home = b.screens.find((s) => s.id === b.homeScreen);
  if (!home) return;
  const at = home.blocks.findIndex((x) => x.type === 'buttons');
  const block: Block = { type: 'container', children: [{ type: 'section', text: `**${title}**\n${text}`, button: { label, style: 'primary', rule: { onSuccess: { goto: screen } } } }] };
  if (at >= 0) home.blocks.splice(at, 0, block);
  else home.blocks.push(block);
}

const back = (b: BuildingDef, to = b.homeScreen): Block => ({ type: 'buttons', buttons: [{ label: 'Retour', rule: { onSuccess: { goto: to } } }] });
const header = (title: string, text: string): Block => ({ type: 'container', children: [{ type: 'text', text: `## ${title}\n*${text}*` }] });

const ASSISTANTS: { label: string; text: string; run: (w: WorldDef, b: BuildingDef) => string }[] = [
  {
    label: 'Boutique',
    text: 'Catalogue avec filtres, validation sur place ou à emporter, état du joueur.',
    run: (w, b) => {
      ensureInventory(w, b);
      const shop = ensureModule(w, b, 'shop');
      const checkout = addScreen(b, 'Commande', [{ type: 'widget', widget: { kind: 'shop.checkout', backScreen: b.homeScreen } }, { type: 'notice' }]);
      const screen = addScreen(b, shop.name, [header(`🛒 ${shop.name}`, 'Que désires-tu ?'), { type: 'widget', widget: { kind: 'player.status', stats: w.stats.map((s) => s.id) } }, { type: 'notice' }, { type: 'widget', widget: { kind: 'shop.catalog', shop: shop.id, checkoutScreen: checkout } }, back(b)]);
      const c = b.screens.find((s) => s.id === checkout)!.blocks[0]!;
      if (c.type === 'widget' && c.widget.kind === 'shop.checkout') c.widget.backScreen = screen;
      linkFromHome(b, `🛒 ${shop.name}`, 'Acheter sur place ou à emporter.', screen, 'Entrer');
      return screen;
    },
  },
  {
    label: 'Atelier de production',
    text: 'Postes partagés avec minuteur, livre de recettes, priorités selon les réserves.',
    run: (w, b) => {
      ensureInventory(w, b);
      const prod = ensureModule(w, b, 'production');
      const recipes = addScreen(b, 'Recettes', [header('📖 Recettes', 'Choisis ce que tu veux préparer.'), { type: 'notice' }, { type: 'widget', widget: { kind: 'production.recipes', production: prod.id, backScreen: b.homeScreen } }]);
      const screen = addScreen(b, prod.name, [header(`⚒️ ${prod.name}`, 'Les postes de travail sont partagés par tous.'), { type: 'notice' }, { type: 'widget', widget: { kind: 'production.priorities', production: prod.id } }, { type: 'widget', widget: { kind: 'production.stations', production: prod.id, recipeScreen: recipes } }, back(b)]);
      const r = b.screens.find((s) => s.id === recipes)!;
      const wd = r.blocks[2]!;
      if (wd.type === 'widget' && wd.widget.kind === 'production.recipes') wd.widget.backScreen = screen;
      r.blocks.push(back(b, screen));
      linkFromHome(b, `⚒️ ${prod.name}`, 'Lancer et récupérer les productions.', screen, 'Travailler');
      return screen;
    },
  },
  {
    label: 'Activités et récoltes',
    text: 'Travaux temporisés aux résultats aléatoires, outils et réparation.',
    run: (w, b) => {
      const act = ensureModule(w, b, 'activity');
      const repair = w.stats.find((s) => s.kind === 'currency');
      const screen = addScreen(b, act.name, [{ type: 'notice' }, { type: 'widget', widget: { kind: 'activity.board', activity: act.id } }, { type: 'widget', widget: { kind: 'player.tools', repair: repair ? { currency: repair.id, costPerPoint: 1 } : undefined } }, back(b)]);
      linkFromHome(b, '⛏️ Activités', 'Récolter, explorer, travailler.', screen, 'Y aller');
      return screen;
    },
  },
  {
    label: 'Objectif collectif',
    text: 'Une barre d’avancement commune et les meilleurs contributeurs.',
    run: (w, b) => {
      const obj = ensureModule(w, b, 'objective');
      const screen = addScreen(b, obj.name, [{ type: 'notice' }, { type: 'widget', widget: { kind: 'objective.board', objective: obj.id } }, back(b)]);
      linkFromHome(b, `🤝 ${obj.name}`, 'Participer à l’effort commun.', screen, 'Contribuer');
      return screen;
    },
  },
  {
    label: 'Arène de combat',
    text: 'Chasse aux créatures et duels entre joueurs, au tour par tour.',
    run: (w, b) => {
      const c = ensureModule(w, b, 'combat');
      const screen = addScreen(b, 'Combat', [{ type: 'notice' }, { type: 'widget', widget: { kind: 'combat.arena', combat: c.id } }, back(b)]);
      // Sur l'accueil : un résumé de ce qui se passe dans l'arène, avec un bouton pour y aller.
      const home = b.screens.find((x) => x.id === b.homeScreen);
      if (home) {
        const at = home.blocks.findIndex((x) => x.type === 'buttons');
        const block: Block = { type: 'widget', widget: { kind: 'combat.arena', combat: c.id, openScreen: screen, openLabel: '⚔️ Combattre' } };
        at >= 0 ? home.blocks.splice(at, 0, block) : home.blocks.push(block);
      }
      return screen;
    },
  },
  {
    label: 'Personnage qui parle',
    text: 'Un arbre de conversation avec des sujets et des réponses.',
    run: (w, b) => {
      const dlg = ensureModule(w, b, 'dialogue');
      const screen = addScreen(b, 'Discussion', [{ type: 'widget', widget: { kind: 'dialogue', dialogue: dlg.id, exitScreen: b.homeScreen } }]);
      linkFromHome(b, `💬 ${dlg.speaker.name}`, 'Discuter.', screen, 'Parler');
      return screen;
    },
  },
];

// ---------------------------------------------------------------------------
// Écrans
// ---------------------------------------------------------------------------

const WIDGETS: { kind: WidgetDef['kind']; label: string; needs?: ModuleDef['type'] }[] = [
  { kind: 'player.status', label: 'État du joueur' },
  { kind: 'player.consumables', label: 'Inventaire à consommer' },
  { kind: 'shop.catalog', label: 'Catalogue d’une boutique', needs: 'shop' },
  { kind: 'shop.checkout', label: 'Validation d’achat' },
  { kind: 'production.stations', label: 'Postes de production', needs: 'production' },
  { kind: 'production.priorities', label: 'Priorités de production', needs: 'production' },
  { kind: 'production.recipes', label: 'Livre de recettes', needs: 'production' },
  { kind: 'inventory.stock', label: 'Réserves', needs: 'inventory' },
  { kind: 'buyback.sell', label: 'Vente au bâtiment', needs: 'buyback' },
  { kind: 'dialogue', label: 'Dialogue', needs: 'dialogue' },
  { kind: 'dice', label: 'Jeu de dés', needs: 'dice' },
  { kind: 'diceDuel', label: 'Duel de dés entre joueurs', needs: 'diceDuel' },
  { kind: 'trade', label: 'Échange entre joueurs', needs: 'trade' },
  { kind: 'stalls.market', label: 'Échoppes des joueurs (la sienne et le marché)', needs: 'stalls' },
  { kind: 'contracts.board', label: 'Commandes du bâtiment', needs: 'contracts' },
  { kind: 'ads.board', label: 'Petites annonces', needs: 'ads' },
  { kind: 'lordship.manor', label: 'Titre de propriété (achat, comptes, fournisseur)', needs: 'lordship' },
  { kind: 'combat.arena', label: 'Arène de combat', needs: 'combat' },
  { kind: 'activity.board', label: 'Tableau des activités', needs: 'activity' },
  { kind: 'objective.board', label: 'Objectif collectif', needs: 'objective' },
  { kind: 'player.tools', label: 'Outils du joueur (et réparation)' },
  { kind: 'quest.board', label: 'Panneau des quêtes' },
  { kind: 'player.sheet', label: 'Fiche du joueur (XP, quête en cours)' },
  { kind: 'ranking', label: 'Tableau d’honneur' },
  { kind: 'map', label: 'Exploration (carte du monde, pas à pas ou à la boussole)' },
  { kind: 'nav', label: 'Se déplacer (vie quotidienne, par menus : village, sorties, région, points de collecte)' },
  { kind: 'expedition', label: 'Expéditions (préparer, partir explorer pas à pas, découvertes, rentrer)' },
  { kind: 'map.book', label: 'Livre du village (lieux décrits par les joueurs)' },
  { kind: 'building.upgrade', label: 'Améliorer le bâtiment (niveaux)' },
  { kind: 'player.properties', label: 'Mes bâtiments (ceux que possède le joueur)' },
  { kind: 'economy.mint', label: 'Monnaie royale (Trésor, métal, presse à réparer)' },
  { kind: 'crown.throne', label: 'Salle du trône (réservée au Roi : décrets, Trésor, domaines)' },
  { kind: 'recipes.book', label: 'Carnet de recettes (recettes et plans connus)' },
];

function newWidget(kind: WidgetDef['kind'], b: BuildingDef, w: WorldDef, screen: ScreenDef): WidgetDef {
  const mod = (t: ModuleDef['type']) => b.modules.find((m) => m.type === t)?.id ?? '';
  const home = b.homeScreen;
  switch (kind) {
    case 'player.status':
      return { kind, stats: w.stats.map((s) => s.id) };
    case 'player.consumables':
      return { kind };
    case 'shop.catalog':
      return { kind, shop: mod('shop'), checkoutScreen: b.screens.find((s) => s.blocks.some((x) => x.type === 'widget' && x.widget.kind === 'shop.checkout'))?.id ?? screen.id };
    case 'shop.checkout':
      return { kind, backScreen: home };
    case 'production.stations':
      return { kind, production: mod('production'), recipeScreen: screen.id };
    case 'production.priorities':
      return { kind, production: mod('production') };
    case 'production.recipes':
      return { kind, production: mod('production'), backScreen: home };
    case 'inventory.stock':
      return { kind, views: b.modules.filter((m) => m.type === 'inventory').map((m) => ({ label: m.name, inventory: m.id })) };
    case 'buyback.sell':
      return { kind, buyback: mod('buyback') };
    case 'dialogue':
      return { kind, dialogue: mod('dialogue'), exitScreen: home };
    case 'dice':
      return { kind, dice: mod('dice') };
    case 'diceDuel':
      return { kind, diceDuel: mod('diceDuel') };
    case 'trade':
      return { kind, trade: mod('trade') };
    case 'stalls.market':
      return { kind, stalls: mod('stalls') };
    case 'contracts.board':
      return { kind, contracts: mod('contracts') };
    case 'ads.board':
      return { kind, ads: mod('ads') };
    case 'lordship.manor':
      return { kind, lordship: mod('lordship') };
    case 'map':
    case 'map.book':
    case 'nav':
    case 'expedition':
    case 'building.upgrade':
    case 'player.properties':
    case 'economy.mint':
    case 'crown.throne':
    case 'recipes.book':
      return { kind };
    case 'combat.arena':
      return { kind, combat: mod('combat') };
    case 'activity.board':
      return { kind, activity: mod('activity') };
    case 'objective.board':
      return { kind, objective: mod('objective') };
    case 'player.tools':
      return { kind, repair: w.stats.find((s) => s.kind === 'currency') ? { currency: w.stats.find((s) => s.kind === 'currency')!.id, costPerPoint: 1 } : undefined };
    case 'quest.board':
      return { kind };
    case 'player.sheet':
      return { kind, stats: w.stats.filter((s) => s.kind === 'gauge').map((s) => s.id) };
    case 'ranking':
      return { kind, stat: w.quests?.xpStat ?? w.stats[0]?.id ?? '' };
  }
}

function blockSummary(bl: Block): string {
  switch (bl.type) {
    case 'text':
      return typeof bl.text === 'string' ? bl.text.split('\n')[0]!.replace(/[#*_]/g, '').slice(0, 70) : `Texte variable (${bl.text.cases.length} cas)`;
    case 'container':
      return `Encadré · ${bl.children.length} élément(s)`;
    case 'separator':
      return 'Séparateur';
    case 'section':
      return `Ligne avec bouton « ${typeof bl.button.label === 'string' ? bl.button.label : '…'} »`;
    case 'buttons':
      return `Boutons : ${bl.buttons.map((x) => (typeof x.label === 'string' ? x.label : '…')).join(' · ')}`;
    case 'notice':
      return 'Message de retour (succès, erreurs)';
    case 'widget':
      return WIDGETS.find((x) => x.kind === bl.widget.kind)?.label ?? bl.widget.kind;
  }
}

function screensTab(w: WorldDef, b: BuildingDef, changed: () => void, sounds: string[]) {
  const box = h('div');
  let current = b.screens[0]?.id ?? '';
  const draw = () => {
    const screen = b.screens.find((s) => s.id === current);
    clear(
      box,
      h(
        'div',
        { class: 'screen-list' },
        b.screens.map((s) => h('button', { class: `chip${s.id === current ? ' on' : ''}`, onclick: () => ((current = s.id), draw()) }, s.name, s.id === b.homeScreen ? ' ⌂' : '')),
        h(
          'button',
          {
            class: 'chip ghost',
            onclick: () => {
              const id = uniqueId('ecran', b.screens.map((s) => s.id));
              b.screens.push({ id, name: 'Nouvel écran', blocks: [{ type: 'container', children: [{ type: 'text', text: '## Nouvel écran' }] }, { type: 'notice' }, { type: 'buttons', buttons: [{ label: 'Retour', rule: { onSuccess: { goto: b.homeScreen } } }] }] });
              current = id;
              changed();
              draw();
            },
          },
          '+ Écran',
        ),
      ),
      screen ? screenEditor(w, b, screen, changed, draw, sounds) : null,
    );
  };
  draw();
  return box;
}

const MODULE_KEYS: Record<string, ModuleDef['type']> = { shop: 'shop', production: 'production', dialogue: 'dialogue', dice: 'dice', diceDuel: 'diceDuel', buyback: 'buyback', activity: 'activity', objective: 'objective', combat: 'combat', stalls: 'stalls', contracts: 'contracts', ads: 'ads', lordship: 'lordship' };

/** Réglages d'un widget : module utilisé et écrans de destination. */
function widgetEditor(b: BuildingDef, wd: WidgetDef, changed: () => void): HTMLElement | null {
  const fields: HTMLElement[] = [];
  const rec = wd as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v !== 'string' || k === 'kind') continue;
    if (k in MODULE_KEYS) {
      const type = MODULE_KEYS[k]!;
      fields.push(selectField('Module', v, b.modules.filter((m) => m.type === type).map((m) => ({ value: m.id, label: m.name })), (x) => ((rec[k] = x), changed())));
    } else if (/Screen$/.test(k)) {
      const label = { checkoutScreen: 'Écran de validation d’achat', backScreen: 'Écran de retour', recipeScreen: 'Écran des recettes', exitScreen: 'Écran de sortie', openScreen: 'Écran de l’arène (résumé avec bouton)' }[k] ?? k;
      fields.push(selectField(label, v, b.screens.map((s) => ({ value: s.id, label: s.name })), (x) => ((rec[k] = x), changed())));
    } else if (k === 'title') fields.push(field(rec as Record<string, string>, k, { label: 'Titre' }, changed));
  }
  return fields.length ? h('div', { class: 'row-fields widget-fields' }, fields) : null;
}

function screenEditor(w: WorldDef, b: BuildingDef, screen: ScreenDef, changed: () => void, redraw: () => void, sounds: string[] = []) {
  const move = (list: Block[], i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    changed();
    redraw();
  };
  const target = (btn: ButtonDef) => {
    const g = btn.rule.onSuccess?.goto;
    const parts = [];
    if (btn.rule.actions?.length) parts.push(`${btn.rule.actions.length} action(s)`);
    if (g) parts.push(`→ ${b.screens.find((s) => s.id === g)?.name ?? g}`);
    return parts.join(' ') || 'reste sur l’écran';
  };
  const btnDetails = (btn: ButtonDef, remove: (() => void) | null) =>
    h(
      'details',
      { class: 'btn-details' },
      h('summary', null, h('span', { class: `d-btn mini ${btn.style ?? 'secondary'}` }, typeof btn.label === 'string' ? btn.label || '…' : 'Libellé variable'), h('span', { class: 'muted small' }, target(btn)), remove ? h('button', { class: 'icon-btn', 'aria-label': 'Retirer le bouton', onclick: (e: Event) => (e.preventDefault(), remove()) }, '✕') : null),
      buttonEditor(w, b, btn, changed, sounds),
    );
  const blockRow = (list: Block[], bl: Block, i: number, depth: number): HTMLElement =>
    h(
      'li',
      { class: `blk depth${depth}` },
      h(
        'div',
        { class: 'blk-head' },
        h('span', { class: 'blk-kind' }, { text: 'Texte', container: 'Encadré', separator: 'Séparateur', section: 'Ligne', buttons: 'Boutons', notice: 'Retour', widget: 'Module' }[bl.type]),
        h('span', { class: 'blk-sum' }, blockSummary(bl)),
        h('button', { class: 'icon-btn', 'aria-label': 'Monter', onclick: () => move(list, i, -1) }, '↑'),
        h('button', { class: 'icon-btn', 'aria-label': 'Descendre', onclick: () => move(list, i, 1) }, '↓'),
        h('button', { class: 'icon-btn', 'aria-label': 'Supprimer', onclick: () => (list.splice(i, 1), changed(), redraw()) }, '✕'),
      ),
      bl.type === 'text' ? h('div', { class: 'blk-body' }, textEditor(w, b, () => bl.text, (t) => ((bl.text = t), changed()))) : null,
      bl.type === 'section'
        ? h('div', { class: 'blk-body' }, textEditor(w, b, () => bl.text, (t) => ((bl.text = t), changed()), 2), btnDetails(bl.button, null))
        : null,
      bl.type === 'buttons'
        ? h(
            'div',
            { class: 'blk-buttons' },
            bl.buttons.map((btn, j) => btnDetails(btn, () => (bl.buttons.splice(j, 1), changed(), redraw()))),
            bl.buttons.length < 5 ? h('button', { class: 'btn small', onclick: () => (bl.buttons.push({ label: 'Bouton', rule: { onSuccess: { goto: b.homeScreen } } }), changed(), redraw()) }, '+ Bouton') : null,
          )
        : null,
      bl.type === 'widget' ? widgetEditor(b, bl.widget, changed) : null,
      h(
        'details',
        { class: 'blk-visibility', open: !!bl.visibleIf },
        h('summary', null, bl.visibleIf ? 'Affiché sous condition' : 'Toujours affiché'),
        conditionEditor(w, b, bl.visibleIf, (c) => (c ? (bl.visibleIf = c) : delete bl.visibleIf, changed())),
      ),
      bl.type === 'container' ? h('ul', { class: 'blk-children' }, bl.children.map((c, j) => blockRow(bl.children, c, j, depth + 1))) : null,
    );
  return h(
    'div',
    { class: 'form' },
    h(
      'div',
      { class: 'row-fields' },
      field(screen, 'name', { label: 'Nom de l’écran' }, changed),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: screen.id === b.homeScreen, onchange: (e: Event) => (e.target as HTMLInputElement).checked && ((b.homeScreen = screen.id), changed(), redraw()) }),
        'Écran d’accueil',
      ),
    ),
    h('ul', { class: 'blocks' }, screen.blocks.map((bl, i) => blockRow(screen.blocks, bl, i, 0))),
    h(
      'div',
      { class: 'inline-form' },
      selectField(
        null,
        '',
        [
          { value: 'text', label: 'Texte' },
          { value: 'container', label: 'Encadré avec texte' },
          { value: 'separator', label: 'Séparateur' },
          { value: 'buttons', label: 'Rangée de boutons' },
          { value: 'notice', label: 'Message de retour' },
          ...WIDGETS.filter((x) => !x.needs || b.modules.some((m) => m.type === x.needs)).map((x) => ({ value: `widget:${x.kind}`, label: `Module : ${x.label}` })),
        ],
        (v) => {
          if (!v) return;
          const add: Block =
            v === 'text'
              ? { type: 'text', text: 'Nouveau texte' }
              : v === 'container'
                ? { type: 'container', children: [{ type: 'text', text: '### Titre\nTexte' }] }
                : v === 'separator'
                  ? { type: 'separator' }
                  : v === 'buttons'
                    ? { type: 'buttons', buttons: [{ label: 'Retour', rule: { onSuccess: { goto: b.homeScreen } } }] }
                    : v === 'notice'
                      ? { type: 'notice' }
                      : { type: 'widget', widget: newWidget(v.slice(7) as WidgetDef['kind'], b, w, screen) };
          screen.blocks.push(add);
          changed();
          redraw();
        },
        { allowEmpty: '+ Ajouter un élément à l’écran…' },
      ),
      b.screens.length > 1 && screen.id !== b.homeScreen
        ? h(
            'button',
            {
              class: 'btn ghost danger-text small',
              onclick: () => {
                b.screens.splice(b.screens.indexOf(screen), 1);
                changed();
                redraw();
              },
            },
            'Supprimer l’écran',
          )
        : null,
    ),
  );
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

function audioTab(w: WorldDef, b: BuildingDef, changed: () => void, sounds: string[]) {
  const box = h('div', { class: 'form' });
  const soundOpts = sounds.map((s) => ({ value: s, label: s }));
  const soundSelect = (label: string | null, value: string, set: (v: string) => void) =>
    sounds.length ? selectField(label, value, value && !sounds.includes(value) ? [{ value, label: `${value} (manquant)` }, ...soundOpts] : soundOpts, set, { allowEmpty: 'Aucun' }) : field({ v: value }, 'v', { label: label ?? undefined, placeholder: 'clé du son' }, () => {});
  const draw = () => {
    const audio = b.audio;
    const cases: { when?: any; sound: string; music?: string; message?: string; every?: number }[] = !audio?.ambience ? [] : typeof audio.ambience === 'string' ? [{ sound: audio.ambience }] : audio.ambience.cases;
    const write = () => {
      if (!b.audio) return;
      // Une ligne sans son mais avec condition = silence pendant ce moment.
      const clean = cases.filter((c) => c.sound || c.when || c.message || c.music);
      b.audio.ambience = clean.length === 0 ? undefined : clean.length === 1 && !clean[0]!.when && !clean[0]!.message && !clean[0]!.music ? clean[0]!.sound : ({ cases: clean } as SoundChoice);
      changed();
    };
    clear(
      box,
      h('p', { class: 'muted' }, 'Quand un joueur entre dans le salon vocal du bâtiment, un Voice Worker le rejoint sous le nom du personnage et joue cette ambiance.'),
      !audio
        ? h('button', { class: 'btn', onclick: () => ((b.audio = { volume: 0.6 }), changed(), draw()) }, 'Activer l’audio pour ce bâtiment')
        : [
            h(
              'section',
              { class: 'block' },
              h('h2', null, 'Ambiance'),
              h('p', { class: 'muted small' }, 'La première ligne dont la condition est vraie est jouée. Exemple : une ambiance d’orage pendant la Tempête, sinon l’ambiance calme. « Silence » coupe le fond sonore ; une musique peut passer par-dessus le fond (plusieurs fichiers numérotés : enchaînés au hasard) ; un message répété passe par-dessus la musique (ex. « rejoignez le salon d’aide »).'),
              cases.map((c, i) =>
                h(
                  'div',
                  { class: 'row-fields' },
                  variableCondition(w, c.when, (cond) => ((c.when = cond), cond || delete c.when, write(), draw())),
                  sounds.length
                    ? selectField(null, c.sound, c.sound && !sounds.includes(c.sound) ? [{ value: c.sound, label: `${c.sound} (manquant)` }, ...soundOpts] : soundOpts, (v) => ((c.sound = v), write()), { allowEmpty: 'Silence' })
                    : soundSelect(null, c.sound, (v) => ((c.sound = v), write())),
                  h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Musique par-dessus'), h('input', { class: 'input', value: c.music === '' ? 'aucune' : c.music ?? '', placeholder: 'celle du lieu', title: 'Jouée en plus du fond sonore. Vide : la musique du lieu ; « aucune » : pas de musique dans ce moment. Plusieurs fichiers numérotés (taverne-soiree-1, -2…) : enchaînés au hasard.', onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); if (/^aucune$/i.test(v)) c.music = ''; else if (v) c.music = v; else delete c.music; write(); } })),
                  sounds.length
                    ? selectField(null, c.message ?? '', soundOpts, (v) => (v ? (c.message = v) : delete c.message, write(), draw()), { allowEmpty: 'Sans message répété' })
                    : null,
                  c.message
                    ? h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Toutes les (s)'), h('input', { type: 'number', min: 5, value: String(c.every ?? 30), oninput: (e: Event) => ((c.every = Math.max(5, Number((e.target as HTMLInputElement).value) || 30)), write()) }))
                    : null,
                  h('button', { class: 'icon-btn', 'aria-label': 'Retirer', onclick: () => (cases.splice(i, 1), write(), draw()) }, '✕'),
                ),
              ),
              h('button', { class: 'btn small', onclick: () => (cases.push({ sound: sounds[0] ?? '' }), write(), draw()) }, '+ Ambiance'),
            ),
            h(
              'section',
              { class: 'block' },
              h('h2', null, 'Accueil et volume'),
              h(
                'div',
                { class: 'row-fields' },
                soundSelect('Son d’arrivée', audio.welcome ?? '', (v) => (v ? (audio.welcome = v) : delete audio.welcome, changed())),
                h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Musique du lieu'), h('input', { class: 'input', value: audio.music ?? '', placeholder: 'aucune (ex. forge-musique)', title: 'Par-dessus l’ambiance, seulement par moments : au hasard (ci-dessous) ou lancée par l’action « Lancer la musique du lieu ». Autant de morceaux que tu veux : forge-musique-1, -2, -3… enchaînés au hasard.', onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); v ? (audio.music = v) : delete audio.music; changed(); draw(); } })),
                audio.music
                  ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!audio.musicMoments, onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? (audio.musicMoments = { gapMin: 15, gapMax: 35, durationMin: 5, durationMax: 10 }) : delete audio.musicMoments; changed(); draw(); } }), 'Moments de musique au hasard')
                  : null,
                audio.music && audio.musicMoments
                  ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!audio.musicMoments.single, onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? (audio.musicMoments!.single = true) : delete audio.musicMoments!.single; changed(); draw(); } }), 'Un seul morceau à chaque fois')
                  : null,
                audio.music && audio.musicMoments
                  ? (audio.musicMoments.single ? (['gapMin', 'gapMax'] as const) : (['gapMin', 'gapMax', 'durationMin', 'durationMax'] as const)).map((k) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, { gapMin: 'Pause min (min)', gapMax: 'Pause max (min)', durationMin: 'Musique min (min)', durationMax: 'Musique max (min)' }[k]), h('input', { type: 'number', min: 1, value: String(audio.musicMoments![k]), onchange: (e: Event) => { audio.musicMoments![k] = Math.max(1, Number((e.target as HTMLInputElement).value) || 1); changed(); } })))
                  : null,
                h(
                  'label',
                  { class: 'field' },
                  h('span', { class: 'field-label' }, `Volume ${Math.round((audio.volume ?? 0.6) * 100)} %`),
                  h('input', { type: 'range', min: 0, max: 100, value: String(Math.round((audio.volume ?? 0.6) * 100)), oninput: (e: Event) => ((audio.volume = Number((e.target as HTMLInputElement).value) / 100), changed()), onchange: () => draw() }),
                ),
              ),
            ),
            h('button', { class: 'btn ghost danger-text small', onclick: () => (delete b.audio, changed(), draw()) }, 'Désactiver l’audio'),
          ],
      sounds.length ? null : h('p', { class: 'note' }, 'La médiathèque est vide : importe des sons dans Médiathèque pour les choisir ici.'),
    );
  };
  draw();
  return box;
}

// ---------------------------------------------------------------------------
// Avancé : édition directe du document
// ---------------------------------------------------------------------------

function advancedTab(w: WorldDef, b: BuildingDef, changed: () => void) {
  const ta = h('textarea', { class: 'code', rows: 30, spellcheck: 'false', 'aria-label': 'Définition du bâtiment' }, JSON.stringify(b, null, 2));
  const status = h('p', { class: 'muted small' }, 'Pour les réglages qui n’ont pas encore d’éditeur (conditions, règles de boutons, textes variables).');
  return h(
    'div',
    { class: 'form' },
    status,
    ta,
    h(
      'button',
      {
        class: 'btn primary',
        onclick: () => {
          try {
            const next = JSON.parse(ta.value) as BuildingDef;
            if (next.id !== b.id) throw new Error('L’identifiant du bâtiment ne peut pas changer ici.');
            for (const k of Object.keys(b)) delete (b as unknown as Record<string, unknown>)[k];
            Object.assign(b, next);
            changed();
            toast('Bâtiment mis à jour dans le brouillon.');
          } catch (e) {
            toast(`JSON invalide : ${(e as Error).message}`, 'error');
          }
        },
      },
      'Appliquer',
    ),
  );
  void w;
  void state;
}

/** Niveaux d'amélioration : matériaux à livrer, stock max, vitesse et rendement des travaux. */
function levelsEditor(w: WorldDef, b: BuildingDef, changed: () => void): HTMLElement {
  const box = h('section', { class: 'block' });
  const invs = b.modules.filter((m) => m.type === 'inventory');
  const draw = () =>
    clear(
      box,
      h('h2', null, '🔨 Niveaux d’amélioration'),
      h(
        'p',
        { class: 'muted' },
        'Le bâtiment commence au niveau 1. Chaque niveau se gagne par un chantier collectif : tout le monde livre les matériaux (widget « Améliorer le bâtiment »). Un niveau peut agrandir le stock, accélérer ou rendre plus rentables les travaux ; la condition « Niveau d’un bâtiment » réserve des travaux, articles ou boutons aux niveaux supérieurs.',
      ),
      (b.levels ?? []).map((l, i) =>
        h(
          'details',
          { class: 'card', open: i === (b.levels?.length ?? 0) - 1 },
          h('summary', null, `Niveau ${i + 2}${l.name ? ` · ${l.name}` : ''}`, h('span', { class: 'muted small' }, ` — ${Object.entries(l.costs).map(([it, n]) => `${n} ${w.items.find((x) => x.id === it)?.name ?? it}`).join(', ') || 'aucun matériau'}`)),
          h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(l, 'name', { label: 'Nom du niveau', placeholder: 'Atelier agrandi' }, changed), field(l, 'description', { label: 'Description' }, changed)),
            h('h3', null, 'Matériaux à livrer'),
            qtyMapEditor(w, l.costs, changed, { qty: 'Quantité', add: '+ Ajouter un matériau…' }),
            h(
              'div',
              { class: 'row-fields' },
              field(l, 'speed', { label: 'Durée des travaux (0.8 = 20 % plus rapide)', type: 'number', min: 0.05, step: 0.05 }, changed),
              field(l, 'yield', { label: 'Rendement des travaux (1.25 = +25 %)', type: 'number', min: 0.05, step: 0.05 }, changed),
            ),
            invs.length
              ? h(
                  'div',
                  { class: 'row-fields' },
                  invs.map((m) => {
                    const holder = { v: l.max?.[m.id] };
                    return field(holder, 'v', { label: `Stock max : ${m.name}`, type: 'number', min: 1 }, () => {
                      l.max ??= {};
                      if (holder.v === undefined) delete l.max[m.id];
                      else l.max[m.id] = Number(holder.v);
                      if (!Object.keys(l.max).length) delete l.max;
                      changed();
                    });
                  }),
                )
              : null,
            i === (b.levels?.length ?? 0) - 1 ? h('button', { class: 'btn small danger', onclick: () => (b.levels!.pop(), b.levels!.length || delete b.levels, changed(), draw()) }, 'Supprimer ce niveau') : null,
          ),
        ),
      ),
      h('button', { class: 'btn small', onclick: () => ((b.levels ??= []).push({ costs: {} }), changed(), draw()) }, `+ Ajouter le niveau ${(b.levels?.length ?? 0) + 2}`),
    );
  draw();
  return box;
}

/** Agrandir son échoppe : chaque niveau (payé par le marchand) donne plus de place et plus d'objets en vente. */
function stallLevelsEditor(w: WorldDef, m: Extract<ModuleDef, { type: 'stalls' }>, changed: () => void): HTMLElement {
  const box = h('div');
  const draw = () =>
    clear(
      box,
      h('h3', null, '🔨 Agrandir son échoppe'),
      h('p', { class: 'muted small' }, 'Chaque marchand agrandit la sienne en payant lui-même (matériaux de son sac et prix). Pense à des coûts qui montent vite.'),
      (m.levels ?? []).map((l, i) =>
        h(
          'details',
          { class: 'card', open: i === (m.levels?.length ?? 0) - 1 },
          h('summary', null, `Niveau ${i + 2}${l.name ? ` · ${l.name}` : ''}`, h('span', { class: 'muted small' }, ` — ${l.maxListings} en vente, ${l.capacity} rangés`)),
          h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(l, 'name', { label: 'Nom' }, changed), field(l, 'price', { label: 'Prix', type: 'number', min: 0 }, changed), field(l, 'capacity', { label: 'Objets rangés au plus', type: 'number', min: 1 }, changed), field(l, 'maxListings', { label: 'Objets différents en vente au plus', type: 'number', min: 1, max: 25 }, changed)),
            qtyMapEditor(w, l.costs, changed, { qty: 'Quantité', add: '+ Ajouter un matériau…' }),
            i === (m.levels?.length ?? 0) - 1 ? h('button', { class: 'btn small danger', onclick: () => (m.levels!.pop(), m.levels!.length || delete m.levels, changed(), draw()) }, 'Supprimer ce niveau') : null,
          ),
        ),
      ),
      h(
        'button',
        {
          class: 'btn small',
          onclick: () => {
            const last = m.levels?.at(-1);
            (m.levels ??= []).push({ costs: {}, capacity: (last?.capacity ?? m.capacity ?? 100) * 2, maxListings: (last?.maxListings ?? m.maxListings ?? 3) + 3 });
            changed();
            draw();
          },
        },
        `+ Ajouter le niveau ${(m.levels?.length ?? 0) + 2}`,
      ),
    );
  draw();
  return box;
}
