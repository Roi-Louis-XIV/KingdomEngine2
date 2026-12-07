/**
 * Studio — refonte du monde (décembre 2026) : village et sorties, points de collecte, terres sauvages.
 * Utilisé par la page « Carte ». Tout se règle sans code ; rien n'est propre au Royaume.
 */
import type { GatherDef, LootDef, MapDef, SecretDef, SpotDef, WildDef, WildSpotDef, WorldDef } from '../../../../packages/engine/src/index.ts';
import { coord } from '../../../../packages/engine/src/index.ts';
import { h, clear, field, selectField, uniqueId, toast } from '../ui.ts';
import { conditionEditor, effectsEditor, opts, textEditor } from '../editors.ts';

type Changed = () => void;

/** « C4 » → {x, y} (lettres puis nombre). */
export function parseCoord(s: string): { x: number; y: number } | null {
  const m = /^\s*([A-Za-z]{1,2})\s*(\d{1,2})\s*$/.exec(s);
  if (!m) return null;
  const letters = m[1]!.toUpperCase();
  const x = letters.length === 1 ? letters.charCodeAt(0) - 65 : (letters.charCodeAt(0) - 64) * 26 + (letters.charCodeAt(1) - 65);
  return { x, y: Number(m[2]) - 1 };
}

const check = (label: string, on: boolean, set: (v: boolean) => void) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: on, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label);

function coordInput(label: string, t: { x: number; y: number }, changed: Changed) {
  return h(
    'label',
    { class: 'field' },
    h('span', { class: 'field-label' }, label),
    h('input', {
      value: coord(t.x, t.y),
      placeholder: 'C4',
      onchange: (e: Event) => {
        const c = parseCoord((e.target as HTMLInputElement).value);
        if (!c) return toast('Case invalide : une lettre puis un nombre (ex. C4).', 'error');
        t.x = c.x;
        t.y = c.y;
        changed();
      },
    }),
  );
}

