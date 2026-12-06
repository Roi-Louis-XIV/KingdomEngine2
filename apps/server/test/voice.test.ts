import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoicePool, type Presence } from '../src/voice/pool.ts';
import { desiredPresences } from '../src/voice/planner.ts';
import { makeEngine } from '../../../packages/engine/test/harness.ts';

const presence = (key: string, guildId = 'g1', ambience = 'a'): Presence => ({
  key,
  guildId,
  channelId: `vc-${key}`,
  serverId: 's',
  building: key,
  identity: { name: key },
  ambience,
  volume: 0.6,
});

function pool(n: number, guilds = ['g1']) {
  const p = new VoicePool(30_000);
  for (let i = 1; i <= n; i++) {
    const w = p.register(`w${i}`, `Voice Worker ${i}`);
    w.online = true;
    guilds.forEach((g) => w.guilds.add(g));
  }
  return p;
}

test('voix : une présence par bâtiment occupé, worker conservé tant qu’elle est souhaitée', () => {
  const p = pool(2);
  const a = p.reconcile([presence('taverne')], 0);
  assert.equal(a.assign.length, 1);
  const worker = a.assign[0]!.worker;
  const b = p.reconcile([presence('taverne'), presence('forge')], 1000);
  assert.equal(b.assign.length, 1);
  assert.notEqual(b.assign[0]!.worker, worker, 'la forge prend l’autre worker');
  const c = p.reconcile([presence('taverne'), presence('forge')], 2000);
  assert.deepEqual([c.assign, c.update, c.release], [[], [], []], 'rien ne bouge');
});

test('voix : capacité atteinte et worker non installé sur le serveur', () => {
  const p = pool(1);
  const r = p.reconcile([presence('taverne'), presence('forge')], 0);
  assert.equal(r.assign.length, 1);
  assert.match(r.unplaced[0]!.reason, /occupés/);
  const r2 = p.reconcile([presence('mine', 'g2')], 0);
  assert.match(r2.unplaced[0]!.reason, /Aucun Voice Worker/);
});

test('voix : délai de grâce avant libération, pas de doublon pendant la grâce', () => {
  const p = pool(2);
  p.reconcile([presence('taverne')], 0);
  const empty = p.reconcile([], 10_000);
  assert.equal(empty.release.length, 0, 'encore dans le délai de grâce');
  const back = p.reconcile([presence('taverne')], 15_000);
  assert.equal(back.assign.length, 0, 'le joueur revient : même worker, pas de nouvelle connexion');
  p.reconcile([], 20_000);
  const gone = p.reconcile([], 50_000);
  assert.equal(gone.release.length, 1);
});

test('voix : changement d’ambiance (Tempête) = mise à jour sans changer de worker', () => {
  const p = pool(1);
  p.reconcile([presence('taverne', 'g1', 'calme')], 0);
  const r = p.reconcile([presence('taverne', 'g1', 'tempete')], 1000);
  assert.equal(r.update.length, 1);
  assert.equal(r.update[0]!.presence.ambience, 'tempete');
});

test('voix : un worker déconnecté est libéré et la présence réattribuée', () => {
  const p = pool(2);
  const a = p.reconcile([presence('taverne')], 0);
  p.workers.get(a.assign[0]!.worker)!.online = false;
  const r = p.reconcile([presence('taverne')], 1000);
  assert.equal(r.release.length, 1);
  assert.equal(r.assign.length, 1);
  assert.notEqual(r.assign[0]!.worker, a.assign[0]!.worker);
});

test('planificateur : bâtiment occupé + audio configuré → présence avec identité du PNJ et ambiance de phase', () => {
  const { engine } = makeEngine();
  const args = { serverId: 's', guildId: 'g1', engine, channels: { taverne: { voice: 'vc1' } }, occupancy: new Map([['vc1', 2]]) };
  const [p] = desiredPresences(args);
  assert.equal(p!.identity.name, 'Edgar Brassebarbe');
  assert.equal(p!.ambience, 'taverne-calme');
  engine.setVariable('phase', 'tempete');
  assert.equal(desiredPresences(args)[0]!.ambience, 'taverne-tempete');
  assert.deepEqual(desiredPresences({ ...args, occupancy: new Map() }), [], 'salon vide : aucune présence');
});

