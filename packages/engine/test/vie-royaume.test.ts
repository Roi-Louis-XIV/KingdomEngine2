import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, currentOffers, validateWorld, type WorldDef } from '../src/index.ts';
import { validateRendered } from '../src/components.ts';
import { Clock, Player, loadWorld, makeEngine, seeded } from './harness.ts';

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
          { type: 'lordship', id: 'seigneurie', name: 'Propriété', currency: 'ecus', price: 40, tax: 5, supplier: { name: 'Le charretier', emoji: '🐴', inventory: 'reserve' } },
        ],
        screens: [
          { id: 'commandes', name: 'Commandes', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'contracts.board', contracts: 'commandes' } }] },
          { id: 'manoir', name: 'Seigneurie', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'seigneurie' } }] },
          { id: 'fiche', name: 'Fiche', blocks: [{ type: 'widget', widget: { kind: 'player.sheet', stats: ['ecus'] } }] },
          { id: 'biens', name: 'Mes bâtiments', blocks: [{ type: 'widget', widget: { kind: 'player.properties' } }] },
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

test('propriété : achat à la Couronne, pas à vendre tant que le propriétaire joue et paie, ventes à lui, fournisseur payé par lui', () => {
  const { clock, engine } = setup();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 200 }]);
  engine.adminApply('b', undefined, [{ type: 'stat.set', stat: 'ecus', value: 500 }, { type: 'item.give', item: 'buche', qty: 20 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  a.goto('manoir');
  assert.match(a.text, /À vendre\*\* : le Roi n’a encore vendu ce titre à personne/);
  assert.match(a.text, /touche \*\*toutes les ventes\*\* du lieu/);
  assert.deepEqual(validateRendered(a.message), []);
  const r = engine.interact('a', a.buttonId(/Acheter Scierie/));
  assert.ok(r.events?.some((e) => e.type === 'announce' && /Alice achète \*\*Scierie\*\*/.test(e.text)));
  assert.equal(engine.player('a')!.stats.ecus, 160);
  assert.equal(engine.snapshot().treasury, 40);
  assert.match(a.refresh().text, /c’est toi[\s\S]*Tout est en ordre/);
  assert.deepEqual(validateRendered(a.message), []);
  // Bob ne peut pas racheter : Alice joue et paie.
  const b = new Player(engine, 'b', 'scierie', 'Bob');
  b.goto('manoir');
  assert.match(b.text, /appartient à \*\*Alice\*\*[\s\S]*n’est pas à vendre/);
  assert.ok(!b.buttons.some((x) => /Acheter/.test(x)));
  // Le fournisseur : 5 pierres par jour, à 6 écus (valeur 3 × 2), payées par Alice.
  let x = engine.interact('a', a.refresh().selectId(/Commander au fournisseur/), ['pierre']);
  x = engine.interact('a', x.modal!.customId, ['5']);
  assert.match(x.notice ?? '', /Le charretier livrera 5 × 🪨 Pierre chaque jour, à 6 écus pièce/);
  engine.tick();
  assert.equal(engine.snapshot().inventories['scierie/reserve']!.pierre, 5);
  assert.equal(engine.player('a')!.stats.ecus, 130);
  // Commandes du lieu : c'est Alice qui paie Bob.
  const id = b.goto('commandes').options(/Accepter une commande/).find((o) => /Bûche/.test(o.label))!.value;
  engine.interact('b', b.selectId(/Accepter une commande/), [id]);
  x = engine.interact('b', b.refresh().buttonId(/Livrer 10/));
  assert.match(x.notice ?? '', /\+30 écus[\s\S]*Prime : \+15 écus/);
  assert.equal(engine.player('a')!.stats.ecus, 130 - 45);
  // La fiche du joueur montre l'état de ses bâtiments.
  a.goto('fiche');
  assert.match(a.text, /🏠 \*\*Mes bâtiments :\*\* Scierie ✅ \(\+0\/−75\)/);
  a.goto('biens');
  assert.match(a.text, /🏠 Mes bâtiments[\s\S]*Scierie\*\* — ✅ en ordre[\s\S]*−75 écus de dépenses \(paie 0, commandes 45, rachats 0, fournisseur 30\)/);
  assert.deepEqual(validateRendered(a.message), []);
  // Commandes arrêtées par le propriétaire : plus de commande automatique.
  engine.interact('a', a.goto('manoir').buttonId(/Arrêter les commandes/));
  // Une semaine sans venir (impôts payés) : à vendre, mais toujours à Alice.
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 1000 }]);
  engine.closeSessionsOf('a');
  for (let d = 0; d < 7; d++) {
    clock.advance(24 * 3600);
    engine.tick();
  }
  const ev = engine.tick();
  void ev;
  assert.ok(engine.snapshot().lords!.scierie!.forSale, 'à vendre après 7 jours');
  assert.equal(engine.snapshot().lords!.scierie!.player, 'a');
  // Bob l'achète : l'argent va à la Couronne, Alice est prévenue.
  b.goto('manoir');
  assert.match(b.text, /À vendre\*\* : Alice ne vient plus/);
  const buy = engine.interact('b', b.buttonId(/Acheter Scierie/));
  assert.ok(buy.events?.some((e) => e.type === 'player.dm' && e.player === 'a' && /Bob\*\* a acheté \*\*Scierie\*\*/.test(e.text)));
  assert.equal(engine.snapshot().lords!.scierie!.player, 'b');
  assert.ok(engine.snapshot().treasury! >= 80 + 35, 'deux ventes et les impôts');
});

