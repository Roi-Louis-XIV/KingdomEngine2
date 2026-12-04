import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, currentOffers, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, seeded } from './harness.ts';

const H = 3_600_000;

function world(): WorldDef {
  return {
    format: 'kingdom-world@1',
    id: 'test-vie',
    name: 'Test vie du Royaume',
    settings: { maxActiveJobs: 1, bag: { capacity: 60 } },
    stats: [{ id: 'ecus', name: 'Écus', kind: 'currency', initial: 0, min: 0, unit: 'écus' }],
    items: [
      { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Matériaux', baseValue: 2 },
      { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Matériaux', baseValue: 3 },
      { id: 'pain', name: 'Pain', emoji: '🍞', category: 'Nourriture', baseValue: 4 },
      { id: 'titre', name: 'Titre', category: 'Titres' },
    ],
    modifiers: [],
    jobs: [],
    variables: [],
    gazette: { hour: 20, intro: 'Bonsoir, braves gens du {date} !' },
    buildings: [
      {
        id: 'place',
        name: 'Place du village',
        emoji: '⛲',
        modules: [
          { type: 'ads', id: 'annonces', name: 'Petites annonces', currency: 'ecus', maxPerPlayer: 2, durationHours: 24, excludeCategories: ['Titres'] },
          { type: 'stalls', id: 'echoppes', name: 'Échoppes', currency: 'ecus', buildCost: {}, taxPercent: 10 },
          { type: 'lordship', id: 'seigneurie', name: 'Seigneurie', currency: 'ecus', price: 50, tax: 10, periodHours: 24, graceMissed: 1 },
        ],
        screens: [
          { id: 'annonces', name: 'Annonces', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'ads.board', ads: 'annonces' } }] },
          { id: 'echoppes', name: 'Échoppes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'stalls.market', stalls: 'echoppes' } }] },
          { id: 'manoir', name: 'Seigneurie', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'seigneurie' } }] },
        ],
        homeScreen: 'annonces',
      },
      {
        id: 'scierie',
        name: 'Scierie',
        emoji: '🪚',
        modules: [
          { type: 'inventory', id: 'reserve', name: 'Réserve', initial: { buche: 2 }, targets: { buche: 30, pierre: 5 }, max: 40 },
          { type: 'contracts', id: 'commandes', name: 'Commandes', currency: 'ecus', inventory: 'reserve', batch: 10, bonusPercent: 50, holdMinutes: 60 },
          { type: 'shop', id: 'boutique', name: 'Boutique', inventory: 'reserve', currency: 'ecus', offers: [{ id: 'b', name: 'Bûche', stockItem: 'buche', price: 10, effects: [], takeaway: { item: 'buche', surcharge: 0 } }] },
          { type: 'lordship', id: 'seigneurie', name: 'Seigneurie', currency: 'ecus', price: 40, tax: 5, sharePercent: 20 },
        ],
        screens: [
          { id: 'commandes', name: 'Commandes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'contracts.board', contracts: 'commandes' } }] },
          { id: 'manoir', name: 'Seigneurie', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'seigneurie' } }] },
        ],
        homeScreen: 'commandes',
      },
    ],
  } as WorldDef;
}

function setup() {
  const clock = new Clock();
  const engine = new Engine(world(), undefined, { now: clock.now, random: seeded() });
  return { clock, engine };
}

test('le monde de test est valide', () => {
  assert.deepEqual(validateWorld(world()).filter((i) => i.level === 'error'), []);
});

