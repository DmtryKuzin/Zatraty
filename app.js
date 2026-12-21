// «Затраты» — рендер и состояние. Расчёты только из calc.js.

import {
  itemStatus, itemsTotal, electricityVnd, monthUtilitiesVnd, toRub, freeRemainder,
} from './calc.js';
import { decryptToken } from './crypto.js';

export const state = {
  data: null,
  role: null, // 'guest' | 'admin'
  token: null,
  currentMonthKey: null,
  transport: null,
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

// ---------- утилиты DOM ----------

const $ = (sel) => document.querySelector(sel);

function toast(message, ms = 2600) {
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

function enterAdmin(token, password) {
  state.role = 'admin';
  state.token = token;
  state.adminPassword = password;
  renderApp();
}

// ---------- основная страница ----------

function renderApp() {
  const app = $('#app');
  const roleLabel = isAdmin() ? 'админ' : 'гость';
  app.innerHTML = `
    <div class="topbar">
      <span class="role-chip">${isAdmin() ? '🔑' : '👤'} ${roleLabel}</span>
      <button class="linkish" id="btn-switch-role">сменить роль</button>
    </div>
    <div class="tabs" id="tabs"></div>
    <div id="month-page"></div>
  `;
  $('#btn-switch-role').onclick = () => {
    state.role = null;
    state.token = null;
    renderLogin();
  };
  renderTabs();
  renderMonth();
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
      state.currentMonthKey = el.dataset.key;
      renderTabs();
      renderMonth();
    };
  });
  const plus = $('#btn-add-month');
  if (plus) plus.onclick = () => toast('Новый месяц появится в следующем шаге');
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
  const lockBtn = $('#btn-toggle-lock');
  if (lockBtn) lockBtn.onclick = () => toast('Замок месяца появится в следующем шаге');
}

function renderMonthBody(month) {
  const plan = month.plan;
  const free = freeRemainder(plan);
  const { planTotal, paidTotal } = itemsTotal(plan.items, month.paid);

  const items = plan.items.map((item) => {
    const st = itemStatus(item.amount, month.paid[item.id] || 0);
    const cls = st.done ? 'done' : 'undone';
    const mark = st.done ? '✓' : '✕';
    const status = st.done
      ? (st.remaining < 0 ? `переплата +${nf.format(-st.remaining)}` : 'остаток 0')
      : `осталось ${nf.format(st.remaining)}`;
    return `
      <div class="item ${cls}">
        <span class="mark">${mark}</span>
        <span class="name">${item.name}</span>
        <span class="amounts">
          план ${fmtRub(item.amount)} · внесено ${fmtRub(month.paid[item.id] || 0)}
          <br><span class="status">${status}</span>
        </span>
      </div>`;
  }).join('');

  const utils = monthUtilitiesVnd(month);
  const elec = electricityVnd(month.meterIn, month.meterOut, plan.electricityRateVnd);
  const elecLeft = elec - month.electricityPaidVnd;
  const waterLeft = utils.water - month.waterPaidVnd;
  const cleanLeft = utils.cleaning - month.cleaningPaidVnd;
  const left = (n) => n <= 0
    ? `<span class="status${n === 0 ? ' done' : ''}">${n === 0 ? 'оплачено' : `переплата ${fmtVnd(-n)}`}</span>`
    : `<span class="status">осталось ${fmtVnd(n)}</span>`;

  const meters = month.meterOut === null
    ? 'показание не снято'
    : `${nf.format(month.meterIn)} → ${nf.format(month.meterOut)} × ${nf.format(plan.electricityRateVnd)} ₫`;

  return `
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
        <span class="u-name">⚡ Электричество<br><span style="font-size:13px;color:var(--text-muted)">${meters}</span></span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(elec)}</span><br>
          оплачено ${fmtVnd(month.electricityPaidVnd)}<br>${left(elecLeft)}
        </span>
      </div>
      <div class="util-row">
        <span class="u-name">💧 Вода: ${plan.waterPeople} чел × ${fmtVnd(plan.waterRateVnd)}</span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(utils.water)}</span><br>
          оплачено ${fmtVnd(month.waterPaidVnd)}<br>${left(waterLeft)}
        </span>
      </div>
      <div class="util-row">
        <span class="u-name">🧹 Уборка</span>
        <span class="u-nums">
          итог <span class="strong">${fmtVnd(utils.cleaning)}</span><br>
          оплачено ${fmtVnd(month.cleaningPaidVnd)}<br>${left(cleanLeft)}
        </span>
      </div>
      <div class="util-total">
        <span>Итого: <b>${fmtVnd(utils.total)}</b></span>
        <span class="rub">≈ ${fmtRub(toRub(utils.total, month.vndPerRub))} (курс ${nf.format(month.vndPerRub)} ₫ за 1 ₽)</span>
      </div>
    </div>`;
}

// ---------- запуск ----------

export async function initApp({ transport = null, data = null } = {}) {
  state.transport = transport;
  state.data = data || await (await fetch('./data.json', { cache: 'no-store' })).json();
  state.currentMonthKey = state.data.currentMonth in (state.data.months || {})
    ? state.data.currentMonth
    : monthKeys()[monthKeys().length - 1];
  renderLogin();
}

initApp({});
