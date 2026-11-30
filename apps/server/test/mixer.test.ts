/** Mixeur des Voice Workers : l'ambiance continue pendant les répliques, qui s'enchaînent sans se couper. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FRAME_BYTES, Mixer, clip, mixInto } from '../src/voice/mixer.ts';

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const hasFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('mixage : addition avec volume, écrêtage sans déborder', () => {
  const acc = new Int32Array(4);
  mixInto(acc, Int16Array.from([1000, -1000, 30000, -30000]), 1);
  mixInto(acc, Int16Array.from([500, 500, 30000, -30000]), 0.5);
  assert.deepEqual([...clip(acc)], [1250, -750, 32767, -32768]);
});

/** Un son de test : une note pure (amplitude ~0,3) de la durée voulue. */
function tone(dir: string, name: string, freq: number, seconds: number) {
  const path = join(dir, `${name}.wav`);
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`, '-y', path]);
  return path;
}
/** Énergie moyenne d'une trame (0 = silence). */
const level = (b: Buffer) => {
  const s = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
  let sum = 0;
  for (const x of s) sum += Math.abs(x);
  return sum / s.length;
};
/**
 * Attend que ffmpeg ait fini de décoder les répliques et bruitages en file (machine lente ou chargée :
 * un délai fixe ne suffit pas toujours), et l'ambiance.
 */
async function decoded(m: Mixer, timeoutMs = 10_000) {
  type T = { size: number; done: boolean };
  const t = m as unknown as { voices: T[]; effects: T[]; ambience: { track?: T }; music: { track?: T } };
  // Prêt : fini de décoder, ou au moins 0,4 s d'avance (au-delà d'une seconde, ffmpeg est mis en pause).
  const ready = (x: T) => x.done || x.size >= FRAME_BYTES * 20;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = [...t.voices, ...t.effects].every(ready) && [t.ambience.track, t.music.track].every((x) => !x || ready(x));
    if (ok) return;
    await wait(20);
  }
}
async function frames(m: Mixer, n: number) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(level(m.nextFrame()));
    if (i % 10 === 0) await wait(2); // laisse ffmpeg décoder
  }
  return out;
}

test('mixeur : ambiance en boucle + réplique par-dessus, puis la suivante, puis l’ambiance seule', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const amb = tone(dir, 'amb', 220, 0.5); // courte : prouve la boucle
  const a = tone(dir, 'a', 440, 0.4);
  const b = tone(dir, 'b', 660, 0.4);
  const m = new Mixer(FFMPEG);
  t.after(() => m.destroy());
  assert.equal(level(m.nextFrame()), 0, 'silence tant qu’il n’y a rien');
  m.setAmbience(amb, 1);
  await wait(300);
  await decoded(m);
  const ambOnly = (await frames(m, 20)).reduce((x, y) => x + y) / 20;
  assert.ok(ambOnly > 1000, `ambiance audible (${ambOnly})`);
  m.say(a, 1);
  m.say(b, 1);
  assert.ok(m.speaking);
  await decoded(m);
  const both = await frames(m, 15);
  assert.ok(both.every((x) => x > ambOnly * 1.15), 'réplique mixée par-dessus l’ambiance, sans la couper');
  // 0,4 s + 0,4 s de répliques = 40 trames : après ~60 trames, il ne reste que l'ambiance (bouclée au-delà de 0,5 s).
  await frames(m, 60);
  assert.equal(m.speaking, false, 'les deux répliques sont passées');
  const after = await frames(m, 20);
  assert.ok(after.every((x) => x > 1000 && x < ambOnly * 1.3), 'l’ambiance continue seule, en boucle');
  m.destroy();
  assert.equal(FRAME_BYTES, 3840);
});

test('mixeur sans ambiance : le flux s’arrête après la dernière réplique (le PNJ ne « parle » que quand il parle)', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const m = new Mixer(FFMPEG);
  t.after(() => m.destroy());
  m.endWhenIdle = true;
  m.say(tone(dir, 'r', 330, 0.2), 1);
  let bytes = 0;
  const ended = new Promise<void>((resolve) => m.on('end', resolve));
  m.on('data', (b: Buffer) => (bytes += b.length));
  await Promise.race([ended, wait(3000)]);
  assert.ok(m.readableEnded, 'flux terminé');
  assert.ok(bytes >= FRAME_BYTES * 8, `la réplique a été jouée (${bytes} octets)`);
});

test('mixeur : les bruitages se superposent sans attendre la réplique en cours (deux haches = deux coups)', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const m = new Mixer(FFMPEG);
  t.after(() => m.destroy());
  m.say(tone(dir, 'voix', 440, 2), 1);
  await decoded(m);
  const voice = (await frames(m, 10)).reduce((x, y) => x + y) / 10;
  m.effect(tone(dir, 'hache1', 660, 0.4), 1);
  m.effect(tone(dir, 'hache2', 880, 0.4), 1);
  await decoded(m);
  const all = (await frames(m, 10)).reduce((x, y) => x + y) / 10;
  assert.ok(all > voice * 1.4, `bruitages joués tout de suite, par-dessus la réplique (${voice} → ${all})`);
  assert.ok(m.speaking, 'la réplique continue');
  for (let i = 0; i < 9; i++) m.effect(tone(dir, `e${i}`, 300, 0.4), 1);
  assert.ok((m as any).effects.length <= 6, 'six bruitages au plus à la fois');
});

test('mixeur : ambiance en plusieurs morceaux = liste de lecture aléatoire, jamais deux fois le même de suite', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const songs = [tone(dir, 'soiree-1', 330, 0.3), tone(dir, 'soiree-2', 440, 0.3), tone(dir, 'soiree-3', 550, 0.3)];
  const m = new Mixer(FFMPEG, () => 0.4);
  t.after(() => m.destroy());
  m.setAmbience(songs, 1);
  const first = m.ambienceNow;
  assert.ok(first && songs.includes(first));
  // Même liste (dans un autre ordre) et même volume : le morceau en cours continue.
  m.setAmbience([...songs].reverse(), 1);
  assert.equal(m.ambienceNow, first);
  const played = [first];
  for (let i = 0; i < 4; i++) {
    await decoded(m);
    await frames(m, 25); // 0,5 s : le morceau de 0,3 s est fini
    m.nextFrame();
    if (m.ambienceNow !== played.at(-1)) played.push(m.ambienceNow);
  }
  assert.ok(played.length >= 3, `les morceaux s’enchaînent (${played.length})`);
  for (let i = 1; i < played.length; i++) assert.notEqual(played[i], played[i - 1], 'jamais le même deux fois de suite');
  // Un seul fichier : boucle (comme avant).
  m.setAmbience(songs[0], 1);
  assert.equal(m.ambienceNow, songs[0]);
});

test('mixeur : musique par-dessus l’ambiance (les deux jouent ensemble, la musique s’enchaîne seule)', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const calme = tone(dir, 'calme', 220, 2);
  const songs = [tone(dir, 'soiree-1', 660, 0.3), tone(dir, 'soiree-2', 880, 0.3)];
  const m = new Mixer(FFMPEG, () => 0.1);
  t.after(() => m.destroy());
  m.setAmbience(calme, 1);
  await decoded(m);
  const alone = (await frames(m, 10)).reduce((x, y) => x + y) / 10;
  m.setMusic(songs, 1);
  await decoded(m);
  const both = (await frames(m, 10)).reduce((x, y) => x + y) / 10;
  assert.ok(both > alone * 1.3, `la musique s’ajoute à l’ambiance (${alone} → ${both})`);
  assert.equal(m.ambienceNow, calme, 'l’ambiance calme continue');
  const first = m.musicNow;
  await frames(m, 20);
  m.nextFrame();
  assert.notEqual(m.musicNow, first, 'morceau suivant');
  // Fin de soirée : la musique s'arrête, l'ambiance reste.
  m.setMusic(undefined, 1);
  assert.equal(m.musicNow, undefined);
  assert.equal(m.ambienceNow, calme);
});

test('mixeur : un flux arrêté faute de son est marqué terminé (le worker en recrée un pour le son suivant)', { skip: !hasFfmpeg && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'));
  const m = new Mixer(FFMPEG);
  t.after(() => m.destroy());
  m.endWhenIdle = true;
  m.say(tone(dir, 'messe', 440, 0.2), 1);
  const ended = new Promise((r) => m.once('end', r));
  m.resume();
  await ended;
  assert.equal(m.finished, true);
});
