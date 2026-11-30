// Sons de la fin de la bêta (Louis, 30 novembre), mixés à l'avance :
//
// 1. finale-apocalypse : la bande jouée en même temps dans tous les lieux. Un gros grondement monte de la montagne,
//    puis le cri de la bête le coupe net. Les PNJ crient ENSUITE, chacun avec sa propre voix, un par un, puis quittent
//    le salon vocal (géré par le scénario, d'après le minutage écrit dans finale-apocalypse.json).
// 2. anselme-messe-longue-<fin> : la messe du Père Anselme (≈ 1 min), pour chacune des 4 fins :
//    chant d'entrée, son sermon (anselme-sermon) sur un fond d'orgue, sa phrase selon la fin, envoi.
//
// Usage : node scripts/content/sainte-pelle-finale.mjs   (ffmpeg requis ; à relancer si un son est remplacé)
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SONS = new URL('../../content/sainte-pelle/sons/', import.meta.url).pathname;
const RUMBLE_PEAK = 4.0; // le grondement monte pendant 4 s…
const CRY_AT = 6.5; // …gronde encore un peu, puis le cri de la bête le coupe

const tmp = mkdtempSync(join(tmpdir(), 'finale-'));
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const duration = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

const cryAt = CRY_AT;
const cry = join(tmp, 'cri.wav');
ff(['-i', join(SONS, 'monstre-cri.mp3'), '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,loudnorm=I=-12:TP=-1:LRA=11', '-ar', '48000', '-ac', '2', cry]);
const cryDur = duration(cry);
const total = cryAt + cryDur;

// Grondement : bruit brun très grave + infra-basse qui ondule ; monte, gronde sous les voix, se coupe au cri.
const rumble = join(tmp, 'grondement.wav');
ff([
  '-f', 'lavfi', '-i', `anoisesrc=color=brown:amplitude=0.9:duration=${cryAt.toFixed(2)}:seed=7`,
  '-f', 'lavfi', '-i', `sine=frequency=38:duration=${cryAt.toFixed(2)}`,
  '-f', 'lavfi', '-i', `sine=frequency=55:duration=${cryAt.toFixed(2)}`,
  '-filter_complex',
  `[0]lowpass=f=140,lowpass=f=140,volume=2.2[n];[1]volume=0.55,tremolo=f=3:d=0.6[s1];[2]volume=0.25,tremolo=f=5.5:d=0.5[s2];` +
    `[n][s1][s2]amix=inputs=3:normalize=0,` +
    // monte jusqu'au pic et y reste jusqu'au cri
    `volume='if(lt(t,${RUMBLE_PEAK}),pow(t/${RUMBLE_PEAK},1.6),1)':eval=frame,` +
    `afade=t=in:d=0.3,aformat=channel_layouts=stereo,alimiter=limit=0.8`,
  '-ar', '48000', rumble,
]);

// Mixage : grondement, puis le cri.
const out = join(SONS, 'finale-apocalypse.mp3');
ff(['-i', rumble, '-i', cry, '-filter_complex', `[1]adelay=${Math.round(cryAt * 1000)}:all=1[c];[0][c]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.95,atrim=0:${total.toFixed(2)}[out]`, '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '192k', out]);
// « cryPeak » : moment où le cri a passé son plus fort, et où les PNJ peuvent commencer à hurler.
const timeline = { duration: Number(total.toFixed(2)), cry: cryAt, cryPeak: Number((cryAt + Math.min(5, cryDur * 0.4)).toFixed(2)) };
writeFileSync(join(SONS, 'finale-apocalypse.json'), JSON.stringify(timeline, null, 2) + '\n');
console.log(timeline);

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
