import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parseAmount, parseMeter, itemStatus, itemsTotal, electricityVnd,
  monthUtilitiesVnd, toRub, freeRemainder, nextMonthKey,
  newMonthFrom, deleteMonth,
} from '../calc.js';

const data = JSON.parse(readFileSync(new URL('../data.json', import.meta.url), 'utf8'));
const months = data.months;

test('electricityVnd: числа из Excel, дробные показания гасятся round', () => {
  assert.equal(electricityVnd(21478.4, 21687, 4000), 834400);
  assert.equal(electricityVnd(21687, 21865, 4000), 712000);
  assert.equal(electricityVnd(21865, 22022, 4000), 628000);
});

test('сид: коммуналка месяцев и конвертация в рубли', () => {
  assert.equal(monthUtilitiesVnd(months['2026-10']).total, 1284400);
  assert.equal(toRub(1284400, 300), 4281);
  assert.equal(monthUtilitiesVnd(months['2026-11']).total, 1162000);
  assert.equal(toRub(1162000, 302), 3848);
  assert.equal(monthUtilitiesVnd(months['2026-12']).total, 1078000);
  assert.equal(toRub(1078000, 300), 3593);
});

test('сид: структура данных из спеки', () => {
  assert.equal(data.settings.items.length, 12);
  assert.equal(data.currentMonth, '2026-12');
  // token: '' до настройки или base64-шифроблок после setup-скрипта — в любом случае строка
  assert.equal(typeof data.secrets.token, 'string');
  assert.equal(months['2026-10'].closed, true);
  assert.equal(months['2026-11'].closed, true);
  assert.equal(months['2026-12'].closed, false);
  const plan = months['2026-10'].plan;
  assert.equal(itemsTotal(plan.items, months['2026-10'].paid).planTotal, 255400);
  assert.equal(freeRemainder(plan), 44600);
});

test('itemStatus: осталось, ровно, переплата', () => {
  assert.deepEqual(itemStatus(13000, 5000), { remaining: 8000, done: false });
  assert.deepEqual(itemStatus(60000, 60000), { remaining: 0, done: true });
  assert.deepEqual(itemStatus(10000, 12000), { remaining: -2000, done: true });
});

test('parseAmount: пробелы ок, пустота 0, мусор и дробные — null', () => {
  assert.equal(parseAmount(''), 0);
  assert.equal(parseAmount(' 12 000'), 12000);
  assert.equal(parseAmount('12,5'), null);
  assert.equal(parseAmount('abc'), null);
});

test('nextMonthKey: переход через год', () => {
  assert.equal(nextMonthKey('2026-12'), '2027-01');
});

test('parseMeter: дробные показания счётчика', () => {
  assert.equal(parseMeter('22022'), 22022);
  assert.equal(parseMeter('21865,4'), 21865.4);
  assert.equal(parseMeter('21 865,4'), 21865.4);
  assert.equal(parseMeter('abc'), null);
  assert.equal(parseMeter(''), null);
});

test('newMonthFrom: снапшот и цепочка счётчика', () => {
  const dec = months['2026-12'];
  const jan = newMonthFrom(dec);
  assert.equal(jan.meterIn, dec.meterOut);
  assert.equal(jan.meterOut, null);
  assert.equal(jan.closed, false);
  assert.deepEqual(jan.plan, dec.plan);
  assert.deepEqual(jan.paid, {});
  assert.equal(jan.vndPerRub, dec.vndPerRub);
  assert.equal(jan.electricityPaidVnd, 0);
  assert.equal(jan.waterPaidVnd, 0);
  assert.equal(jan.cleaningPaidVnd, 0);
  jan.plan.items[0].amount = 999999;
  assert.equal(dec.plan.items[0].amount !== 999999, true);
});

test('deleteMonth: сшивка цепочки при удалении из середины', () => {
  const m = {
    '2026-10': { meterOut: 100 },
    '2026-11': { meterIn: 100, meterOut: 200 },
    '2026-12': { meterIn: 200, meterOut: 300 },
  };
  const after = deleteMonth(m, '2026-11');
  assert.equal(after['2026-11'], undefined);
  assert.equal(after['2026-12'].meterIn, 100);
  assert.equal(after['2026-12'].meterOut, 300);
});

test('monthUtilitiesVnd: показание не снято (meterOut null) — итог не считается', () => {
  const month = {
    meterIn: 22022,
    meterOut: null,
    plan: {
      electricityRateVnd: 4000,
      waterPeople: 3,
      waterRateVnd: 100000,
      cleaningRateVnd: 150000,
    },
  };
  const u = monthUtilitiesVnd(month);
  assert.equal(u.electricity, null);
  assert.equal(u.total, null);
  assert.equal(u.water, 300000);
  assert.equal(u.cleaning, 150000);
});