test('personnages : un worker par PNJ présent si des joueurs sont là, le PNJ du lieu joue l’ambiance', async () => {
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const { voiceNeed } = await import('../src/voice/planner.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  assert.ok(!world.settings.voiceAlways, 'la bêta : un worker ne vient que si des joueurs sont dans le vocal');
  const engine = new Engine(world);
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  const plan = (occupied: string[]) => desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map(occupied.map((b) => [`vc-${b}`, 1])) });

  assert.deepEqual(plan([]), [], 'personne dans les vocaux : aucun worker');
  // Voix des PNJ réglées par le serveur (identiques quel que soit le bot qui reprend le personnage).
  for (const p of plan(['taverne'])) assert.ok(Math.abs(p.voiceVolume! - p.volume * world.settings.voiceVolume) < 1e-9);
  const taverne = plan(['taverne']);
  assert.deepEqual(taverne.map((p) => [p.identity.name, p.holder, p.ambience]), [['Edgar Brassebarbe', true, 'taverne-calme']]);
  assert.equal(taverne[0]!.welcome, 'edgar-bienvenue');
  // Le pont n'a pas de personnage : le worker prend le nom du lieu et joue l'ambiance.
  assert.deepEqual(plan(['pont']).map((p) => [p.identity.name, p.holder, p.ambience]), [['Vieux pont de Valbrume', true, 'pont-calme']]);
  assert.equal(voiceNeed(engine, channels), 8, 'tous les vocaux occupés : 7 personnages + le pont');

  // Messe : tous les PNJ rejoignent l'église (un par un) ; on les voit dans son salon vocal, Anselme garde l'ambiance.
  engine.setVariable('t', 170);
  engine.setVariable('arrivees', 6);
  const messe = plan(['eglise', 'taverne']);
  const eglise = messe.filter((p) => p.building === 'eglise');
  assert.equal(eglise.length, 7, 'les 7 PNJ à l’église');
  assert.deepEqual(eglise.filter((p) => p.holder).map((p) => p.identity.name), ['Père Anselme']);
  assert.ok(eglise.filter((p) => !p.holder).every((p) => p.ambience === undefined), 'les invités ne jouent pas l’ambiance');
  assert.deepEqual(messe.filter((p) => p.building === 'taverne').map((p) => [p.identity.name, p.holder]), [['À la Gueuse Cocue', true]], 'Edgar parti : la taverne garde son ambiance, au nom du lieu');
  assert.equal(new Set(messe.map((p) => p.key)).size, messe.length, 'une présence par personnage');
});

test('personnages : un PNJ qui se déplace garde son worker, qui change de salon', async () => {
  const p = pool(2);
  const base = { guildId: 'g1', serverId: 's', building: 'forge', identity: { name: 'Wagner' }, volume: 0.6 };
  const a = p.reconcile([{ ...base, key: 's:pnj:wagner', channelId: 'vc-forge', character: 'wagner', holder: true, ambience: 'forge-calme' }], 0);
  const worker = a.assign[0]!.worker;
  const b = p.reconcile([{ ...base, key: 's:pnj:wagner', channelId: 'vc-eglise', building: 'eglise', character: 'wagner', holder: false }], 1000);
  assert.deepEqual(b.update.map((u) => [u.worker, u.presence.channelId]), [[worker, 'vc-eglise']], 'même worker, nouveau salon');
  assert.equal(b.assign.length, 0);
});

test('personnages : le PNJ du lieu revient, la présence au nom du lieu part tout de suite (pas de double ambiance)', () => {
  const p = pool(2);
  const base = { guildId: 'g1', serverId: 's', channelId: 'vc-taverne', building: 'taverne', volume: 0.6, holder: true, ambience: 'taverne-calme' };
  p.reconcile([{ ...base, key: 's:lieu:taverne', identity: { name: 'À la Gueuse Cocue' } }], 0);
  const back = p.reconcile([{ ...base, key: 's:pnj:edgar', character: 'edgar', identity: { name: 'Edgar Brassebarbe' } }], 1000);
  assert.deepEqual(back.release.map((r) => r.presenceKey), ['s:lieu:taverne']);
  assert.equal(back.assign.length, 1);
});

test('ancien format (sans liste de personnages) : le PNJ de chaque bâtiment avec audio', () => {
  const { engine } = makeEngine();
  assert.ok(!engine.world.characters);
  const [p] = desiredPresences({ serverId: 's', guildId: 'g1', engine, channels: { taverne: { voice: 'vc1' } }, occupancy: new Map([['vc1', 1]]) });
  assert.equal(p!.identity.name, 'Edgar Brassebarbe');
  assert.equal(p!.holder, true);
  assert.equal(p!.character, 'npc:taverne');
});

