// Разовая настройка: заливает шифроблок токена в data.json.
// Запуск: node tools/setup_encrypt.mjs [путь к data.json]
// Токен и пароль нигде не сохраняются — только шифроблок в data.json.
// Неинтерактивный ввод (для автопроверки): три строки на stdin — токен, пароль, пароль.

import { createInterface } from 'node:readline/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encryptToken } from '../crypto.js';

const defaultPath = fileURLToPath(new URL('../data.json', import.meta.url));
const path = process.argv[2] || defaultPath;

const isTTY = process.stdin.isTTY;
const pipedLines = isTTY ? [] : readFileSync(0, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);

async function ask(text) {
  if (isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(text);
    rl.close();
    return answer;
  }
  process.stdout.write(`${text}(из stdin)\n`);
  return pipedLines.shift() ?? '';
}

console.log(`Заливка токена записи в ${path}`);
console.log('Внимание: чистый node не отключает эхо — ввод будет виден в терминале.');
console.log('Токен и пароль никуда не сохраняются, только шифроблок AES-GCM.\n');

const token = (await ask('GitHub fine-grained токен: '));
if (!token) {
  console.error('Пустой токен — отмена.');
  process.exit(1);
}
const password = await ask('Пароль админа: ');
const password2 = await ask('Пароль ещё раз: ');
if (!password || password !== password2) {
  console.error('Пароли не совпадают или пустые — отмена.');
  process.exit(1);
}

const blob = await encryptToken(token, password);
const data = JSON.parse(readFileSync(path, 'utf8'));
data.secrets = data.secrets || {};
data.secrets.token = blob;
writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
console.log(`Готово: secrets.token записан в ${path}. Токен и пароль не сохранены.`);
