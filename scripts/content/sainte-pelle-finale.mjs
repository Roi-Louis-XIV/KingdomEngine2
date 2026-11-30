// Sons de la fin de la bêta (Louis, 30 novembre), mixés à l'avance :
//
// 1. finale-apocalypse : UNE bande jouée en même temps dans tous les lieux. Un gros grondement monte de la montagne,
//    le cri de la bête le chevauche, puis vers le milieu du cri les PNJ paniquent l'un après l'autre en se chevauchant
//    un peu (Roland d'abord). Le scénario fait partir chaque PNJ du vocal après sa phrase (finale-apocalypse.json).
// 2. anselme-messe-longue-<fin> : la messe du Père Anselme (≈ 1 min), pour chacune des 4 fins :
//    chant d'entrée, son sermon (anselme-sermon) sur un fond d'orgue, sa phrase selon la fin, envoi.
//
// Usage : node scripts/content/sainte-pelle-finale.mjs   (ffmpeg requis ; à relancer si un son est remplacé)
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SONS = new URL('../../content/sainte-pelle/sons/', import.meta.url).pathname;
const VOICES = ['roland-il-est-revenu', 'maelis-panique', 'edgar-panique', 'agathe-panique', 'wagner-panique', 'sylvain-panique', 'anselme-panique'];
const PAN = [0, -0.35, 0.35, -0.25, 0.25, -0.4, 0.4]; // voix réparties à gauche et à droite : on distingue qui parle
const RUMBLE_PEAK = 4.0; // le grondement monte pendant 4 s…
const CRY_AT = 3.5; // …le cri de la bête arrive en le chevauchant ; le grondement s'éteint sous le cri
const PANIC_IN_CRY = 0.5; // les PNJ commencent à paniquer vers le milieu du cri
const NEXT = 0.72; // la réplique suivante commence aux 72 % de la précédente (~1 s de chevauchement)

const tmp = mkdtempSync(join(tmpdir(), 'finale-'));
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const duration = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

const cryAt = CRY_AT;
const cry = join(tmp, 'cri.wav');
ff(['-i', join(SONS, 'monstre-cri.mp3'), '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,loudnorm=I=-12:TP=-1:LRA=11', '-ar', '48000', '-ac', '2', cry]);
const cryDur = duration(cry);
// Voix : silences du début et de la fin retirés, volume harmonisé, stéréo.
const voices = VOICES.map((key, i) => {
  const out = join(tmp, `${key}.wav`);
  ff(['-i', join(SONS, `${key}.mp3`), '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-15:TP=-2:LRA=11', '-ar', '48000', '-ac', '2', out]);
  return { key, file: out, dur: duration(out), pan: PAN[i] };
});
let at = cryAt + cryDur * PANIC_IN_CRY;
const panicAt = at;
for (const v of voices) {
  v.at = at;
  at += v.dur * NEXT;
}
const last = voices.at(-1);
const total = Math.max(cryAt + cryDur, last.at + last.dur) + 1;

// Grondement : bruit brun très grave + infra-basse qui ondule ; monte, gronde sous les voix, se coupe au cri.
const rumble = join(tmp, 'grondement.wav');
ff([
  '-f', 'lavfi', '-i', `anoisesrc=color=brown:amplitude=0.9:duration=${(cryAt + 4).toFixed(2)}:seed=7`,
  '-f', 'lavfi', '-i', `sine=frequency=38:duration=${(cryAt + 4).toFixed(2)}`,
  '-f', 'lavfi', '-i', `sine=frequency=55:duration=${(cryAt + 4).toFixed(2)}`,
  '-filter_complex',
  `[0]lowpass=f=140,lowpass=f=140,volume=2.2[n];[1]volume=0.55,tremolo=f=3:d=0.6[s1];[2]volume=0.25,tremolo=f=5.5:d=0.5[s2];` +
    `[n][s1][s2]amix=inputs=3:normalize=0,` +
    // monte jusqu'au pic, puis s'éteint sous le cri
    `volume='if(lt(t,${RUMBLE_PEAK}),pow(t/${RUMBLE_PEAK},1.6),1)':eval=frame,afade=t=out:st=${(cryAt + 1).toFixed(2)}:d=3,` +
    `afade=t=in:d=0.3,aformat=channel_layouts=stereo,alimiter=limit=0.8`,
  '-ar', '48000', rumble,
]);