test('finale : silence après le cri, chaque PNJ s’en va sans délai après avoir hurlé, puis musique d’attente et message en boucle', async () => {
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const { departedKeys } = await import('../src/voice/planner.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(world);
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  const plan = (occupied: string[]) => desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map(occupied.map((b) => [`vc-${b}`, 1])) });
  engine.setVariable('t', 172);
  engine.setVariable('arrivees', 6);
  engine.setVariable('acte', 'apocalypse');
  engine.setVariable('apocalypse', 'cri');
  assert.ok(plan(['eglise', 'mine']).every((p) => p.ambience === undefined), 'silence total');
  engine.setVariable('apocalypse', 'panique');
  engine.setVariable('fuite', 1);
  assert.deepEqual([...departedKeys(engine, 's')], ['s:pnj:roland'], 'Roland est parti après sa phrase');
  assert.equal(plan(['eglise']).length, 6, 'les 6 autres PNJ restent pour hurler');
  // Le pool libère Roland tout de suite (pas de délai de grâce).
  const p = pool(1);
  const base = { guildId: 'g1', serverId: 's', channelId: 'vc-eglise', building: 'eglise', identity: { name: 'Roland' }, volume: 0.6, character: 'roland' };
  p.reconcile([{ ...base, key: 's:pnj:roland' }], 0);
  assert.equal(p.reconcile([], 1000, departedKeys(engine, 's')).release.length, 1);
  // Attente : plus aucun PNJ ; un worker au nom du lieu là où il y a des joueurs, musique + message toutes les 20 s.
  engine.setVariable('apocalypse', 'attente');
  engine.setVariable('monde', 'ferme');
  const attente = plan(['eglise', 'mine']);
  assert.deepEqual(attente.map((x) => [x.identity.name, x.ambience, x.message?.sound, x.message?.every]), [
    ['Mine de Roland', 'fin-attente', 'fin-rejoindre-aide', 20],
    ['Église de la Sainte Pelle', 'fin-attente', 'fin-rejoindre-aide', 20],
  ]);
  assert.deepEqual(plan([]), [], 'personne : personne');
});

test('répliques de vie : selon le moment du scénario, seulement avec des joueurs, jamais pendant la finale', async () => {
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(world);
  const at = (t: number) => (engine.setVariable('t', t), engine.chatterFor('edgar')!.sounds);
  assert.ok(at(10).includes('edgar-vie-4') && !at(10).includes('edgar-vie-6'), 'veille : la fête, pas la tempête');
  assert.ok(at(90).includes('edgar-vie-6') && !at(90).includes('edgar-vie-4'), 'tempête');
  assert.ok(at(90).includes('edgar-vie-1'), 'les répliques « tout le temps » restent');
  assert.equal(engine.chatterFor('edgar')!.every, 75);
  engine.setVariable('acte', 'apocalypse');
  assert.equal(engine.chatterFor('edgar'), undefined, 'silence pendant la finale');
  engine.setVariable('acte', 'veille');
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  engine.setVariable('t', 20);
  const [edgar] = desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map([['vc-taverne', 2]]) });
  assert.ok(edgar!.chatter!.sounds.length >= 4);
  world.settings.voiceAlways = true;
  const always = new Engine(world);
  always.setVariable('t', 20);
  const vide = desiredPresences({ serverId: 's', guildId: 'g1', engine: always, channels, occupancy: new Map() });
  assert.ok(vide.length && vide.every((p) => p.chatter === undefined), 'salon vide : personne ne bavarde');
});

test('connexion vocale ratée : explication en français (droits, DAVE, délai)', async () => {
  const { joinFailure } = await import('../src/voice/diagnostics.ts');
  const perms = (...ok: bigint[]) => ({ has: (p: bigint) => ok.includes(p) });
  const VIEW = 1n << 10n, CONNECT = 1n << 20n, SPEAK = 1n << 21n;
  assert.match(joinFailure(undefined, perms()), /Ne voit pas le salon vocal.*Voix KingdomEngine/);
  assert.match(joinFailure(undefined, perms(VIEW)), /se connecter/);
  assert.match(joinFailure(undefined, perms(VIEW, CONNECT)), /parler/);
  assert.match(joinFailure(4017, perms(VIEW, CONNECT, SPEAK)), /DAVE/);
  assert.match(joinFailure(undefined, null), /impossible en 20 s :/);
  assert.match(joinFailure(4000, perms(VIEW, CONNECT, SPEAK)), /code Discord 4000/);
});

