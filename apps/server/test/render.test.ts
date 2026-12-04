import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDiscord } from '../src/discord/render.ts';
import { Player, makeEngine } from '../../../packages/engine/test/harness.ts';

test('conversion en Components V2 (types et champs de l’API Discord)', () => {
  const { engine } = makeEngine();
  const p = new Player(engine, 'alice');
  p.click('Boissons');
  const payload = toDiscord(p.message) as any[];
  const types = new Set<number>();
  const visit = (c: any) => {
    types.add(c.type);
    (c.components ?? []).forEach(visit);
    if (c.accessory) visit(c.accessory);
  };
  payload.forEach(visit);
  for (const t of [17, 10, 1, 3, 2]) assert.ok(types.has(t), `type ${t} présent`);
  const container = payload.find((c) => c.type === 17);
  assert.equal(typeof container.accent_color, 'number');
  const selectRow = payload.find((c) => c.type === 1 && c.components[0].type === 3);
  const opt = selectRow.components[0].options[0];
  assert.ok(opt.label && opt.value);
  assert.ok(selectRow.components[0].custom_id.length <= 100);
});

test('gazette : un long texte est découpé aux sauts de ligne en messages de moins de 2000 caractères', async () => {
  const { splitMessage } = await import('../src/discord/split.ts');
  const text = Array.from({ length: 120 }, (_, i) => `- Nouvelle numéro ${i} : il s’est passé quelque chose d’intéressant sur la Place.`).join('\n');
  const parts = splitMessage(text, 1900);
  assert.ok(parts.length >= 5);
  assert.ok(parts.every((p) => p.length <= 1900));
  assert.equal(parts.join('\n'), text);
  assert.deepEqual(splitMessage('x'.repeat(3000), 1900).map((p) => p.length), [1900]);
});
