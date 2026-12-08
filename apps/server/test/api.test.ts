import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';

const root = new URL('../../../', import.meta.url).pathname;
let tmp: string;
let app: ReturnType<typeof createApp>;
let base: string;

/** Client HTTP avec cookie de session, comme le Studio. */
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'x-kingdom': '1' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, data: data as any };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.call('POST', p, b ?? {}, h);
  put = (p: string, b?: unknown) => this.call('PUT', p, b ?? {});
  del = (p: string, b?: unknown) => this.call('DELETE', p, b ?? {});
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kingdom-'));
  app = createApp({ dbPath: join(tmp, 'k.db'), contentDir: join(root, 'content'), audioDir: join(tmp, 'audio'), allowRegistration: false, appDir: root, dataDir: tmp });
  const srv = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
});
after(() => {
  app.close();
  rmSync(tmp, { recursive: true, force: true });
});

const admin = new Client();
const louis = new Client();
const intrus = new Client();
let serverId = '';

test('premier lancement : le premier compte devient administrateur, puis les inscriptions se ferment', async () => {
  assert.equal((await admin.get('/api/session')).data.firstRun, true);
  const r = await admin.post('/api/auth/register', { username: 'roi', password: 'motdepasse-solide' });
  assert.equal(r.status, 200);
  assert.equal(r.data.account.platformRole, 'platform_admin');
  assert.match(admin.cookie, /^kingdom_session=/);
  const closed = await intrus.post('/api/auth/register', { username: 'pirate', password: 'motdepasse-solide' });
  assert.equal(closed.status, 403);
});

test('sécurité : écriture sans en-tête Studio refusée, mauvais mot de passe refusé', async () => {
  const r = await fetch(base + '/api/auth/login', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 403);
  assert.equal((await intrus.post('/api/auth/login', { username: 'roi', password: 'faux-mot-de-passe' })).status, 401);
  assert.equal((await intrus.get('/api/servers/x/overview')).status, 401);
});

test('comptes : l’admin crée un compte, qui se connecte', async () => {
  assert.equal((await admin.post('/api/admin/accounts', { username: 'louis', password: 'motdepasse-louis' })).status, 200);
  assert.equal((await louis.post('/api/auth/login', { username: 'louis', password: 'motdepasse-louis', remember: true })).status, 200);
  assert.equal((await louis.get('/api/admin/overview')).status, 403, 'pas d’accès à l’administration');
  await intrus.post('/api/admin/accounts', {});
  assert.equal((await admin.post('/api/admin/accounts', { username: 'mallory', password: 'motdepasse-mallory' })).status, 200);
  assert.equal((await intrus.post('/api/auth/login', { username: 'mallory', password: 'motdepasse-mallory' })).status, 200);
});

test('serveurs : création depuis un modèle, unicité Discord, isolation entre comptes', async () => {
  const t = await louis.get('/api/templates');
  assert.ok(t.data.some((x: any) => x.id === 'le-royaume'));
  const r = await louis.post('/api/servers', { name: 'Le Royaume de Louis', guildId: '123456789012345678', template: 'le-royaume' });
  assert.equal(r.status, 200);
  serverId = r.data.id;
  assert.equal(serverId, 'le-royaume-de-louis');
  const dup = await intrus.post('/api/servers', { name: 'Copie', guildId: '123456789012345678', template: 'vierge' });
  assert.equal(dup.status, 409);
  assert.equal((await intrus.get(`/api/servers/${serverId}/overview`)).status, 404, 'invisible pour un autre compte');
  const session = await louis.get('/api/session');
  assert.deepEqual(session.data.servers.map((s: any) => [s.id, s.role]), [[serverId, 'owner']]);
});

test('supervision : vue d’ensemble avec bâtiments, réserves, alertes et variables', async () => {
  const o = await louis.get(`/api/servers/${serverId}/overview`);
  assert.equal(o.status, 200);
  assert.equal(o.data.counts.buildings, 2);
  assert.equal(o.data.buildings[0].name, 'À la Gueuse Cocue');
  assert.ok(o.data.alerts.some((a: any) => /rupture/.test(a.text)));
  assert.deepEqual(o.data.variables.map((v: any) => [v.id, v.value]), [['phase', 'calme'], ['meteo', 'soleil'], ['soiree', 'non']]);
});