test('variantes de sons : une prise au hasard, jamais la même deux fois de suite', async () => {
  const { VariantPicker, variantsOf, isProvided } = await import('../src/voice/variants.ts');
  const lib = ['foret-hache-1', 'foret-hache-2', 'foret-hache-3', 'foret-hache-10', 'foret-hachette', 'mine-pioche', 'agathe-vie-1'];
  assert.deepEqual(variantsOf('foret-hache', lib), ['foret-hache-1', 'foret-hache-2', 'foret-hache-3', 'foret-hache-10']);
  assert.ok(isProvided('foret-hache', new Set(lib)) && isProvided('mine-pioche', new Set(lib)) && !isProvided('ferme-faux', new Set(lib)));
  const p = new VariantPicker(() => 0);
  assert.equal(p.pick('mine-pioche', lib), 'mine-pioche', 'la clé exacte passe avant les variantes');
  assert.equal(p.pick('agathe-vie-1', lib), 'agathe-vie-1');
  const seq = Array.from({ length: 6 }, () => p.pick('foret-hache', lib));
  for (let i = 1; i < seq.length; i++) assert.notEqual(seq[i], seq[i - 1], `pas deux fois de suite : ${seq}`);
  assert.equal(new VariantPicker().pick('ferme-faux', lib), undefined);
  const one = new VariantPicker();
  assert.equal(one.pick('x', ['x-1']), 'x-1');
  assert.equal(one.pick('x', ['x-1']), 'x-1', 'une seule prise : on la rejoue');
});

test('voix : le personnage salue quand le premier joueur entre, pas à chaque arrivée', async () => {
  const { desiredPresences } = await import('../src/voice/planner.ts');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const { readFileSync } = await import('node:fs');
  const w = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(w);
  const channels = Object.fromEntries(w.buildings.map((b: any) => [b.id, { voice: `v-${b.id}` }]));
  const at = (n: number) => desiredPresences({ serverId: 's', guildId: 'g', engine, channels, occupancy: new Map([['v-mine', n]]) });
  const roland = at(1).find((p) => p.building === 'mine' && p.holder)!;
  assert.equal(roland.character, 'roland');
  assert.equal(roland.greet, true, 'salon occupé : il salue');
  assert.equal(roland.welcome, 'roland-accueil');
  // Un deuxième joueur : la présence ne change pas, donc pas de nouveau salut.
  assert.deepEqual(at(2).find((p) => p.building === 'mine' && p.holder), roland);
  for (const b of ['place', 'mine', 'forge', 'foret', 'ferme', 'eglise', 'taverne']) assert.ok(w.buildings.find((x: any) => x.id === b).audio?.welcome, `accueil à ${b}`);
});

test('voix : en soirée, la taverne garde son ambiance calme et joue la musique de soirée par-dessus', async () => {
  const { desiredPresences } = await import('../src/voice/planner.ts');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const { readFileSync } = await import('node:fs');
  const w = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(w);
  const channels = Object.fromEntries(w.buildings.map((b: any) => [b.id, { voice: `v-${b.id}` }]));
  const taverne = () => desiredPresences({ serverId: 's', guildId: 'g', engine, channels, occupancy: new Map([['v-taverne', 1]]) }).find((p) => p.building === 'taverne' && p.holder)!;
  assert.equal(taverne().ambience, 'taverne-calme');
  assert.equal(taverne().music, undefined, 'en temps normal : pas de musique (facultative)');
  engine.adminApply('x', undefined, [{ type: 'variable.set', variable: 'soiree', value: 'oui' }]);
  assert.equal(taverne().ambience, 'taverne-calme');
  assert.equal(taverne().music, 'taverne-soiree');
  // Incendie à la forge : le feu, et sa musique par-dessus.
  const forge = () => desiredPresences({ serverId: 's', guildId: 'g', engine, channels, occupancy: new Map([['v-forge', 1]]) }).find((p) => p.building === 'forge' && p.holder)!;
  assert.equal(forge().music, undefined);
  engine.adminApply('x', undefined, [{ type: 'variable.set', variable: 'urgence', value: 'incendie' }]);
  assert.equal(forge().ambience, 'forge-incendie');
  assert.equal(forge().music, 'forge-incendie-musique');
  // Veille de fête sur la place : l'ambiance de fête et ses musiques par-dessus.
  engine.adminApply('x', undefined, [{ type: 'variable.set', variable: 'acte', value: 'veille' }]);
  const place = desiredPresences({ serverId: 's', guildId: 'g', engine, channels, occupancy: new Map([['v-place', 1]]) }).find((p) => p.building === 'place' && p.holder)!;
  assert.equal(place.ambience, 'place-fete');
  assert.equal(place.music, 'place-fete-musique');
  // Tempête : pas de musique.
  engine.adminApply('x', undefined, [{ type: 'variable.set', variable: 't', value: 90 }]);
  const storm = desiredPresences({ serverId: 's', guildId: 'g', engine, channels, occupancy: new Map([['v-ferme', 1]]) }).find((p) => p.building === 'ferme' && p.holder)!;
  assert.equal(storm.ambience, 'ferme-tempete');
  assert.equal(storm.music, undefined);
});

