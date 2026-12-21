// «Затраты» — рендер и состояние. Расчёты только из calc.js, хранение через transport (api.js).

import {
  parseAmount, parseMeter, itemStatus, itemsTotal, electricityVnd,
  monthUtilitiesVnd, toRub, freeRemainder,
} from './calc.js';
import { decryptToken } from './crypto.js';
import { getRepoFile, putRepoFile, DEFAULT_CFG } from './api.js';

export const state = {
  data: null,
  role: null, // 'guest' | 'admin'
  token: null,
  currentMonthKey: null,
  transport: null, // {get, put}; по умолчанию GitHub, в e2e — stub
  sha: null,
  buffer: null, // правки текущего месяца до «Сохранить»
};

const MONTH_NAMES = ['ЯНВАРЬ', 'ФЕВРАЛЬ', 'МАРТ', 'АПРЕЛЬ', 'МАЙ', 'ИЮНЬ',
  'ИЮЛЬ', 'АВГУСТ', 'СЕНТЯБРЬ', 'ОКТЯБРЬ', 'НОЯБРЬ', 'ДЕКАБРЬ'];
const MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const PASSWORD_KEY = 'zatraty_admin_password';

const nf = new Intl.NumberFormat('ru-RU');
const fmtRub = (n) => `${nf.format(n)} ₽`;
const fmtVnd = (n) => `${nf.format(n)} ₫`;