/** Table de butin (objet, chance, min, max). */
export function lootTable(w: WorldDef, get: () => LootDef[], changed: Changed): HTMLElement {
  const box = h('div');
  const draw = () =>
    clear(
      box,
      get().length
        ? h(
            'table',
            { class: 'grid compact' },
            h('thead', null, h('tr', null, h('th', null, 'Objet'), h('th', null, 'Chance %'), h('th', null, 'Min'), h('th', null, 'Max'), h('th'))),
            h(
              'tbody',
              null,
              get().map((l) =>
                h(
                  'tr',
                  null,
                  h('td', null, selectField(null, l.item, opts.items(w), (v) => ((l.item = v), changed()))),
                  h('td', null, field(l, 'chance', { type: 'number', min: 0, max: 100 }, changed)),
                  h('td', null, field(l, 'min', { type: 'number', min: 0 }, changed)),
                  h('td', null, field(l, 'max', { type: 'number', min: 0 }, changed)),
                  h('td', null, h('button', { class: 'btn small ghost', onclick: () => (get().splice(get().indexOf(l), 1), changed(), draw()) }, '✕')),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted small' }, 'Aucun butin.'),
      w.items.length ? h('button', { class: 'btn small', onclick: () => (get().push({ item: w.items[0]!.id, chance: 50, min: 1, max: 2 }), changed(), draw()) }, '+ Butin') : null,
    );
  draw();
  return box;
}

/** « Ce que donne ce point » : objet remplacé → objet donné (bûche → bûche de chêne). */
function produceEditor(w: WorldDef, s: { produce?: Record<string, string> }, changed: Changed): HTMLElement {
  const box = h('div');
  const draw = () =>
    clear(
      box,
      Object.entries(s.produce ?? {}).map(([from, to]) =>
        h(
          'div',
          { class: 'row-fields' },
          selectField('Les travaux donnent…', from, opts.items(w), (v) => {
            const p = s.produce!;
            delete p[from];
            p[v] = to;
            changed();
            draw();
          }),
          selectField('… ici, à la place', to, opts.items(w), (v) => ((s.produce![from] = v), changed())),
          h('button', { class: 'btn small ghost', onclick: () => (delete s.produce![from], Object.keys(s.produce!).length || delete s.produce, changed(), draw()) }, '✕'),
        ),
      ),
      w.items.length ? h('button', { class: 'btn small', onclick: () => (((s.produce ??= {})[w.items[0]!.id] = w.items[0]!.id), changed(), draw()) }, '+ Objet donné ici') : null,
    );
  draw();
  return box;
}

function gatherEditor(w: WorldDef, s: { gather?: GatherDef }, changed: Changed): HTMLElement {
  const box = h('div');
  const draw = () => {
    const g = s.gather;
    clear(
      box,
      check('Récolte à la main (sans bâtiment)', !!g, (on) => (on ? (s.gather = { label: 'Récolter', durationSec: 60, cooldownSec: 900, loot: [] }) : delete s.gather, changed(), draw())),
      g
        ? h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(g, 'label', { label: 'Bouton', placeholder: 'Ramasser du bois' }, changed), field(g, 'emoji', { label: 'Emoji' }, changed), field(g, 'durationSec', { label: 'Durée (s, on attend sur place)', type: 'number', min: 0 }, changed), field(g, 'cooldownSec', { label: 'Délai avant de recommencer (s)', type: 'number', min: 0 }, changed)),
            h('div', { class: 'sup-detail-grid' }, h('div', null, h('b', null, 'Coûts'), effectsEditor(w, (g.costs ??= []), changed)), h('div', null, h('b', null, 'Gains sûrs'), effectsEditor(w, (g.actions ??= []), changed))),
            h('b', null, 'Butin (multiplié par le rendement du point)'),
            lootTable(w, () => g.loot, changed),
            h('b', null, 'Récolte possible seulement si…'),
            conditionEditor(w, undefined, g.when, (c) => (c ? (g.when = c) : delete g.when, changed())),
            field(g, 'lockedText', { label: 'Message si la condition manque' }, changed),
          )
        : null,
    );
  };
  draw();
  return box;
}

function secretEditor(w: WorldDef, m: MapDef, sec: SecretDef, changed: Changed, remove: () => void): HTMLElement {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${sec.emoji ?? '🔦'} ${sec.name}`, h('span', { class: 'muted small' }, ` · ${sec.durationSec} s${sec.reveals?.spot ? ` · révèle ${m.spots?.find((x) => x.id === sec.reveals!.spot)?.name ?? sec.reveals.spot}` : ''}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, field(sec, 'name', { label: 'Nom' }, changed), field(sec, 'emoji', { label: 'Emoji' }, changed), field(sec, 'durationSec', { label: 'Durée (s)', type: 'number', min: 0 }, changed), check('Une seule fois par joueur', !!sec.once, (v) => ((sec.once = v || undefined), changed()))),
      field(sec, 'description', { label: 'Ce que l’on voit avant d’y aller', type: 'textarea' }, changed),
      h('b', null, 'Pour s’y aventurer, il faut… (torche, recette, métier…)'),
      conditionEditor(w, undefined, sec.requires, (c) => (c ? (sec.requires = c) : delete sec.requires, changed())),
      field(sec, 'requiresText', { label: 'Message si la condition manque', placeholder: 'Il fait trop noir : il te faut une torche.' }, changed),
      h('div', { class: 'sup-detail-grid' }, h('div', null, h('b', null, 'Coûts au départ'), effectsEditor(w, (sec.costs ??= []), changed)), h('div', null, h('b', null, 'Gains sûrs'), effectsEditor(w, (sec.actions ??= []), changed))),
      h('b', null, 'Butin'),
      lootTable(w, () => (sec.loot ??= []), changed),
      h('b', null, 'Récit au retour'),
      textEditor(w, undefined, () => sec.text ?? '', (v) => ((sec.text = v || undefined), changed())),
      h(
        'div',
        { class: 'row-fields' },
        selectField('Révèle un point de collecte caché', sec.reveals?.spot ?? '', (m.spots ?? []).filter((x) => x.hidden).map((x) => ({ value: x.id, label: `${x.emoji ?? '📍'} ${x.name}` })), (v) => ((sec.reveals = { ...sec.reveals, spot: v || undefined }), changed()), { allowEmpty: 'Rien' }),
        selectField('Révèle un passage caché', sec.reveals?.passage ?? '', (m.passages ?? []).filter((x) => x.hidden).map((x) => ({ value: x.id, label: `${x.emoji ?? '🚪'} ${x.name}` })), (v) => ((sec.reveals = { ...sec.reveals, passage: v || undefined }), changed()), { allowEmpty: 'Rien' }),
      ),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer ce secret'),
    ),
  );
}