test('jeu → supervision : un joueur agit sur Discord, la fiche et l’activité le montrent', async () => {
  const rt = app.runtimes;
  const { sessionId, view } = rt.open(serverId, { id: '42', name: 'Perceval' }, 'taverne');
  const find = (label: string) => JSON.stringify(view.message).match(new RegExp(`"label":"${label}","style":"\\w+","customId":"([^"]+)"`))![1]!;
  assert.ok(sessionId);
  const res = rt.interact(serverId, { id: '42', name: 'Perceval' }, find('Devenir cuisinier'), []);
  const accept = JSON.stringify(res.message).match(/"label":"Accepter le métier","style":"\w+","customId":"([^"]+)"/)![1]!;
  rt.interact(serverId, { id: '42', name: 'Perceval' }, accept, []);
  const players = await louis.get(`/api/servers/${serverId}/players`);
  assert.deepEqual(players.data.map((p: any) => [p.name, p.activeJobs]), [['Perceval', ['cuisinier']]]);
  const act = await louis.get(`/api/servers/${serverId}/activity`);
  assert.match(act.data[0].text, /Bienvenue aux fourneaux/);
  assert.equal(act.data[0].playerName, 'Perceval');
});

test('interventions : actions auditées, atomiques, droits gestionnaire requis', async () => {
  const r = await louis.post(`/api/servers/${serverId}/players/42/actions`, {
    actions: [
      { type: 'stat.add', stat: 'ecus', amount: 50 },
      { type: 'job.setLevel', job: 'cuisinier', level: 3 },
    ],
    reason: 'compensation',
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.state.stats.ecus, 150);
  assert.equal(r.data.state.jobs.cuisinier.level, 3);
  const bad = await louis.post(`/api/servers/${serverId}/players/42/actions`, {
    actions: [
      { type: 'stat.add', stat: 'ecus', amount: 10 },
      { type: 'item.take', item: 'vin', qty: 99 },
    ],
  });
  assert.equal(bad.status, 400);
  const p = await louis.get(`/api/servers/${serverId}/players/42`);
  assert.equal(p.data.state.stats.ecus, 150, 'rien n’a été appliqué');
  const forbidden = await louis.post(`/api/servers/${serverId}/players/42/actions`, { actions: [{ type: 'variable.set', variable: 'phase', value: 'tempete' }] });
  assert.equal(forbidden.status, 400);
  const audit = await louis.get(`/api/servers/${serverId}/audit`);
  assert.match(audit.data[0].summary, /Perceval : ecus \+50, cuisinier niveau 3 \(compensation\)/);
});

test('supervision : tableau de tous les joueurs (lieu, métier, quêtes, objectifs collectifs)', async () => {
  const r = await louis.get(`/api/servers/${serverId}/supervision`);
  assert.equal(r.status, 200);
  const p = r.data.players.find((x: any) => x.id === '42');
  assert.equal(p.name, 'Perceval');
  assert.equal(p.building, 'À la Gueuse Cocue');
  assert.equal(p.jobs[0].name.length > 0, true);
  assert.ok(Array.isArray(p.questsDone));
  assert.ok(Array.isArray(r.data.objectives));
  assert.ok(r.data.objectives.every((o: any) => typeof o.open === 'boolean'));
  const q = await louis.post(`/api/servers/${serverId}/players/42/quest`, { cmd: 'complete' });
  assert.equal(q.status, 400, 'pas de quête en cours');
  const bad = await louis.post(`/api/servers/${serverId}/players/42/quest`, { cmd: 'supprimer' });
  assert.equal(bad.status, 400);
});

test('réserves : le gestionnaire remet du stock dans un bâtiment (audité)', async () => {
  const o = await louis.get(`/api/servers/${serverId}/overview`);
  const b = o.data.buildings.find((x: any) => x.stocks.length);
  const inv = b.stocks[0];
  const it = inv.items[0];
  const r = await louis.post(`/api/servers/${serverId}/buildings/${b.id}/stock`, { inventory: inv.id, item: it.item, qty: 7 });
  assert.equal(r.status, 200);
  const after = (await louis.get(`/api/servers/${serverId}/overview`)).data.buildings.find((x: any) => x.id === b.id).stocks[0].items.find((x: any) => x.item === it.item);
  assert.equal(after.qty, it.qty + 7);
  const back = await louis.post(`/api/servers/${serverId}/buildings/${b.id}/stock`, { inventory: inv.id, item: it.item, qty: -7 });
  assert.equal(back.status, 200);
  assert.equal((await louis.post(`/api/servers/${serverId}/buildings/${b.id}/stock`, { inventory: 'nope', item: it.item, qty: 1 })).status, 400);
  const audit = await louis.get(`/api/servers/${serverId}/audit`);
  assert.ok(audit.data.some((a: any) => a.action === 'stock.intervention' || /réserve/.test(a.summary)));
  // Ce qui manque pour revenir au stock de départ : retirer 3 d'un objet du stock de départ le fait apparaître.
  const withInitial = o.data.buildings.flatMap((x: any) => x.stocks.map((st: any) => ({ b: x, st }))).find((x: any) => x.st.items.some((i: any) => i.qty >= 3) && x.st.missing);
  const full = withInitial.st.items.find((i: any) => i.qty >= 3 && !withInitial.st.missing.some((m: any) => m.item === i.item));
  if (full) {
    await louis.post(`/api/servers/${serverId}/buildings/${withInitial.b.id}/stock`, { inventory: withInitial.st.id, item: full.item, qty: -3 });
    const st2 = (await louis.get(`/api/servers/${serverId}/overview`)).data.buildings.find((x: any) => x.id === withInitial.b.id).stocks.find((x: any) => x.id === withInitial.st.id);
    const miss = st2.missing.find((m: any) => m.item === full.item);
    assert.ok(!miss || miss.qty === 3, 'il manque 3 pour revenir au stock de départ (si l’objet est dans le stock de départ)');
  }
});

test('variables : changer la phase du scénario depuis le Studio', async () => {
  assert.equal((await louis.post(`/api/servers/${serverId}/variables`, { variable: 'phase', value: 'tempete' })).status, 200);
  assert.equal(app.runtimes.engine(serverId)!.variables.phase, 'tempete');
  assert.equal((await louis.post(`/api/servers/${serverId}/variables`, { variable: 'phase', value: 'apocalypse' })).status, 400);
});

test('contenu : brouillon, conflit 409, validation 422, publication à chaud sans perte de progression', async () => {
  const d = await louis.get(`/api/servers/${serverId}/content/draft`);
  assert.equal(d.data.revision, 0);
  const world = d.data.world;
  world.buildings[0].name = 'À la Gueuse Cocue (rénovée)';
  const s1 = await louis.put(`/api/servers/${serverId}/content/draft`, { world, revision: 0 });
  assert.equal(s1.data.revision, 1);
  const conflict = await louis.put(`/api/servers/${serverId}/content/draft`, { world, revision: 0 });
  assert.equal(conflict.status, 409);

  const broken = structuredClone(world);
  broken.buildings[0].homeScreen = 'inexistant';
  await louis.put(`/api/servers/${serverId}/content/draft`, { world: broken, revision: 1 });
  const refused = await louis.post(`/api/servers/${serverId}/content/publish`, { revision: 2 });
  assert.equal(refused.status, 422);
  assert.match(refused.data.issues[0].message, /écran inconnu/);

  await louis.put(`/api/servers/${serverId}/content/draft`, { world, revision: 2 });
  const pub = await louis.post(`/api/servers/${serverId}/content/publish`, { revision: 3, note: 'Rénovation' });
  assert.equal(pub.status, 200);
  assert.equal(pub.data.version, 2);
  const engine = app.runtimes.engine(serverId)!;
  assert.equal(engine.world.buildings[0]!.name, 'À la Gueuse Cocue (rénovée)');
  assert.equal(engine.player('42')!.jobs.cuisinier!.level, 3, 'progression conservée');
  assert.equal(engine.variables.phase, 'tempete');
  const versions = await louis.get(`/api/servers/${serverId}/content`);
  assert.deepEqual(versions.data.versions.map((v: any) => v.status), ['published', 'archived']);
});

test('droits : un éditeur publie mais n’intervient pas sur les joueurs', async () => {
  assert.equal((await louis.put(`/api/servers/${serverId}/members`, { username: 'mallory', role: 'editor' })).status, 200);
  assert.equal((await intrus.get(`/api/servers/${serverId}/overview`)).status, 200);
  const r = await intrus.post(`/api/servers/${serverId}/players/42/actions`, { actions: [{ type: 'stat.add', stat: 'ecus', amount: 1000 }] });
  assert.equal(r.status, 403);
  const lastOwner = await louis.put(`/api/servers/${serverId}/members`, { username: 'louis', role: 'viewer' });
  assert.equal(lastOwner.status, 400, 'il reste toujours un propriétaire');
});

test('médiathèque : import, lecture, sons manquants signalés', async () => {
  const bytes = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  const up = await louis.post(`/api/servers/${serverId}/audio?name=Taverne%20calme&kind=ambience&key=taverne-calme`, bytes, { 'content-type': 'audio/mpeg' });
  assert.equal(up.status, 200);
  assert.equal(up.data.key, 'taverne-calme');
  const list = await louis.get(`/api/servers/${serverId}/audio`);
  assert.deepEqual(list.data.sounds.map((s: any) => s.key), ['taverne-calme']);
  assert.ok(list.data.missing.includes('taverne-tempete'));
  assert.ok(list.data.missing.includes('chope-servie'));
  assert.ok(!list.data.missing.includes('taverne-calme'));
  const file = await louis.get(`/api/servers/${serverId}/audio/taverne-calme/file`);
  assert.equal(file.status, 200);
  assert.equal((file.data as ArrayBuffer).byteLength, bytes.length);
  const bad = await louis.post(`/api/servers/${serverId}/audio?name=x`, bytes, { 'content-type': 'image/png' });
  assert.equal(bad.status, 415);
});

test('carte : monde « Royaume — exploration », état en direct, interventions du Studio', async () => {
  const s = await louis.post('/api/servers', { name: 'Royaume test', template: 'royaume-exploration' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const id = s.data.id;
  const d = await louis.get(`/api/servers/${id}/content/draft`);
  assert.ok(d.data.world.map, 'le modèle a sa carte');
  assert.equal(d.data.issues.filter((i: any) => i.level === 'error').length, 0);
  const m = await louis.get(`/api/servers/${id}/map`);
  assert.equal(m.status, 200);
  assert.equal(m.data.map.width, 21);
  assert.deepEqual(m.data.book, []);
  assert.deepEqual([m.data.instances, m.data.spots, m.data.wild], [{}, {}, {}], 'refonte du monde : instances, découvertes, terres sauvages');
  // Révéler des cases à un joueur, puis refuser une intervention inconnue ou un chantier absent.
  const rev = await louis.post(`/api/servers/${id}/map/intervention`, { kind: 'reveal', player: '42', x: 10, y: 9, radius: 1 });
  assert.equal(rev.status, 200);
  assert.match(rev.data.summary, /case\(s\) révélée/);
  const after = await louis.get(`/api/servers/${id}/map`);
  assert.ok(after.data.players.find((p: any) => p.id === '42').seen.includes('10,9'));
  assert.equal((await louis.post(`/api/servers/${id}/map/intervention`, { kind: 'finish', x: 0, y: 0 })).status, 400);
  assert.equal((await louis.post(`/api/servers/${id}/map/intervention`, { kind: 'nimporte' })).status, 400);
  assert.notEqual((await intrus.post(`/api/servers/${id}/map/intervention`, { kind: 'reveal', player: '42', x: 10, y: 9 })).status, 200);
  // Secours : replacer un joueur (dans la Région Ouest), case infranchissable refusée, réservé aux gestionnaires.
  const placed = await louis.post(`/api/servers/${id}/players/42/place`, { x: 3, y: 8 });
  assert.equal(placed.status, 200);
  assert.match(placed.data.summary, /La Région Ouest/);
  assert.equal((await louis.get(`/api/servers/${id}/map`)).data.players.find((p: any) => p.id === '42').pos, '3,8');
  assert.equal((await louis.post(`/api/servers/${id}/players/42/place`, { x: 6, y: 10 })).status, 400);
  assert.notEqual((await intrus.post(`/api/servers/${id}/players/42/place`, { x: 3, y: 8 })).status, 200);
  // Réinitialiser le jeu : phrase de confirmation exigée, réservé aux gestionnaires ; le joueur revient à la Place.
  assert.equal((await louis.post(`/api/servers/${id}/reset`, { confirm: 'oui' })).status, 400);
  assert.notEqual((await intrus.post(`/api/servers/${id}/reset`, { confirm: 'RÉINITIALISER' })).status, 200);
  const reset = await louis.post(`/api/servers/${id}/reset`, { confirm: 'RÉINITIALISER' });
  assert.equal(reset.status, 200);
  assert.match(reset.data.summary, /Jeu réinitialisé/);
  assert.equal((await louis.get(`/api/servers/${id}/map`)).data.players.find((p: any) => p.id === '42').pos, null);
  // Sans bot connecté : le bilan Discord le dit, la resynchronisation échoue proprement.
  const diag = await louis.get(`/api/servers/${id}/discord/diagnose`);
  assert.equal(diag.status, 200);
  assert.equal(diag.data.checks[0].level, 'error');
  assert.equal((await louis.post(`/api/servers/${id}/players/42/resync`, {})).status, 502);
});

test('modèle : reprendre la dernière version d’un modèle en brouillon, progression et ancienne version conservées', async () => {
  const s = await louis.post('/api/servers', { name: 'Valbrume', template: 'vierge' });
  const id = s.data.id;
  assert.notEqual((await intrus.post(`/api/servers/${id}/content/from-template`, { template: 'sainte-pelle' })).status, 200, 'réservé aux éditeurs du serveur');
  const r = await louis.post(`/api/servers/${id}/content/from-template`, { template: 'sainte-pelle' });
  assert.equal(r.status, 200);
  const d = await louis.get(`/api/servers/${id}/content/draft`);
  assert.equal(d.data.world.id, id, 'le monde garde l’identifiant du serveur');
  assert.equal(d.data.world.name, 'Valbrume', 'et son nom');
  assert.equal(d.data.world.buildings.length, 8, 'les lieux du modèle sont là');
  assert.equal(d.data.issues.filter((i: any) => i.level === 'error').length, 0);
  const pub = await louis.post(`/api/servers/${id}/content/publish`, { revision: d.data.revision, note: 'Modèle à jour' });
  assert.equal(pub.status, 200);
  // Sons fournis avec le modèle : arrivés avec « Reprendre le modèle », typés, jamais remplacés.
  assert.ok(r.data.sounds >= 47, 'les sons fournis arrivent avec le modèle');
  const audio = await louis.get(`/api/servers/${id}/audio`);
  const edgar = audio.data.sounds.find((a: any) => a.key === 'edgar-vie-1');
  assert.equal(edgar.kind, 'voice');
  assert.ok(!audio.data.missing.includes('edgar-vie-1'));
  assert.ok(audio.data.missing.includes('taverne-des'), 'les sons pas encore enregistrés restent à faire');
  assert.deepEqual(audio.data.bundled, []);
  const f = await louis.get(`/api/servers/${id}/audio/roland-il-est-revenu/file`);
  assert.equal(f.status, 200);
  assert.equal((await louis.post(`/api/servers/${id}/audio/from-template`, {})).data.imported, 0, 'rien en double');
  // Un son supprimé redevient « fourni » et se réimporte d'un clic, sans toucher aux autres.
  await louis.del(`/api/servers/${id}/audio/wagner-vie-3`);
  assert.deepEqual((await louis.get(`/api/servers/${id}/audio`)).data.bundled, ['wagner-vie-3']);
  assert.deepEqual((await louis.post(`/api/servers/${id}/audio/from-template`, {})).data.keys, ['wagner-vie-3']);
  // Un son retravaillé dans le modèle : signalé, puis mis à jour d'un clic (les autres ne bougent pas).
  assert.deepEqual((await louis.get(`/api/servers/${id}/audio`)).data.outdated, []);
  const stored = (await louis.get(`/api/servers/${id}/audio`)).data.sounds.find((a: any) => a.key === 'edgar-vie-1');
  writeFileSync(join(tmp, 'audio', id, 'edgar-vie-1.mp3'), 'ancienne version');
  assert.deepEqual((await louis.get(`/api/servers/${id}/audio`)).data.outdated, ['edgar-vie-1']);
  assert.notEqual((await intrus.post(`/api/servers/${id}/audio/update-from-template`, {})).status, 200);
  assert.deepEqual((await louis.post(`/api/servers/${id}/audio/update-from-template`, {})).data.keys, ['edgar-vie-1']);
  const after = await louis.get(`/api/servers/${id}/audio`);
  assert.deepEqual(after.data.outdated, []);
  // « Reprendre la dernière version du modèle » remet aussi les sons retravaillés à jour (on ne peut plus l'oublier).
  writeFileSync(join(tmp, 'audio', id, 'edgar-vie-1.mp3'), 'ancienne version');
  const again = await louis.post(`/api/servers/${id}/content/from-template`, { template: 'sainte-pelle' });
  assert.equal(again.data.soundsUpdated, 1);
  assert.deepEqual((await louis.get(`/api/servers/${id}/audio`)).data.outdated, []);
  assert.equal(after.data.sounds.find((a: any) => a.key === 'edgar-vie-1').size, stored.size);
  const versions = await louis.get(`/api/servers/${id}/content`);
  assert.deepEqual(versions.data.versions.map((v: any) => v.status), ['draft', 'published', 'archived'], 'l’ancienne version reste restaurable');
  assert.equal((await louis.post(`/api/servers/${id}/content/from-template`, { template: '../etc' })).status, 400);
  await louis.del(`/api/servers/${id}`, { confirm: 'Valbrume' });
});

test('suppression d’un serveur : confirmation par le nom', async () => {
  const s = await louis.post('/api/servers', { name: 'Brouillon', template: 'vierge' });
  assert.equal((await louis.del(`/api/servers/${s.data.id}`, { confirm: 'brouillon' })).status, 400);
  assert.equal((await louis.del(`/api/servers/${s.data.id}`, { confirm: 'Brouillon' })).status, 200);
  assert.equal((await louis.get(`/api/servers/${s.data.id}`)).status, 404);
});

test('déconnexion', async () => {
  await louis.post('/api/auth/logout');
  assert.equal((await louis.get(`/api/servers/${serverId}/overview`)).status, 401);
});

test('en direct : météo et événements pilotés depuis le Studio, avec audit et droits', async () => {
  const admin2 = new Client();
  await admin2.post('/api/auth/login', { username: 'roi', password: 'motdepasse-solide' });
  const s = await admin2.post('/api/servers', { name: 'Monde en direct', template: 'le-royaume' });
  const id = s.data.id;
  app.runtimes.tickAll();
  const live = await admin2.get(`/api/servers/${id}/live`);
  assert.ok(live.data.weather, 'la météo tourne');
  assert.deepEqual(live.data.events.map((e: any) => [e.id, e.status]), [['tempete', 'idle'], ['soiree', 'idle']]);
  assert.ok(live.data.events[1].nextRunAt > Date.now(), 'la soirée est programmée');

  let r = await admin2.post(`/api/servers/${id}/events/tempete/start`);
  assert.equal(r.status, 200);
  assert.equal(r.data.events[0].status, 'running');
  assert.equal(app.runtimes.engine(id)!.variables.phase, 'tempete');
  r = await admin2.post(`/api/servers/${id}/events/tempete/pause`);
  assert.equal(r.data.events[0].status, 'paused');
  r = await admin2.post(`/api/servers/${id}/events/tempete/start`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /déjà en cours/);
  r = await admin2.post(`/api/servers/${id}/events/tempete/resume`);
  r = await admin2.post(`/api/servers/${id}/events/tempete/restart`);
  assert.equal(r.data.events[0].runs, 2);
  r = await admin2.post(`/api/servers/${id}/events/tempete/stop`);
  assert.equal(r.data.events[0].status, 'finished');
  r = await admin2.post(`/api/servers/${id}/events/soiree/auto`, { enabled: false });
  assert.equal(r.data.events[1].nextRunAt, null);

  r = await admin2.post(`/api/servers/${id}/weather`, { value: 'brouillard', minutes: 20, auto: false });
  assert.equal(r.data.weather.value, 'brouillard');
  assert.equal(r.data.weather.auto, false);

  const live2 = await admin2.get(`/api/servers/${id}/live`);
  assert.ok(live2.data.announcements.some((a: any) => /Tempête de la Sainte Pelle\*\* s’abat/.test(a.text)));
  const audit = await admin2.get(`/api/servers/${id}/audit`);
  assert.ok(audit.data.some((a: any) => a.summary === 'Événement « La Tempête de la Sainte Pelle » mis en pause'));
  assert.ok(audit.data.some((a: any) => a.summary === 'Météo imposée : brouillard pour 20 min'));

  // Un éditeur ne pilote pas le direct.
  await admin2.put(`/api/servers/${id}/members`, { username: 'mallory', role: 'editor' });
  assert.equal((await intrus.post(`/api/servers/${id}/events/tempete/start`)).status, 403);
  assert.equal((await intrus.get(`/api/servers/${id}/live`)).status, 200);
});

test('la variable de météo modifiée depuis la vue d’ensemble passe par le système météo', async () => {
  const c = new Client();
  await c.post('/api/auth/login', { username: 'roi', password: 'motdepasse-solide' });
  const id = 'monde-en-direct';
  await c.post(`/api/servers/${id}/variables`, { variable: 'meteo', value: 'pluie' });
  const live = await c.get(`/api/servers/${id}/live`);
  assert.equal(live.data.weather.value, 'pluie');
  assert.ok(live.data.weather.until > Date.now());
});

test('serveur Discord déjà relié : on peut le reprendre, et supprimer un monde le libère', async () => {
  const guild = '998877665544332211';
  const first = await admin.post('/api/servers', { name: 'Premier monde', guildId: guild, template: 'sainte-pelle' });
  assert.equal(first.status, 200);
  // Recréer avec le même serveur Discord : refus qui nomme le monde, reprise proposée.
  const again = await admin.post('/api/servers', { name: 'Bêta', guildId: guild, template: 'sainte-pelle' });
  assert.equal(again.status, 409);
  assert.equal(again.data.canTakeOver, true);
  assert.equal(again.data.holder.name, 'Premier monde');
  const taken = await admin.post('/api/servers', { name: 'Bêta', guildId: guild, template: 'sainte-pelle', takeOver: true });
  assert.equal(taken.status, 200);
  assert.equal(taken.data.guildId, guild);
  assert.equal((await admin.get(`/api/servers/${first.data.id}`)).data.guildId, null);
  // Supprimer le monde libère le serveur Discord tout de suite.
  assert.equal((await admin.del(`/api/servers/${taken.data.id}`, { confirm: 'Bêta' })).status, 200);
  const fresh = await admin.post('/api/servers', { name: 'Bêta', guildId: guild, template: 'sainte-pelle' });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.guildId, guild);
  // Un autre compte ne peut pas reprendre le serveur d'un monde qui n'est pas le sien.
  await admin.post('/api/admin/accounts', { username: 'voisin', password: 'motdepasse-voisin' });
  const voisin = new Client();
  assert.equal((await voisin.post('/api/auth/login', { username: 'voisin', password: 'motdepasse-voisin' })).status, 200);
  const other = await voisin.post('/api/servers', { name: 'Intrus', guildId: guild, template: 'vierge', takeOver: true });
  assert.equal(other.status, 409);
  assert.equal(other.data.canTakeOver, undefined);
});

test('serveur : version et mise à jour demandée depuis le Studio (administration seulement)', async () => {
  assert.notEqual((await louis.get('/api/system')).status, 200);
  const st = await admin.get('/api/system');
  assert.equal(st.status, 200);
  assert.equal(typeof st.data.version, 'string');
  if (st.data.git) assert.match(st.data.commit ?? '', /^[0-9a-f]{7,}$/);
  assert.equal(st.data.requested, undefined);
  assert.notEqual((await louis.post('/api/system/update', {})).status, 200);
  const r = await admin.post('/api/system/update', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.requested.by.length > 0, true);
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(join(tmp, '.maj-demandee'), 'utf8'), /"at":\d+/);
  // L'état écrit par le minuteur du serveur est relu tel quel.
  writeFileSync(join(tmp, '.maj-auto-etat'), 'À jour (abc1234).\n');
  assert.equal((await admin.get('/api/system')).data.auto.message, 'À jour (abc1234).');
});

test('vie du Royaume : commandes postées et retirées à la main, seigneur, gazette (aperçu et publication)', async () => {
  const admin2 = new Client();
  await admin2.post('/api/auth/login', { username: 'roi', password: 'motdepasse-solide' });
  const id = (await admin2.post('/api/servers', { name: 'Royaume vivant', template: 'royaume-exploration' })).data.id;
  app.runtimes.tickAll();
  // Commandes automatiques de la Place, visibles dans la vue d'ensemble.
  let o = await admin2.get(`/api/servers/${id}/overview`);
  const place = o.data.buildings.find((b: any) => b.id === 'place');
  const board = place.contracts.find((c: any) => c.module === 'commandes');
  assert.ok(board.list.length > 0);
  assert.ok(board.list[0].itemName);
  const r = await admin2.post(`/api/servers/${id}/buildings/place/contracts`, { module: 'commandes', item: 'pain', qty: 5, unitPrice: '9', note: 'Pour la fête' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.summary, /commande de 5 Pain à 9 pièce/);
  o = await admin2.get(`/api/servers/${id}/overview`);
  const c = o.data.buildings.find((b: any) => b.id === 'place').contracts.find((x: any) => x.module === 'commandes').list.find((x: any) => x.item === 'pain');
  assert.equal(c.origin, 'studio');
  assert.equal((await admin2.del(`/api/servers/${id}/buildings/place/contracts/commandes/${c.id}`)).status, 200);
  assert.equal((await admin2.post(`/api/servers/${id}/buildings/place/contracts`, { module: 'commandes', item: 'pain', qty: 0 })).status, 400);
  assert.equal((await admin2.del(`/api/servers/${id}/buildings/place/lord`)).status, 400, 'pas de seigneur');
  // Gazette : aperçu, publication immédiate, journal.
  const g = await admin2.get(`/api/servers/${id}/gazette`);
  assert.equal(g.data.enabled, true);
  assert.equal(g.data.hour, 19);
  assert.equal(g.data.minute, 30);
  assert.match(g.data.text, /La Gazette du Royaume/);
  const p = await admin2.post(`/api/servers/${id}/gazette/publish`, {});
  assert.equal(p.data.summary, 'Gazette publiée.');
  const act = await admin2.get(`/api/servers/${id}/activity`);
  assert.ok(act.data.some((x: any) => /gazette du jour est publiée/.test(x.text)));
  assert.notEqual((await intrus.post(`/api/servers/${id}/gazette/publish`, {})).status, 200);
  // Trésor de la Couronne : 5 000 au lancement ; versement à un inconnu refusé ; frappe avec le métal du coffre.
  o = await admin2.get(`/api/servers/${id}/overview`);
  assert.equal(o.data.treasury.amount, 5000);
  assert.equal(o.data.treasury.currency, 'ecus');
  assert.equal((await admin2.post(`/api/servers/${id}/treasury`, { player: 'inconnu', stat: 'ecus', amount: 10 })).status, 400);
  const mint = await admin2.post(`/api/servers/${id}/economy/mint`, { amount: 120 });
  assert.equal(mint.status, 200, JSON.stringify(mint.data));
  assert.match(mint.data.summary, /Frappe de 120 pièces/);
  const eco = await admin2.get(`/api/servers/${id}/economy`);
  assert.equal(eco.data.treasury, 5120);
  assert.equal(eco.data.unit, 'écus');
  assert.equal(eco.data.days.at(-1).crownIn['frappe royale'], 120);
  assert.equal((await admin2.post(`/api/servers/${id}/economy/break`, {})).status, 200);
  assert.equal((await admin2.post(`/api/servers/${id}/economy/mint`, { amount: 60 })).status, 400, 'presse cassée');
  assert.notEqual((await intrus.post(`/api/servers/${id}/economy/mint`, { amount: 60 })).status, 200);
  // La Couronne : désigner le Roi, promulguer un décret.
  let cr = await admin2.get(`/api/servers/${id}/crown`);
  assert.equal(cr.data.king, null);
  assert.ok(cr.data.domains.some((d: any) => d.id === 'taverne' && d.status === 'a-batir'));
  assert.ok(cr.data.domains.some((d: any) => d.id === 'place' && d.status === 'couronne'));
  assert.equal((await admin2.post(`/api/servers/${id}/crown/king`, { player: '123456789012345678', name: 'Louis XIV' })).status, 200);
  const dec = await admin2.post(`/api/servers/${id}/crown/decree`, { key: 'wealthPercent', value: 3 });
  assert.equal(dec.status, 200, JSON.stringify(dec.data));
  assert.match(dec.data.summary, /Décret royal de Sa Majesté Louis XIV : l’impôt sur la fortune passe à 3 %/);
  assert.equal((await admin2.post(`/api/servers/${id}/crown/decree`, { key: 'wealthPercent', value: 99 })).status, 400);
  cr = await admin2.get(`/api/servers/${id}/crown`);
  assert.equal(cr.data.king.name, 'Louis XIV');
  assert.equal(cr.data.rates.find((r: any) => r.key === 'wealthPercent').value, 3);
  assert.notEqual((await intrus.post(`/api/servers/${id}/crown/king`, { player: '1' })).status, 200);
  assert.notEqual((await intrus.post(`/api/servers/${id}/treasury`, { player: '42', stat: 'ecus', amount: 10 })).status, 200);
});

test('carte du Studio et du téléphone : les expéditions n’agrandissent pas la carte (sauf réglage « montrer les terres parcourues »)', async () => {
  const { mapBounds } = await import('../../studio/src/mapview.ts');
  const m = { width: 21, height: 21, wild: { enabled: true } } as never as Parameters<typeof mapBounds>[0];
  const live = { map: m, wild: { '10,-5': 'foret' }, players: [{ id: 'a', name: 'A', pos: '10,-5' }] } as never as Parameters<typeof mapBounds>[1];
  assert.deepEqual(mapBounds(m, live), { x0: 0, y0: 0, x1: 20, y1: 20 });
  (m as { wild: { showOnMap?: boolean } }).wild.showOnMap = true;
  assert.equal(mapBounds(m, live).y0, -6);
});