test('salut : seulement à la première venue d’un joueur dans un lieu, et jamais quand le monde est fermé', async () => {
  const { firstVisit } = await import('../src/voice/planner.ts');
  const greeted = new Map<string, Set<string>>();
  assert.equal(firstVisit(greeted, 's:taverne', ['alice']), true, 'première venue d’Alice');
  assert.equal(firstVisit(greeted, 's:taverne', ['alice']), false, 'elle revient : pas de salut');
  assert.equal(firstVisit(greeted, 's:taverne', ['alice', 'bob']), true, 'Bob vient pour la première fois');
  assert.equal(firstVisit(greeted, 's:forge', ['alice']), true, 'autre lieu, première venue');
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(world);
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  const plan = () => desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map([['vc-mine', 1]]) });
  assert.equal(plan()[0]!.greet, true);
  engine.setVariable('acte', 'apocalypse');
  engine.setVariable('apocalypse', 'attente');
  engine.setVariable('monde', 'ferme');
  assert.equal(plan()[0]!.greet, false, 'fin de la bêta : juste la musique et le message');
});

test('répliques du scénario : redites quand des joueurs sont là, pendant leur fenêtre ; personne : elles attendent', async () => {
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/sainte-pelle/world.json', import.meta.url), 'utf8'));
  let now = 1_000_000;
  const engine = new Engine(world, undefined, { now: () => now });
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  const plan = (occupied: string[]) => desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map(occupied.map((b) => [`vc-${b}`, 1])) });
  engine.eventControl('scenario', 'start');
  const ouverture = engine.lineFor('maelis');
  assert.equal(ouverture?.sound, 'maelis-ouverture');
  assert.equal(ouverture?.every, 150);
  assert.equal(plan([]).length, 0, 'personne : la réplique attend');
  const maelis = plan(['place'])[0]!;
  assert.equal(maelis.line?.sound, 'maelis-ouverture', 'un joueur arrive : elle est dite (et redite toutes les 2 min 30)');
  now += 9 * 60_000;
  assert.equal(plan(['place'])[0]!.line, undefined, 'après 8 min, c’est fini');
});

test('Royaume : Maëlis sur la Place, ambiances calmes de la bêta partout, bien plus douces, voix inchangées', async () => {
  const { readFileSync } = await import('node:fs');
  const { Engine } = await import('../../../packages/engine/src/index.ts');
  const world = JSON.parse(readFileSync(new URL('../../../content/royaume-exploration/world.json', import.meta.url), 'utf8'));
  const engine = new Engine(world);
  const channels = Object.fromEntries(world.buildings.map((b: { id: string }) => [b.id, { voice: `vc-${b.id}` }]));
  const plan = (occupied: string[]) => desiredPresences({ serverId: 's', guildId: 'g1', engine, channels, occupancy: new Map(occupied.map((b) => [`vc-${b}`, 1])) });
  const place = plan(['place']);
  assert.deepEqual(place.map((p) => [p.identity.name, p.holder, p.ambience, p.welcome]), [['Maëlis', true, 'place-calme', 'maelis-accueil']]);
  // Ambiance à 0,5 × 0,09 (9 % de la bêta) ; voix à 0,5 × 0,6 (pas baissées avec les ambiances).
  assert.ok(Math.abs(place[0]!.volume - 0.045) < 1e-9, `volume ${place[0]!.volume}`);
  assert.ok(Math.abs(place[0]!.voiceVolume! - 0.3) < 1e-9);
  // Un point d'arrivée de région, sans personnage : le lieu joue l'ambiance de son genre.
  assert.deepEqual(plan(['camp-oree']).map((p) => [p.identity.name, p.ambience]), [['Le camp de l’orée', 'foret-calme']]);
  assert.deepEqual(plan(['ponton']).map((p) => p.ambience), ['pont-calme']);
});
