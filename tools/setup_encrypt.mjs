// Разовая настройка: заливает шифроблок токена в data.json.
// Запуск: node tools/setup_encrypt.mjs [путь к data.json]
// Токен и пароль нигде не сохраняются — только шифроблок в data.json.

import { createInterface } from 'node:readline/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encryptToken } from '../crypto.js';

const defaultPath = fileURLToPath(new URL('../data.json', import.meta.url));
const path = process.argv[2] || defaultPath;

const rl = createInterface({ input: process.stdin, output: process.stdout });

console.log(`Заливка токена записи в ${path}`);
console.log('Внимание: чистый node не отключает эхо — ввод будет виден в терминале.');
console.log('Токен и пароль никуда не сохраняются, только шифроблок AES-GCM.\n');

const token = (await rl.question('GitHub fine-grained токен: ')).trim();
if (!token) {
  console.error('Пустой токен — отмена.');
  process.exit(1);
}
const password = await rl.question('Пароль админа: ');
const password2 = await rl.question('Пароль ещё раз: ');
if (!password || password !== password2) {
  console.error('Пароли не совпадают или пустые — отмена.');
  process.exit(1);
}

const blob = await encryptToken(token, password);
const data = JSON.parse(readFileSync(path, 'utf8'));
data.secrets = data.secrets || {};
data.secrets.token = blob;
writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
rl.close();
console.log(`Готово: secrets.token записан в ${path}. Токен и пароль не сохранены.`);