test('commandes : publiées sous la cible, acceptées, livrées en plusieurs fois, prime à la fin, réservation qui expire', () => {
  const { clock, engine } = setup();
  const events = engine.tick();
  assert.equal(events.filter((e) => e.type === 'announce').length, 0, 'les commandes automatiques ne sont pas annoncées (pas de bruit)');
  const auto = engine.contracts('scierie')[0]!.list;
  assert.deepEqual(auto.map((c) => [c.item, c.qty, c.unitPrice, c.bonus]).sort(), [['buche', 10, 3, 15], ['pierre', 5, 5, 13]].sort(), 'bûches : 30 visées, 2 en réserve → 10 (lot max) ; pierre : 5');
  engine.tick();
  assert.equal(engine.contracts('scierie')[0]!.list.length, 2, 'pas de doublon tant que la commande est ouverte');
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 6 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  assert.match(a.text, /Bûche — \*\*10\*\* à livrer · 3 écus pièce · prime 15 écus/);
  assert.deepEqual(validateRendered(a.message), []);
  const id = a.options(/Accepter une commande/).find((o) => /Bûche/.test(o.label))!.value;
  let r = engine.interact('a', a.selectId(/Accepter une commande/), [id]);
  assert.match(r.notice ?? '', /Commande acceptée : 10 × 🪵 Bûche/);
  // Bob ne peut pas la prendre.
  const b = new Player(engine, 'b', 'scierie', 'Bob');
  assert.match(b.text, /prise par Alice/);
  assert.ok(!b.options(/Accepter une commande/).some((o) => o.value === id));
  r = engine.interact('a', a.refresh().buttonId(/Livrer 6/));
  assert.match(r.notice ?? '', /Tu livres 6 × 🪵 Bûche : \+18 écus\. Encore 4 à livrer/);
  assert.equal(engine.player('a')!.stats.ecus, 18);
  assert.equal(engine.snapshot().inventories['scierie/reserve']!.buche, 8);
  // Une heure passe : la commande redevient libre, ce qui a été livré reste payé.
  clock.advance(3601);
  engine.tick();
  b.refresh();
  assert.match(b.text, /\*\*4\*\* à livrer \(6\/10\)/);
  engine.adminApply('b', undefined, [{ type: 'item.give', item: 'buche', qty: 9 }]);
  engine.interact('b', b.selectId(/Accepter une commande/), [id]);
  r = engine.interact('b', b.refresh().buttonId(/Livrer 4/));
  assert.match(r.notice ?? '', /Commande remplie ! Prime : \+15 écus/);
  assert.equal(engine.player('b')!.stats.ecus, 12 + 15);
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Bob a rempli la commande de \*\*Scierie\*\*/.test(e.text)));
  assert.match(b.refresh().text, /✅ 10 × 🪵 Bûche — Alice, Bob/);
  // La réserve (12/30) est encore sous la cible : nouvelle commande, plafonnée par ce qui manque.
  engine.tick();
  assert.ok(engine.contracts('scierie')[0]!.list.some((c) => c.item === 'buche' && c.qty === 10 && c.delivered === 0));
});

test('commandes : postées à la main par le Studio, retirées ; stock max respecté', () => {
  const { engine } = setup();
  const r = engine.adminContract('scierie', 'commandes', 'pain', 3, 7, 'Pour la fête');
  assert.match(r.summary, /commande de 3 Pain à 7 pièce/);
  assert.ok(r.events.some((e) => e.type === 'announce'));
  const open = engine.contracts('scierie')[0]!.list;
  const pain = open.find((c) => c.item === 'pain')!;
  assert.equal(pain.origin, 'studio');
  assert.equal(pain.note, 'Pour la fête');
  assert.throws(() => engine.adminContract('scierie', 'commandes', 'inconnu', 3), /Objet inconnu/);
  engine.adminContractCancel('scierie', 'commandes', pain.id);
  assert.ok(!engine.contracts('scierie')[0]!.list.some((c) => c.id === pain.id));
  // Réserve pleine (40 bûches au plus) : la livraison attend.
  engine.tick();
  engine.adminStock('scierie', 'reserve', 'buche', 38);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 5 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  const id = a.options(/Accepter une commande/).find((o) => /Bûche/.test(o.label))!.value;
  engine.interact('a', a.selectId(/Accepter une commande/), [id]);
  assert.equal(engine.snapshot().inventories['scierie/reserve']!.buche, 40);
  assert.match(engine.interact('a', a.refresh().buttonId(/Livrer/)).notice ?? '', /La réserve est pleine/);
});