const monthTitle = (key) => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
};
const monthShort = (key) => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTH_SHORT[m - 1]} ${y}`;
};

const monthKeys = () => Object.keys(state.data.months).sort();
const isAdmin = () => state.role === 'admin';
const editable = (month) => isAdmin() && !month.closed;

// ---------- утилиты DOM ----------

const $ = (sel) => document.querySelector(sel);

function toast(message, ms = 3200) {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, ms);
}

// ---------- буфер правок ----------

function resetBuffer() {
  state.buffer = { paid: {} };
  state.dirty = false;
}

function isDirty() {
  return state.dirty;
}

function setBufferField(kind, id, value) {
  if (kind === 'paid') state.buffer.paid[id] = value;
  else state.buffer[kind] = value;
  state.dirty = true;
  updateSaveBar();
}

// Месяц, наложенным буфером правок — то, что видно на экране.
function monthView(key) {
  const m = state.data.months[key];
  const b = state.buffer;
  return {
    ...m,
    paid: { ...m.paid, ...b.paid },
    meterOut: b.meterOut !== undefined ? b.meterOut : m.meterOut,
    electricityPaidVnd: b.electricityPaidVnd !== undefined ? b.electricityPaidVnd : m.electricityPaidVnd,
    waterPaidVnd: b.waterPaidVnd !== undefined ? b.waterPaidVnd : m.waterPaidVnd,
    cleaningPaidVnd: b.cleaningPaidVnd !== undefined ? b.cleaningPaidVnd : m.cleaningPaidVnd,
    vndPerRub: b.vndPerRub !== undefined ? b.vndPerRub : m.vndPerRub,
  };
}

function applyBufferToData() {
  const m = state.data.months[state.currentMonthKey];
  const b = state.buffer;
  Object.assign(m.paid, b.paid);
  for (const k of ['meterOut', 'electricityPaidVnd', 'waterPaidVnd', 'cleaningPaidVnd', 'vndPerRub']) {
    if (b[k] !== undefined) m[k] = b[k];
  }
}

function confirmDiscard() {
  if (!isDirty()) return true;
  if (confirm('Есть несохранённые правки — уйти без сохранения?')) {
    resetBuffer();
    return true;
  }
  return false;
}

// ---------- вход ----------

function renderLogin() {
  const app = $('#app');
  app.innerHTML = `
    <div class="login">
      <div class="login-card">
        <h1>Затраты</h1>
        <p class="subtitle">Бюджет во Вьетнаме</p>
        <button id="btn-guest" class="btn-secondary">👤 Гость — только смотреть</button>
        <button id="btn-admin" class="btn-primary">🔑 Админ — править</button>
        <form id="admin-form" hidden>
          <input type="password" id="admin-password" placeholder="Пароль админа"
                 autocomplete="current-password">
        </form>
      </div>
    </div>`;

  $('#btn-guest').onclick = () => { state.role = 'guest'; renderApp(); };

  $('#btn-admin').onclick = async () => {
    const saved = localStorage.getItem(PASSWORD_KEY);
    if (saved && await tryAdminLogin(saved)) return;
    $('#admin-form').hidden = false;
    $('#admin-password').focus();
  };

  $('#admin-form').onsubmit = async (e) => {
    e.preventDefault();
    const password = $('#admin-password').value;
    if (!(await tryAdminLogin(password))) toast('Неверный пароль');
  };
}

async function tryAdminLogin(password) {
  const blob = state.data.secrets?.token;
  if (!blob) {
    toast('Токен не настроен — выполните: node tools/setup_encrypt.mjs (вход без сохранения)');
    enterAdmin(null, password);
    return true;
  }
  try {
    const token = await decryptToken(blob, password);
    localStorage.setItem(PASSWORD_KEY, password);
    enterAdmin(token, password);
    return true;
  } catch {
    return false;
  }
}

async function enterAdmin(token, password) {
  state.role = 'admin';
  state.token = token;
  state.adminPassword = password;
  resetBuffer();
  renderApp();
  if (token && state.transport) await loadFromRepo();
}

async function loadFromRepo() {
  try {
    const got = await state.transport.get({ ...DEFAULT_CFG, token: state.token });
    state.data = got.json;
    state.sha = got.sha;
    const keys = monthKeys();
    if (!keys.includes(state.currentMonthKey)) {
      state.currentMonthKey = state.data.currentMonth in state.data.months
        ? state.data.currentMonth : keys[keys.length - 1];
    }
    renderApp();
    toast('Данные загружены из репозитория');
  } catch (e) {
    toast(`Репозиторий недоступен (${e.code || 'сеть'}) — правки сохранить не получится`);
  }
}

// ---------- основная страница ----------

function renderApp() {
  const roleLabel = isAdmin() ? 'админ' : 'гость';
  const app = $('#app');
  app.innerHTML = `
    <div class="topbar">
      <span class="role-chip">${isAdmin() ? '🔑' : '👤'} ${roleLabel}</span>
      <button class="linkish" id="btn-switch-role">сменить роль</button>
    </div>
    <div class="tabs" id="tabs"></div>
    <div id="month-page"></div>
    <div class="save-bar hidden" id="save-bar">
      <button class="btn-primary" id="btn-save">💾 Сохранить</button>
    </div>
  `;
  $('#btn-switch-role').onclick = () => {
    if (!confirmDiscard()) return;
    state.role = null;
    state.token = null;
    renderLogin();
  };
  renderTabs();
  renderMonth();
  $('#btn-save').onclick = saveChanges;
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = monthKeys().map((key) => {
    const closed = state.data.months[key].closed ? ' <span class="lock">🔒</span>' : '';
    const active = key === state.currentMonthKey ? ' active' : '';
    return `<button class="tab${active}" data-key="${key}">${monthShort(key)}${closed}</button>`;
  }).join('') + (isAdmin() ? '<button class="tab-plus" id="btn-add-month">＋</button>' : '');
  tabs.querySelectorAll('.tab').forEach((el) => {
    el.onclick = () => {
      if (el.dataset.key === state.currentMonthKey) return;
      if (!confirmDiscard()) return;
      state.currentMonthKey = el.dataset.key;
      renderTabs();
      renderMonth();
    };
  });
  const plus = $('#btn-add-month');
  if (plus) plus.onclick = () => toast('Новый месяц появится в следующем шаге');
}

function updateSaveBar() {
  const bar = $('#save-bar');
  if (bar) bar.classList.toggle('hidden', !isDirty());
}

function renderMonth() {
  const month = state.data.months[state.currentMonthKey];
  const page = $('#month-page');
  page.innerHTML = `
    <div class="month-head">
      <span class="month-title">${monthTitle(state.currentMonthKey)}</span>
      <span class="state-chip">${month.closed ? 'закрыт 🔒' : 'открыт 🔓'}</span>
    </div>
    ${renderMonthBody(month)}
    ${isAdmin() ? `
      <button id="btn-toggle-lock" class="btn-secondary">
        ${month.closed ? '🔓 открыть месяц' : '🔒 закрыть месяц'}
      </button>` : ''}
  `;
  page.onchange = onEditInput;
  const lockBtn = $('#btn-toggle-lock');
  if (lockBtn) lockBtn.onclick = () => toast('Замок месяца появится в следующем шаге');
  updateSaveBar();
}

function onEditInput(e) {
  const el = e.target;
  if (!el.classList || !el.classList.contains('num-input')) return;
  const kind = el.dataset.kind;
  const parsed = kind === 'meterOut' ? parseMeter(el.value) : parseAmount(el.value);
  if (parsed === null) {
    toast(kind === 'meterOut'
      ? 'Показание — число, можно дробное: 22022 или 21865,4'
      : 'Введите целое число (без копеек и дробей)');
    renderMonth();
    return;
  }
  setBufferField(kind, el.dataset.id, parsed);
  renderMonth();
}

function numInput(kind, id, value, extra = '') {
  const shown = value === null ? '' : value;
  return `<input class="num-input" inputmode="${kind === 'meterOut' ? 'decimal' : 'numeric'}"
    data-kind="${kind}" data-id="${id}" value="${shown}" ${extra}>`;
}

function renderMonthBody(month) {
  const view = monthView(state.currentMonthKey);
  const plan = view.plan;
  const free = freeRemainder(plan);
  const { planTotal, paidTotal } = itemsTotal(plan.items, view.paid);
  const canEdit = editable(view);

  const items = plan.items.map((item) => {
    const st = itemStatus(item.amount, view.paid[item.id] || 0);
    const cls = st.done ? 'done' : 'undone';
    const mark = st.done ? '✓' : '✕';
    const status = st.done
      ? (st.remaining < 0 ? `переплата +${nf.format(-st.remaining)}` : 'остаток 0')
      : `осталось ${nf.format(st.remaining)}`;
    const paidCell = canEdit
      ? numInput('paid', item.id, view.paid[item.id] || 0)
      : `${fmtRub(view.paid[item.id] || 0)}`;
    return `
      <div class="item ${cls}">
        <span class="mark">${mark}</span>
        <span class="name">${item.name}</span>
        <span class="amounts">
          план ${fmtRub(item.amount)} · внесено ${paidCell}
          <br><span class="status">${status}</span>
        </span>
      </div>`;
  }).join('');

  const utils = monthUtilitiesVnd(view);
  const elec = electricityVnd(view.meterIn, view.meterOut, plan.electricityRateVnd);
  const elecLeft = elec - view.electricityPaidVnd;
  const waterLeft = utils.water - view.waterPaidVnd;
  const cleanLeft = utils.cleaning - view.cleaningPaidVnd;
  const left = (n) => n <= 0
    ? `<span class="status${n === 0 ? ' done' : ''}">${n === 0 ? 'оплачено' : `переплата ${fmtVnd(-n)}`}</span>`
    : `<span class="status">осталось ${fmtVnd(n)}</span>`;

  const meterCell = canEdit
    ? numInput('meterOut', 'meterOut', view.meterOut === null ? '' : view.meterOut, 'placeholder="показание"')
    : (view.meterOut === null ? 'показание не снято' : nf.format(view.meterOut));
  const paidCellUtil = (kind, value) => canEdit ? numInput(kind, kind, value) : fmtVnd(value);

  const chainWarn = chainWarning(view);

  return `
    ${chainWarn}
    <div class="card">
      <div class="summary-row">
        <span>Доход: <span class="num">${fmtRub(plan.income)}</span></span>
        <span>Свободно: <span class="num">${fmtRub(free)}</span></span>
      </div>
      <h2>Обязательные расходы — план ${fmtRub(planTotal)} · внесено ${fmtRub(paidTotal)}</h2>
      ${items}
    </div>
    <div class="card">
      <h2>Коммуналка (₫)</h2>
      <div class="util-row">
        <span class="u-name">⚡ Электричество<br><span style="font-size:13px;color:var(--text-muted)">${nf.format(view.meterIn)} → ${meterCell} × ${nf.format(plan.electricityRateVnd)} ₫</span></span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(elec)}</span><br>
          оплачено ${paidCellUtil('electricityPaidVnd', view.electricityPaidVnd)}<br>${left(elecLeft)}
        </span>
      </div>
      <div class="util-row">
        <span class="u-name">💧 Вода: ${plan.waterPeople} чел × ${fmtVnd(plan.waterRateVnd)}</span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(utils.water)}</span><br>
          оплачено ${paidCellUtil('waterPaidVnd', view.waterPaidVnd)}<br>${left(waterLeft)}
        </span>
      </div>
      <div class="util-row">
        <span class="u-name">🧹 Уборка</span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(utils.cleaning)}</span><br>
          оплачено ${paidCellUtil('cleaningPaidVnd', view.cleaningPaidVnd)}<br>${left(cleanLeft)}
        </span>
      </div>
      <div class="util-total">
        <span>Итого: <b>${fmtVnd(utils.total)}</b></span>
        <span class="rub">≈ ${fmtRub(toRub(utils.total, view.vndPerRub))} (курс ${canEdit ? numInput('vndPerRub', 'vndPerRub', view.vndPerRub) : nf.format(view.vndPerRub)} ₫ за 1 ₽)</span>
      </div>
    </div>`;
}

function chainWarning(view) {
  const keys = monthKeys();
  const idx = keys.indexOf(state.currentMonthKey);
  if (idx <= 0) return '';
  const prev = monthView(keys[idx - 1]);
  if (prev.meterOut === null || view.meterIn === prev.meterOut) return '';
  return `<div class="warn">⚠️ Начальное показание (${nf.format(view.meterIn)}) не совпадает с показанием прошлого месяца (${nf.format(prev.meterOut)}) — итог электричества может быть неверным.</div>`;
}

// ---------- сохранение ----------

async function saveChanges() {
  if (!isDirty()) return;
  if (!state.transport) { toast('Сохранение недоступно'); return; }
  const btn = $('#btn-save');
  btn.disabled = true;
  btn.textContent = 'Сохраняю…';
  try {
    let sha = state.sha;
    if (!sha) {
      const got = await state.transport.get({ ...DEFAULT_CFG, token: state.token });
      state.data = got.json;
      sha = got.sha;
      applyBufferToData();
    } else {
      applyBufferToData();
    }
    const res = await state.transport.put(
      { ...DEFAULT_CFG, token: state.token },
      state.data, sha, `Затраты: правки ${state.currentMonthKey}`,
    );
    state.sha = res.sha;
    resetBuffer();
    toast('Сохранено ✓');
    renderMonth();
  } catch (e) {
    if (e.code === 'conflict') {
      try {
        const got = await state.transport.get({ ...DEFAULT_CFG, token: state.token });
        state.data = got.json;
        state.sha = got.sha;
      } catch { /* сеть: показываем то, что было */ }
      // буфер не трогаем: правки остаются на экране поверх свежих данных и уйдут при следующем «Сохранить»
      toast('Данные обновились с другого устройства — проверьте и жмите «Сохранить» ещё раз');
      renderMonth();
    } else if (e.code === 'auth') {
      toast('GitHub отклонил токен — похоже, истёк срок. Обновите токен через setup-скрипт');
    } else {
      toast(`Ошибка сохранения (${e.code || 'сеть'}) — правки остались на экране`);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Сохранить';
  }
}

// ---------- e2e-транспорт (stub) ----------

function makeE2ETransport(initial) {
  let store = structuredClone(initial);
  let sha = 'e2e-sha-0';
  let conflictArmed = false;
  const puts = [];
  const transport = {
    get: async () => ({ json: structuredClone(store), sha }),
    put: async (cfg, json, shaExpected, message) => {
      if (conflictArmed || shaExpected !== sha) {
        conflictArmed = false;
        const err = new Error('conflict');
        err.code = 'conflict';
        throw err;
      }
      sha = `e2e-sha-${puts.length + 1}`;
      store = structuredClone(json);
      puts.push({ message, json: structuredClone(json) });
      return { sha };
    },
  };
  window.__e2e = {
    armConflict: () => { conflictArmed = true; },
    get puts() { return puts; },
    get store() { return store; },
  };
  return transport;
}

// ---------- запуск ----------

export async function initApp({ transport = null, data = null } = {}) {
  state.transport = transport;
  state.data = data || await (await fetch('./data.json', { cache: 'no-store' })).json();
  resetBuffer();
  const keys = monthKeys();
  state.currentMonthKey = state.data.currentMonth in state.data.months
    ? state.data.currentMonth : keys[keys.length - 1];

  const params = new URLSearchParams(location.search);
  if (params.has('e2e') && !transport) {
    state.transport = makeE2ETransport(state.data);
  }

  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  renderLogin();
}

initApp({});