/** Ce qui est commun aux points placés à la main et à ceux des terres sauvages. */
function spotCommon(w: WorldDef, m: MapDef, s: SpotDef | WildSpotDef, changed: Changed): HTMLElement[] {
  const plans = (m.plans ?? []).map((p) => w.buildings.find((b) => b.id === p.building)).filter((b) => !!b);
  const secBox = h('div', { class: 'offers' });
  const drawSec = () =>
    clear(
      secBox,
      (s.secrets ?? []).map((sec) => secretEditor(w, m, sec, changed, () => ((s.secrets = s.secrets!.filter((x) => x !== sec)), s.secrets.length || delete s.secrets, changed(), drawSec()))),
      h('button', { class: 'btn small', onclick: () => ((s.secrets ??= []).push({ id: uniqueId('secret', (s.secrets ?? []).map((x) => x.id)), name: 'Une galerie obscure', emoji: '🔦', durationSec: 120 }), changed(), drawSec()) }, '+ Secret'),
    );
  drawSec();
  return [
    h('div', { class: 'row-fields' }, field(s, 'name', { label: 'Nom' }, changed), field(s, 'emoji', { label: 'Emoji' }, changed), field(s, 'kind', { label: 'Sorte (ex. foret-chene)' }, changed), field(s, 'rarity', { label: 'Rareté affichée' }, changed)),
    field(s, 'description', { label: 'Description', type: 'textarea' }, changed),
    h('b', null, 'Bâtiments que l’on peut bâtir ici'),
    h('div', { class: 'row-fields' }, plans.map((b) => check(`${b!.emoji ?? '🏠'} ${b!.name}${b!.repeatable ? ' (reproductible)' : ''}`, !!s.plans?.includes(b!.id), (on) => ((s.plans = on ? [...(s.plans ?? []), b!.id] : (s.plans ?? []).filter((x) => x !== b!.id)), s.plans.length || delete s.plans, changed())))),
    h('b', null, 'Ce que donne ce point (essence de bois, minerai…)'),
    produceEditor(w, s, changed),
    gatherEditor(w, s, changed),
    h('h4', null, '🔦 Secrets (investigation approfondie)'),
    secBox,
  ];
}