test('annonces : je cherche (argent mis de côté), je vends (objets mis de côté), réponse même absent, message, expiration', () => {
  const { clock, engine } = setup();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }, { type: 'item.give', item: 'pain', qty: 5 }]);
  engine.adminApply('b', undefined, [{ type: 'stat.set', stat: 'ecus', value: 20 }, { type: 'item.give', item: 'pierre', qty: 8 }]);
  const a = new Player(engine, 'a', 'place', 'Alice');
  assert.match(a.text, /Aucune annonce pour l’instant/);
  a.click('Publier une annonce');
  // « Je cherche » : par catégorie, puis l'objet ; les titres ne s'annoncent pas.
  assert.ok(!a.options(/Catégorie/).some((o) => o.value === 'Titres'));
  a.choose(/Catégorie/, 'Matériaux');
  let r = engine.interact('a', a.selectId(/Quel objet cherches-tu/), ['pierre']);
  r = engine.interact('a', r.modal!.customId, ['10', '4', 'Pour mon mur']);
  assert.match(r.notice ?? '', /40 écus mis de côté/);
  assert.equal(engine.player('a')!.stats.ecus, 60);
  // « Je vends » 3 pains à 6.
  a.refresh().click('Publier une annonce');
  a.click('Je vends');
  r = engine.interact('a', a.selectId(/Quel objet de ton sac/), ['pain']);
  engine.interact('a', r.modal!.customId, ['3', '6', '']);
  assert.equal(engine.player('a')!.items.pain, 2);
  // Troisième annonce refusée (2 au plus).
  a.refresh().click('Publier une annonce');
  a.click('Je vends');
  r = engine.interact('a', a.selectId(/Quel objet de ton sac/), ['pain']);
  assert.match(r.notice ?? '', /déjà 2 annonces/);
  // Bob répond, Alice absente.
  engine.closeSessionsOf('a');
  const b = new Player(engine, 'b', 'place', 'Bob');
  assert.match(b.text, /🔎 \*\*Cherche\*\* 10 × 🪨 Pierre — \*\*4 écus\*\* pièce · Alice\n-# « Pour mon mur »/);
  assert.deepEqual(validateRendered(b.message), []);
  const ads = b.options(/Répondre à une annonce/);
  r = engine.interact('b', b.selectId(/Répondre à une annonce/), [ads.find((o) => /Fournir/.test(o.description ?? ''))!.value]);
  assert.match(r.modal!.fields[0]!.label, /de 1 à 8/);
  r = engine.interact('b', r.modal!.customId, ['8']);
  assert.match(r.notice ?? '', /Tu fournis 8 × 🪨 Pierre à Alice : \+32 écus/);
  assert.ok(r.events?.some((e) => e.type === 'player.dm' && e.player === 'a' && /Bob\*\* répond à ton annonce : 8 × 🪨 Pierre t’attendent/.test(e.text)));
  assert.equal(engine.player('b')!.stats.ecus, 52);
  r = engine.interact('b', b.refresh().selectId(/Répondre à une annonce/), [ads.find((o) => /Acheter/.test(o.description ?? ''))!.value]);
  r = engine.interact('b', r.modal!.customId, ['2']);
  assert.equal(engine.player('b')!.items.pain, 2);
  assert.equal(engine.player('a')!.stats.ecus, 72, 'payée tout de suite');
  // Écrire à l'auteur.
  r = engine.interact('b', b.refresh().selectId(/Écrire à l’auteur/), [ads[0]!.value]);
  r = engine.interact('b', r.modal!.customId, ['On se voit à la taverne ?']);
  assert.ok(r.events?.some((e) => e.type === 'player.dm' && e.player === 'a' && /On se voit à la taverne/.test(e.text)));
  // Expiration : l'argent restant (2 × 4) revient à Alice, le pain invendu l'attend.
  clock.advance(24 * 3600 + 1);
  const ev = engine.tick();
  assert.equal(ev.filter((e) => e.type === 'player.dm' && e.player === 'a').length, 2);
  assert.equal(engine.player('a')!.stats.ecus, 80);
  const a2 = new Player(engine, 'a', 'place', 'Alice');
  a2.click(/Mes annonces/);
  assert.match(a2.text, /8 à récupérer/);
  assert.match(a2.text, /1 à récupérer/);
  const collect = a2.options(/Récupérer dans mon sac/);
  engine.interact('a', a2.selectId(/Récupérer dans mon sac/), [collect.find((o) => /Pierre/.test(o.label))!.value]);
  assert.equal(engine.player('a')!.items.pierre, 8);
});

