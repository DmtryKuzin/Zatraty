import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

import { encryptToken, decryptToken } from '../crypto.js';

test('roundtrip: шифрую токен паролем — расшифровывается тем же паролем', async () => {
  const blob = await encryptToken('github_pat_XYZ', 'пароль-фраза');
  assert.equal(await decryptToken(blob, 'пароль-фраза'), 'github_pat_XYZ');
});

test('неверный пароль — decryptToken отклоняется', async () => {
  const blob = await encryptToken('github_pat_XYZ', 'пароль-фраза');
  await assert.rejects(decryptToken(blob, 'другой пароль'), Error);
});

test('blob: валидный base64, ≥ 28 байт (16 соль + 12 IV), соль случайная', async () => {
  const b1 = await encryptToken('tok', 'pw');
  const b2 = await encryptToken('tok', 'pw');
  assert.notEqual(b1, b2);
  const bytes = Buffer.from(b1, 'base64');
  assert.ok(bytes.length >= 28, `blob too short: ${bytes.length}`);
  assert.notDeepEqual(bytes.subarray(0, 16), Buffer.from(b2, 'base64').subarray(0, 16));
});