test('propriété : inactif deux semaines, le bâtiment passe sous la tutelle du Roi ; impôt impayé, à vendre jusqu’au paiement', () => {
  const { clock, engine } = setup();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 1000 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  engine.interact('a', a.goto('manoir').buttonId(/Acheter/));
  engine.closeSessionsOf('a');
  const all: string[] = [];
  for (let d = 0; d < 15; d++) {
    clock.advance(24 * 3600);
    for (const e of engine.tick()) if (e.type === 'announce') all.push(e.text);
  }
  assert.ok(all.some((t) => /Scierie\*\* est à vendre : Alice ne vient plus/.test(t)));
  assert.ok(all.some((t) => /Scierie\*\* passe sous la tutelle du Roi : Alice perd son titre/.test(t)));
  assert.equal(engine.snapshot().lords?.scierie, undefined);
  assert.equal(engine.snapshot().crown?.scierie?.from, 'Alice');
  // Impôt impayé : à vendre, puis titre perdu au second.
  const { clock: c2, engine: e2 } = setup();
  e2.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 40 }]);
  const a2 = new Player(e2, 'a', 'scierie', 'Alice');
  e2.interact('a', a2.goto('manoir').buttonId(/Acheter/));
  c2.advance(24 * 3600);
  e2.interact('a', a2.refresh().buttonId(/Actualiser|Arrêter les commandes/));
  e2.tick();
  assert.equal(e2.snapshot().lords!.scierie!.missed, 1);
  assert.ok(e2.snapshot().lords!.scierie!.forSale);
  // Payer en retard retire la vente.
  e2.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 5 }]);
  e2.interact('a', a2.refresh().buttonId(/Payer l’impôt en retard/));
  assert.equal(e2.snapshot().lords!.scierie!.forSale, undefined);
});

test('propriété : la paie des cuisiniers sort de la bourse du propriétaire', () => {
  const w = loadWorld();
  const tav = w.buildings.find((b) => b.id === 'taverne')!;
  tav.modules.push({ type: 'lordship', id: 'titre', name: 'Titre', currency: 'ecus', price: 10, tax: 1 });
  const cuisine = tav.modules.find((m) => m.type === 'production' && m.id === 'cuisine')!;
  if (cuisine.type === 'production') cuisine.recipes[0]!.pay = { stat: 'ecus', amount: 7 };
  tav.screens.push({ id: 'titre', name: 'Titre', blocks: [{ type: 'notice' }, { type: 'widget', widget: { kind: 'lordship.manor', lordship: 'titre' } }] });
  const { engine, clock } = makeEngine(w);
  engine.adminApply('patron', undefined, [{ type: 'stat.set', stat: 'ecus', value: 15 }]);
  const pat = new Player(engine, 'patron', 'taverne', 'Le patron');
  engine.interact('patron', pat.goto('titre').buttonId(/Acheter/));
  const cook = new Player(engine, 'alice', 'taverne', 'Alice');
  cook.click('Devenir cuisinier').click('Accepter le métier');
  const before = engine.player('alice')!.stats.ecus ?? 0;
  cook.click('Cuisiner').choose(/recette réalisable/, 'soupe').click('Lancer la production');
  clock.advance(61);
  cook.refresh().click('Récupérer');
  assert.match(cook.text, /\+5 écus de paie\. ⚠️ Le propriétaire n’a pu te payer que 5 écus sur 7 écus/);
  assert.equal((engine.player('alice')!.stats.ecus ?? 0) - before, 5);
  assert.equal(engine.player('patron')!.stats.ecus, 0);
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

test('gazette : heure et minute de publication (19 h 30)', () => {
  const w = world();
  w.gazette = { ...w.gazette, hour: 19, minute: 30 };
  assert.deepEqual(validateWorld(w).filter((i) => i.level === 'error'), []);
  const clock = new Clock();
  const engine = new Engine(w, undefined, { now: clock.now, random: seeded() });
  engine.tick();
  // Une commande remplie : la journée n'est pas calme.
  engine.adminApply('a', undefined, [{ type: 'item.give', item: 'buche', qty: 10 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  engine.interact('a', a.selectId(/Accepter une commande/), [a.options(/Accepter une commande/).find((o) => /Bûche/.test(o.label))!.value]);
  engine.interact('a', a.refresh().buttonId(/Livrer 10/));
  assert.equal(engine.gazettePreview().minute, 30);
  // 13 h → 19 h 20 à Paris : pas encore.
  clock.advance(6 * 3600 + 20 * 60);
  assert.equal(engine.tick().filter((e) => e.type === 'gazette').length, 0);
  // 19 h 31 : l'édition sort.
  clock.advance(11 * 60);
  assert.equal(engine.tick().filter((e) => e.type === 'gazette').length, 1);
  // Une minute hors bornes est refusée.
  w.gazette.minute = 75;
  assert.ok(validateWorld(w).some((i) => i.level === 'error' && /minute/.test(i.message)));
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

test('trésor de la Couronne : distinct des bourses, le Roi y verse à un habitant depuis le Studio', () => {
  const { engine } = setup();
  engine.adminApply('a', undefined, [{ type: 'stat.set', stat: 'ecus', value: 100 }]);
  const a = new Player(engine, 'a', 'scierie', 'Alice');
  engine.interact('a', a.goto('manoir').buttonId(/Acheter/));
  assert.equal(engine.treasury(), 40);
  assert.throws(() => engine.adminTreasury('a', 'ecus', 50), /n’a que 40/);
  const r = engine.adminTreasury('a', 'ecus', 30, 'pour la fête');
  assert.match(r.summary, /Versement de 30 écus \(Trésor : 10\) : pour la fête/);
  assert.ok(r.events.some((e) => e.type === 'player.dm' && /Le Roi te verse \*\*30 écus\*\*/.test(e.text)));
  assert.equal(engine.player('a')!.stats.ecus, 90);
  assert.equal(engine.treasury(), 10);
});