test('seigneurie : titre acheté au Roi, part des ventes et taxe du marché, impôt, titre perdu faute de payer', () => {
  const { clock, engine } = setup();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 45 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  a.goto('manoir');
  assert.match(a.text, /Le titre est libre/);
  assert.match(a.text, /touche \*\*20 %\*\* des ventes du lieu/);
  assert.deepEqual(validateRendered(a.message), []);
  const r = engine.interact('a', a.buttonId(/Devenir Seigneur de Scierie/));
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Alice devient \*\*Seigneur de Scierie\*\*/.test(e.text)));
  assert.equal(engine.player('a')!.stats.ecus, 5);
  assert.equal(engine.snapshot().treasury, 40);
  // Un seul titre par joueur.
  engine.adminApply('a', undefined, [{ type: 'stat.add', stat: 'ecus', amount: 100 }]);
  const ap = new Player(engine, 'a', 'place', 'Alice');
  ap.goto('manoir');
  assert.match(engine.interact('a', ap.buttonId(/Devenir/)).notice ?? '', /déjà seigneur ailleurs/);
  engine.adminApply('a', undefined, [{ type: 'stat.add', stat: 'ecus', amount: -100 }]);
  // Impôt : 5 écus prélevés à chaque période.
  clock.advance(24 * 3600);
  let ev = engine.tick();
  assert.ok(ev.some((e) => e.type === 'player.dm' && /Impôt du Roi payé pour \*\*Scierie\*\* : −5 écus/.test(e.text)));
  assert.equal(engine.player('a')!.stats.ecus, 0);
  // Bourse vide : un impayé toléré, au second le titre est perdu.
  clock.advance(24 * 3600);
  ev = engine.tick();
  assert.ok(ev.some((e) => e.type === 'player.dm' && /impayé/.test(e.text)));
  clock.advance(24 * 3600);
  ev = engine.tick();
  assert.ok(ev.some((e) => e.type === 'announce' && /Alice perd son titre de Seigneur de Scierie/.test(e.text)));
  assert.equal(engine.snapshot().lords?.scierie, undefined);
});

test('seigneurie : le seigneur de la Place touche la taxe du marché des échoppes', () => {
  const { engine } = setup();
  engine.adminApply('s', undefined, [{ type: 'stat.set', stat: 'ecus', value: 50 }]);
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'pain', qty: 5 }]);
  engine.adminApply('b', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }]);
  const s = new Player(engine, 's', 'place', 'Sire');
  s.goto('manoir');
  engine.interact('s', s.buttonId(/Devenir/));
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.goto('echoppes');
  a.click('Bâtir mon échoppe');
  engine.interact('a', a.buttonId('Construire maintenant'));
  let r = engine.interact('a', a.refresh().selectId(/Ranger un objet/), ['pain']);
  engine.interact('a', r.modal!.customId, ['5']);
  r = engine.interact('a', a.refresh().selectId(/Mettre en vente/), ['pain']);
  engine.interact('a', r.modal!.customId, ['5', '10']);
  const b = new Player(engine, 'b', 'place', 'Bob');
  b.goto('echoppes');
  r = engine.interact('b', b.selectId(/Acheter/), ['a|pain']);
  engine.interact('b', r.modal!.customId, ['5']);
  assert.equal(engine.player('a')!.stats.ecus, 45);
  assert.equal(engine.player('s')!.stats.ecus, 5, 'la taxe de 10 % (5 écus) va au seigneur');
  assert.equal(engine.snapshot().lords?.place?.earned, 5);
});