function spotEditor(w: WorldDef, m: MapDef, s: SpotDef, changed: Changed, remove: () => void): HTMLElement {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${s.emoji ?? '📍'} ${s.name}`, h('span', { class: 'muted small' }, ` · ${coord(s.x, s.y)}${s.yield && s.yield !== 1 ? ` · rendement ×${s.yield}` : ''}${s.hidden ? ' · caché' : ''}${s.plans?.length ? ` · ${s.plans.join(', ')}` : ''}`)),
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'row-fields' }, coordInput('Case', s, changed), field(s, 'yield', { label: 'Rendement (1 = normal, 1.25 = +25 %)', type: 'number', min: 0.1, step: 0.05 }, changed)),
      h('div', { class: 'row-fields' }, check('Caché (se découvre en fouillant sa case, ou par un secret)', !!s.hidden, (v) => ((s.hidden = v || undefined), changed())), field(s, 'chance', { label: 'Chance de découverte à chaque fouille (%)', type: 'number', min: 0, max: 100 }, changed)),
      ...spotCommon(w, m, s, changed),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer ce point'),
    ),
  );
}

function wildSpotEditor(w: WorldDef, m: MapDef, s: WildSpotDef, changed: Changed, remove: () => void): HTMLElement {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, `${s.emoji ?? '📍'} ${s.name}`, h('span', { class: 'muted small' }, ` · ${s.terrains.join(', ')} · poids ${s.weight ?? 1}${s.yieldRange ? ` · rendement ${s.yieldRange[0]}–${s.yieldRange[1]}` : ''}`)),
    h(
      'div',
      { class: 'form' },
      h('b', null, 'Sur quels terrains'),
      h('div', { class: 'row-fields' }, m.terrains.filter((t) => !t.blocked).map((t) => check(`${t.emoji} ${t.name}`, s.terrains.includes(t.id), (on) => ((s.terrains = on ? [...s.terrains, t.id] : s.terrains.filter((x) => x !== t.id)), changed())))),
      h(
        'div',
        { class: 'row-fields' },
        field(s, 'weight', { label: 'Poids (fréquence parmi les points)', type: 'number', min: 0, step: 0.1 }, changed),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Rendement minimum'), h('input', { type: 'number', step: 0.05, value: String(s.yieldRange?.[0] ?? 1), onchange: (e: Event) => ((s.yieldRange = [Number((e.target as HTMLInputElement).value) || 1, s.yieldRange?.[1] ?? 1]), changed()) })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Rendement maximum'), h('input', { type: 'number', step: 0.05, value: String(s.yieldRange?.[1] ?? 1), onchange: (e: Event) => ((s.yieldRange = [s.yieldRange?.[0] ?? 1, Number((e.target as HTMLInputElement).value) || 1]), changed()) })),
      ),
      ...spotCommon(w, m, s, changed),
      h('b', null, 'Réserve commune (tirée à la découverte ; ce qui est pris n’y est plus, les pillards en emportent)'),
      lootTable(w, () => (s.stock ??= []), changed),
      h('button', { class: 'btn small danger', onclick: remove }, 'Supprimer'),
    ),
  );
}

/** Section « Points de collecte » : placés à la main. */
export function spotsSection(w: WorldDef, m: MapDef, changed: Changed): HTMLElement {
  const box = h('div', { class: 'offers' });
  const draw = () =>
    clear(
      box,
      (m.spots ?? []).map((s) => spotEditor(w, m, s, changed, () => ((m.spots = m.spots!.filter((x) => x !== s)), m.spots.length || delete m.spots, changed(), draw()))),
      h('button', { class: 'btn small', onclick: () => ((m.spots ??= []).push({ id: uniqueId('point', (m.spots ?? []).map((x) => x.id)), name: 'Forêt de chênes', emoji: '🌳', x: m.origin.x, y: Math.max(0, m.origin.y - 2) }), changed(), draw()) }, '+ Point de collecte'),
    );
  draw();
  return box;
}

/** Section « Village et sorties ». */
export function villageSection(w: WorldDef, m: MapDef, changed: Changed): HTMLElement {
  const box = h('div');
  const draw = () =>
    clear(
      box,
      selectField('Le village (une région de la carte)', m.village ?? '', (m.zones ?? []).map((z) => ({ value: z.id, label: `${z.emoji ?? '🗺️'} ${z.name}` })), (v) => ((m.village = v || undefined), changed(), draw()), { allowEmpty: 'Pas de village', hint: 'On y circule par menus (widget « Se déplacer ») ; on en sort par ses sorties.' }),
      h('h4', null, '🚪 Sorties du village'),
      h('p', { class: 'muted small' }, 'Chaque sortie est un bâtiment placé sur une case du village : ses niveaux (page Bâtiments) en font une porte de plus en plus solide. Elle mène à une région.'),
      h(
        'div',
        { class: 'offers' },
        (m.exits ?? []).map((e) =>
          h(
            'div',
            { class: 'card' },
            h(
              'div',
              { class: 'row-fields' },
              selectField('Bâtiment de la sortie', e.building, w.buildings.map((b) => ({ value: b.id, label: `${b.emoji ?? ''} ${b.name}` })), (v) => ((e.building = v), changed())),
              selectField('Mène à la région', e.to, (m.zones ?? []).filter((z) => z.id !== m.village).map((z) => ({ value: z.id, label: `${z.emoji ?? '🗺️'} ${z.name}` })), (v) => ((e.to = v), changed())),
              field(e, 'label', { label: 'Bouton', placeholder: 'Prendre la route du Nord' }, changed),
              h('button', { class: 'btn small ghost', onclick: () => ((m.exits = m.exits!.filter((x) => x !== e)), m.exits.length || delete m.exits, changed(), draw()) }, '✕'),
            ),
          ),
        ),
      ),
      m.village && w.buildings.length && (m.zones ?? []).length > 1
        ? h('button', { class: 'btn small', onclick: () => ((m.exits ??= []).push({ id: uniqueId('sortie', (m.exits ?? []).map((x) => x.id)), building: w.buildings[0]!.id, to: m.zones!.find((z) => z.id !== m.village)!.id }), changed(), draw()) }, '+ Sortie')
        : null,
    );
  draw();
  return box;
}

/** Section « Terres sauvages » : génération du monde au-delà de la carte. */
export function wildSection(w: WorldDef, m: MapDef, changed: Changed): HTMLElement {
  const box = h('div');
  const terr = (allowEmpty: string) => [allowEmpty, m.terrains.map((t) => ({ value: t.id, label: `${t.emoji} ${t.name}` }))] as const;
  const draw = () => {
    const wd = m.wild;
    clear(
      box,
      check('Le monde continue au-delà de la carte (il se génère au fil des expéditions, puis reste tel quel pour tous)', !!wd, (on) => {
        if (on) m.wild = { radius: 150, scale: 7, biomes: [{ terrain: m.terrains.find((t) => !t.blocked)?.id ?? m.terrains[0]!.id }] } as WildDef;
        else delete m.wild;
        changed();
        draw();
      }),
      wd
        ? h(
            'div',
            { class: 'form' },
            h('div', { class: 'row-fields' }, field(wd, 'radius', { label: 'Étendue max. au-delà du bord (cases)', type: 'number', min: 5, max: 1000 }, changed), field(wd, 'scale', { label: 'Taille des grands ensembles (cases)', type: 'number', min: 2, max: 50 }, changed), field(wd, 'spotChance', { label: 'Chance qu’une case cache un point de collecte (%)', type: 'number', min: 0, max: 100 }, changed)),
            check('Montrer les terres parcourues sur la carte (sinon, les expéditions n’agrandissent pas la carte)', !!wd.showOnMap, (v) => ((wd.showOnMap = v || undefined), changed())),
            h(
              'div',
              { class: 'row-fields' },
              h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Pillards : toutes les … heures (vide = aucun)'), h('input', { type: 'number', min: 1, value: String(wd.pillage?.everyHours ?? ''), onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); if (v > 0) wd.pillage = { everyHours: v, percent: wd.pillage?.percent ?? 20 }; else delete wd.pillage; changed(); } })),
              h('label', { class: 'field' }, h('span', { class: 'field-label' }, '… ils emportent (% de ce qui reste)'), h('input', { type: 'number', min: 1, max: 100, value: String(wd.pillage?.percent ?? ''), onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); if (wd.pillage && v > 0) wd.pillage.percent = Math.min(100, v); changed(); } })),
            ),
            h(
              'div',
              { class: 'row-fields' },
              selectField('Mer', wd.sea ?? '', terr('Pas de mer')[1], (v) => ((wd.sea = v || undefined), changed()), { allowEmpty: 'Pas de mer' }),
              field(wd, 'seaLevel', { label: 'Niveau de la mer (0–1)', type: 'number', min: 0, max: 1, step: 0.01 }, changed),
              selectField('Littoral', wd.coast ?? '', terr('')[1], (v) => ((wd.coast = v || undefined), changed()), { allowEmpty: 'Aucun' }),
              selectField('Rivières', wd.river ?? '', terr('')[1], (v) => ((wd.river = v || undefined), changed()), { allowEmpty: 'Pas de rivière' }),
              field(wd, 'riverWidth', { label: 'Largeur des rivières (0–0,1)', type: 'number', min: 0, max: 0.1, step: 0.005 }, changed),
              selectField('Gués (passages sur les rivières)', wd.ford ?? '', terr('')[1], (v) => ((wd.ford = v || undefined), changed()), { allowEmpty: 'Pas de gué' }),
              field(wd, 'fordChance', { label: 'Part des tronçons de rivière avec un gué (%)', type: 'number', min: 0, max: 100 }, changed),
            ),
            h('h4', null, '🗻 Terrains selon le relief et l’humidité (le premier qui convient)'),
            h('p', { class: 'muted small' }, 'Relief et humidité vont de 0 à 1. Laisse une ligne sans limites à la fin : c’est le terrain par défaut. La tendance de chaque région (plus montagneuse, plus humide…) se règle dans les zones.'),
            h(
              'table',
              { class: 'grid compact' },
              h('thead', null, h('tr', null, h('th', null, 'Terrain'), h('th', null, 'Relief de'), h('th', null, 'à'), h('th', null, 'Humidité de'), h('th', null, 'à'), h('th'))),
              h(
                'tbody',
                null,
                wd.biomes.map((b, i) => {
                  const num = (key: 'elevation' | 'moisture', j: 0 | 1) =>
                    h('input', {
                      type: 'number',
                      min: 0,
                      max: 1,
                      step: 0.01,
                      value: b[key] ? String(b[key]![j]) : '',
                      placeholder: j ? '1' : '0',
                      onchange: (e: Event) => {
                        const v = (e.target as HTMLInputElement).value;
                        const cur = b[key] ?? [0, 1];
                        const next: [number, number] = j ? [cur[0], v === '' ? 1 : Number(v)] : [v === '' ? 0 : Number(v), cur[1]];
                        if (next[0] === 0 && next[1] === 1) delete b[key];
                        else b[key] = next;
                        changed();
                      },
                    });
                  return h(
                    'tr',
                    null,
                    h('td', null, selectField(null, b.terrain, terr('')[1], (v) => ((b.terrain = v), changed()))),
                    h('td', null, num('elevation', 0)),
                    h('td', null, num('elevation', 1)),
                    h('td', null, num('moisture', 0)),
                    h('td', null, num('moisture', 1)),
                    h('td', null, i > 0 ? h('button', { class: 'btn small ghost', onclick: () => ([wd.biomes[i - 1], wd.biomes[i]] = [wd.biomes[i]!, wd.biomes[i - 1]!], changed(), draw()) }, '↑') : null, h('button', { class: 'btn small ghost', onclick: () => (wd.biomes.splice(i, 1), changed(), draw()) }, '✕')),
                  );
                }),
              ),
            ),
            h('button', { class: 'btn small', onclick: () => (wd.biomes.push({ terrain: m.terrains[0]!.id }), changed(), draw()) }, '+ Règle de terrain'),
            h('h4', null, '📍 Points de collecte à découvrir dans les terres sauvages'),
            h(
              'div',
              { class: 'offers' },
              (wd.spots ?? []).map((s) => wildSpotEditor(w, m, s, changed, () => ((wd.spots = wd.spots!.filter((x) => x !== s)), changed(), draw()))),
              h('button', { class: 'btn small', onclick: () => ((wd.spots ??= []).push({ id: uniqueId('sauvage', (wd.spots ?? []).map((x) => x.id)), name: 'Chênaie sauvage', emoji: '🌳', terrains: [m.terrains.find((t) => !t.blocked)?.id ?? m.terrains[0]!.id], yieldRange: [0.8, 1.6] }), changed(), draw()) }, '+ Point à découvrir'),
            ),
          )
        : null,
    );
  };
  draw();
  return box;
}