// Mixage : grondement → le cri le chevauche → au milieu du cri, les PNJ paniquent l'un après l'autre (le cri baisse sous eux).
const inputs = [rumble, cry, ...voices.map((v) => v.file)];
const duck = (panicAt - cryAt).toFixed(2);
const filters = [
  `[1]volume='if(lt(t,${duck}),1,max(0.35,1-0.65*(t-${duck})/1.5))':eval=frame,adelay=${Math.round(cryAt * 1000)}:all=1[c]`,
  ...voices.map((v, i) => `[${i + 2}]pan=stereo|c0=${(1 - Math.max(0, v.pan)).toFixed(2)}*c0|c1=${(1 + Math.min(0, v.pan)).toFixed(2)}*c1,adelay=${Math.round(v.at * 1000)}:all=1[v${i}]`),
  `[0][c]${voices.map((_, i) => `[v${i}]`).join('')}amix=inputs=${voices.length + 2}:normalize=0:duration=longest,alimiter=limit=0.95,apad,atrim=0:${total.toFixed(2)}[out]`,
];
const out = join(SONS, 'finale-apocalypse.mp3');
ff([...inputs.flatMap((f) => ['-i', f]), '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '192k', out]);
// Minutage (le scénario s'en sert pour faire partir chaque PNJ du vocal juste après sa phrase).
const timeline = { duration: Number(total.toFixed(2)), cry: cryAt, voices: voices.map((v) => ({ key: v.key, at: Number(v.at.toFixed(2)), end: Number((v.at + v.dur).toFixed(2)) })) };
writeFileSync(join(SONS, 'finale-apocalypse.json'), JSON.stringify(timeline, null, 2) + '\n');
console.log(JSON.stringify(timeline));

// Messes (≈ 1 min) : chant d'entrée, le sermon du Père Anselme (enregistré par Louis) sur un fond d'orgue,
// sa phrase selon la fin obtenue, puis l'envoi. La durée de chaque messe est écrite dans messe.json (le scénario s'en sert).
const clean = (key, target = -18) => {
  const o = join(tmp, `${key}.wav`);
  ff(['-i', join(SONS, `${key}.mp3`), '-af', `silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,loudnorm=I=${target}:TP=-2:LRA=11`, '-ar', '48000', '-ac', '2', o]);
  return { f: o, d: duration(o) };
};
const entree = clean('eglise-musique-2', -22);
const sermon = clean('anselme-sermon', -16);
const envoi = clean('eglise-musique-1', -22);
const fondSrc = clean('eglise-musique-4', -31);
const durations = {};
for (const fin of ['triomphe', 'vide', 'parvis', 'report']) {
  const parole = clean(`anselme-messe-${fin}`, -16);
  const tSermon = entree.d - 2; // le sermon commence pendant la fin du chant d'entrée
  const tParole = tSermon + sermon.d + 0.8;
  const tEnvoi = tParole + parole.d + 0.5;
  const fondLen = tEnvoi - tSermon + 1;
  const end = tEnvoi + envoi.d;
  const o = join(SONS, `anselme-messe-longue-${fin}.mp3`);
  ff([
    '-i', entree.f, '-stream_loop', '-1', '-i', fondSrc.f, '-i', sermon.f, '-i', parole.f, '-i', envoi.f,
    '-filter_complex',
    `[0]afade=t=in:d=1.5,afade=t=out:st=${(entree.d - 2.5).toFixed(2)}:d=2.5[a];` +
      `[1]atrim=0:${fondLen.toFixed(2)},afade=t=in:d=2,afade=t=out:st=${(fondLen - 2).toFixed(2)}:d=2,adelay=${Math.round(tSermon * 1000)}:all=1[b];` +
      `[2]adelay=${Math.round(tSermon * 1000)}:all=1[c];` +
      `[3]adelay=${Math.round(tParole * 1000)}:all=1[d];` +
      `[4]afade=t=in:d=0.5,afade=t=out:st=${(envoi.d - 2.5).toFixed(2)}:d=2.5,adelay=${Math.round(tEnvoi * 1000)}:all=1[e];` +
      `[a][b][c][d][e]amix=inputs=5:normalize=0:duration=longest,alimiter=limit=0.9,atrim=0:${end.toFixed(2)}[out]`,
    '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '192k', o,
  ]);
  durations[fin] = Number(end.toFixed(1));
  console.log(`messe ${fin} : ${end.toFixed(1)} s`);
}
writeFileSync(join(SONS, 'messe.json'), JSON.stringify(durations, null, 2) + '\n');
rmSync(tmp, { recursive: true, force: true });