test('gazette : nouvelles et habitants à l’honneur, publiée une fois par jour à l’heure dite, rien les jours calmes', () => {
  const { clock, engine } = setup();
  // 13 h à Paris : pas encore l'heure.
  engine.tick(); // commandes automatiques → nouvelles
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 10 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  const id = a.options(/Accepter une commande/).find((o) => /Bûche/.test(o.label))!.value;
  engine.interact('a', a.selectId(/Accepter une commande/), [id]);
  engine.interact('a', a.refresh().buttonId(/Livrer 10/));
  assert.equal(engine.tick().filter((e) => e.type === 'gazette').length, 0);
  const preview = engine.gazettePreview().text;
  assert.match(preview, /# 📰 La Gazette du Royaume/);
  assert.match(preview, /Bonsoir, braves gens du lundi 9 novembre 2026 !/);
  assert.match(preview, /Alice a rempli la commande de \*\*Scierie\*\*/);
  assert.match(preview, /🔨 \*\*Bâtisseur du jour\*\* : Alice \(10 matériaux livrés aux chantiers et commandes\)/);
  assert.match(preview, /📜 \*\*Fournisseur du jour\*\* : Alice \(1 commande remplie\)/);
  // 20 h passées à Paris : l'édition sort, une seule fois.
  clock.advance(7 * 3600);
  const ev = engine.tick();
  const g = ev.find((e) => e.type === 'gazette');
  assert.ok(g && g.type === 'gazette');
  assert.equal(g.channel, 'la-gazette-du-royaume');
  assert.match(g.text, /Alice a rempli la commande/);
  assert.equal(engine.tick().filter((e) => e.type === 'gazette').length, 0);
  // Le lendemain, journée calme (aucune nouvelle, personne d'actif) : pas d'édition.
  clock.advance(24 * 3600);
  assert.equal(engine.tick().filter((e) => e.type === 'gazette').length, 0);
  // Publication à la main : même un jour calme, sans empêcher l'édition du soir.
  const now = engine.gazetteNow();
  assert.match((now[0] as { text: string }).text, /Journée calme/);
});

test('quêtes : tirage sans remise, chaque quête finit par être proposée avant qu’une autre revienne', () => {
  const w = world();
  w.quests = {
    xpStat: 'ecus',
    offers: 2,
    levels: [{ minXp: 0, name: 'Débutant', weights: [1, 1, 1] }],
    quests: Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, name: `Quête ${i}`, difficulty: 1 as const, steps: [{ id: 's', kind: 'count' as const, label: 'x', tags: ['jamais'], target: 1 }], rewards: [] })),
  } as unknown as WorldDef['quests'];
  w.buildings[0]!.screens.push({ id: 'quetes', name: 'Quêtes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'quest.board' } }] });
  w.quests!.rerollMinutes = 0;
  const engine = new Engine(w, undefined, { now: new Clock().now, random: seeded() });
  const a = new Player(engine, 'a', 'place', 'Alice');
  a.goto('quetes');
  const seen: string[] = [];
  const offers = () => currentOffers({ world: w, state: engine.snapshot(), playerId: 'a', player: engine.player('a')!, building: w.buildings[0]!, now: 0, changes: [], events: [] }).map((q) => q.id);
  for (let i = 0; i < 3; i++) {
    seen.push(...offers());
    engine.interact('a', a.refresh().buttonId(/Nouveau tirage|Autres quêtes|tirage/i));
  }
  assert.deepEqual([...new Set(seen)].sort(), ['q0', 'q1', 'q2', 'q3', 'q4', 'q5'], `les 6 quêtes en 3 tirages de 2 : ${seen.join(',')}`);
});
