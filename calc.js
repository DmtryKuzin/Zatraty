// Чистые расчёты «Затрат» — без DOM и сети; экран и тесты используют только эти функции.

export function parseAmount(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  const s = String(value).trim().replace(/\s+/g, '').replace(/,/g, '.');
  if (s === '') return 0;
  if (!/^-?\d+$/.test(s)) return null;
  return parseInt(s, 10);
}

export function parseMeter(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).trim().replace(/\s+/g, '').replace(/,/g, '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return parseFloat(s);
}

export function itemStatus(planAmount, paid) {
  const remaining = planAmount - paid;
  return { remaining, done: paid >= planAmount };
}

export function itemsTotal(items, paidMap = {}) {
  let planTotal = 0;
  let paidTotal = 0;
  for (const item of items) {
    planTotal += item.amount;
    paidTotal += paidMap[item.id] || 0;
  }
  return { planTotal, paidTotal };
}

export function electricityVnd(meterIn, meterOut, rate) {
  return Math.round((meterOut - meterIn) * rate);
}

export function monthUtilitiesVnd(month) {
  const plan = month.plan;
  // meterOut null — показание ещё не снято: итог электричества и общий итог не считаются
  const electricity = month.meterOut === null
    ? null
    : electricityVnd(month.meterIn, month.meterOut, plan.electricityRateVnd);
  const water = plan.waterPeople * plan.waterRateVnd;
  const cleaning = plan.cleaningRateVnd;
  const total = electricity === null ? null : electricity + water + cleaning;
  return { electricity, water, cleaning, total };
}

export function toRub(vnd, vndPerRub) {
  return Math.round(vnd / vndPerRub);
}

export function freeRemainder(plan) {
  return plan.income - itemsTotal(plan.items).planTotal;
}

export function nextMonthKey(key) {
  const [y, m] = key.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function newMonthFrom(prevMonth) {
  return {
    closed: false,
    plan: structuredClone(prevMonth.plan),
    meterIn: prevMonth.meterOut,
    meterOut: null,
    electricityPaidVnd: 0,
    waterPaidVnd: 0,
    cleaningPaidVnd: 0,
    vndPerRub: prevMonth.vndPerRub,
    paid: {},
  };
}

export function deleteMonth(months, key) {
  const keys = Object.keys(months).sort();
  const idx = keys.indexOf(key);
  if (idx === -1) return months;
  const prev = keys[idx - 1];
  const next = keys[idx + 1];
  const out = { ...months };
  delete out[key];
  if (prev && next) out[next] = { ...out[next], meterIn: out[prev].meterOut };
  return out;
}
