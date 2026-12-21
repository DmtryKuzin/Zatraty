// «Затраты» — рендер и состояние. Расчёты только из calc.js, хранение через transport (api.js).

import {
  parseAmount, parseMeter, itemStatus, itemsTotal, electricityVnd,
  monthUtilitiesVnd, toRub, freeRemainder, nextMonthKey, newMonthFrom, deleteMonth,
} from './calc.js';
import { decryptToken, encryptToken } from './crypto.js';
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

// экранирование пользовательских строк перед вставкой в innerHTML/атрибуты
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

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
          <button type="submit" id="btn-login" class="btn-primary">Войти</button>
        </form>
        <p id="login-error" class="login-error" hidden>Неверный пароль — попробуйте ещё раз</p>
      </div>
    </div>`;

  $('#btn-guest').onclick = () => { state.role = 'guest'; renderApp(); };

  $('#btn-admin').onclick = async () => {
    const btn = $('#btn-admin');
    const saved = localStorage.getItem(PASSWORD_KEY);
    if (saved) {
      btn.disabled = true;
      btn.textContent = 'Вхожу…';
      const ok = await tryAdminLogin(saved);
      btn.disabled = false;
      btn.textContent = '🔑 Админ — править';
      if (ok) return;
    }
    $('#admin-form').hidden = false;
    $('#login-error').hidden = true;
    $('#admin-password').focus();
  };

  $('#admin-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#btn-login');
    btn.disabled = true;
    btn.textContent = 'Проверяю пароль…';
    $('#login-error').hidden = true;
    const password = $('#admin-password').value;
    const ok = await tryAdminLogin(password);
    if (!ok) {
      btn.disabled = false;
      btn.textContent = 'Войти';
      $('#login-error').hidden = false;
    }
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
      <span>
        ${isAdmin() ? '<button class="linkish" id="btn-settings">⚙ настройки</button>' : ''}
        <button class="linkish" id="btn-switch-role">сменить роль</button>
      </span>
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
  if (isAdmin()) $('#btn-settings').onclick = openSettings;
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
  if (plus) plus.onclick = addMonth;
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
      <div class="month-actions">
        <button id="btn-toggle-lock" class="btn-secondary">
          ${month.closed ? '🔓 открыть месяц' : '🔒 закрыть месяц'}
        </button>
        ${month.closed ? '' : '<button id="btn-delete-month" class="btn-danger">🗑 удалить месяц</button>'}
      </div>` : ''}
  `;
  page.onchange = onEditInput;
  const lockBtn = $('#btn-toggle-lock');
  if (lockBtn) lockBtn.onclick = toggleLock;
  const delBtn = $('#btn-delete-month');
  if (delBtn) delBtn.onclick = deleteCurrentMonth;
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
      : `<b>${fmtRub(view.paid[item.id] || 0)}</b>`;
    return `
      <div class="item ${cls}">
        <div class="item-top">
          <span class="mark">${mark}</span>
          <span class="name">${esc(item.name)}</span>
          <span class="plan">план ${fmtRub(item.amount)}</span>
        </div>
        <div class="item-bottom">
          <span class="brought">внесено ${paidCell}</span>
          <span class="status">${status}</span>
        </div>
      </div>`;
  }).join('');

  const utils = monthUtilitiesVnd(view);
  const meterTaken = view.meterOut !== null;
  const elec = meterTaken ? electricityVnd(view.meterIn, view.meterOut, plan.electricityRateVnd) : null;
  const elecLeft = elec === null ? null : elec - view.electricityPaidVnd;
  const waterLeft = utils.water - view.waterPaidVnd;
  const cleanLeft = utils.cleaning - view.cleaningPaidVnd;
  const left = (n) => n === null ? '' : (n <= 0
    ? `<span class="status${n === 0 ? ' done' : ''}">${n === 0 ? 'оплачено' : `переплата ${fmtVnd(-n)}`}</span>`
    : `<span class="status">осталось ${fmtVnd(n)}</span>`);
  const dash = '<span class="strong" style="color:var(--text-muted)">—</span>';

  const meterCell = canEdit
    ? numInput('meterOut', 'meterOut', view.meterOut === null ? '' : view.meterOut, 'placeholder="показание"')
    : (view.meterOut === null ? 'показание не снято' : nf.format(view.meterOut));
  const paidCellUtil = (kind, value) => canEdit ? numInput(kind, kind, value) : fmtVnd(value);

  const chainWarn = chainWarning(view);

  return `
    ${chainWarn}
    <div class="month-grid">
    <div class="card">
      ${canEdit ? `
      <div class="summary-row">
        <span>Доход: <span class="num">${fmtRub(plan.income)}</span></span>
        <span>Свободно: <span class="num">${fmtRub(free)}</span></span>
      </div>` : ''}
      <h2>Обязательные расходы — план ${fmtRub(planTotal)} · внесено ${fmtRub(paidTotal)}</h2>
      <div class="items-wrap">${items}</div>
    </div>
    <div class="card">
      <h2>Коммуналка (₫)</h2>
      <div class="utils-wrap">
      <div class="util-row">
        <span class="u-name">⚡ Электричество<br><span style="font-size:13px;color:var(--text-muted)">${nf.format(view.meterIn)} → ${meterCell} × ${nf.format(plan.electricityRateVnd)} ₫</span></span>
        <span class="u-nums">
          итог <span class="strong">${elec === null ? dash : fmtVnd(elec)}</span><br>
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
        <span>Итого: <b>${utils.total === null ? dash : fmtVnd(utils.total)}</b></span>
        <span class="rub">${utils.total === null ? '' : `≈ ${fmtRub(toRub(utils.total, view.vndPerRub))} `}(курс ${canEdit ? numInput('vndPerRub', 'vndPerRub', view.vndPerRub) : nf.format(view.vndPerRub)} ₫ за 1 ₽)</span>
      </div>
      </div>
    </div>
    </div>`;
}

function chainWarning(view) {
  const keys = monthKeys();
  const idx = keys.indexOf(state.currentMonthKey);
  if (idx <= 0) return '';
  // прошлый месяц — из сохранённых данных, не из буфера правок текущего месяца
  const prev = state.data.months[keys[idx - 1]];
  if (prev.meterOut === null || view.meterIn === prev.meterOut) return '';
  return `<div class="warn">⚠️ Начальное показание (${nf.format(view.meterIn)}) не совпадает с показанием прошлого месяца (${nf.format(prev.meterOut)}) — итог электричества может быть неверным.</div>`;
}

// ---------- сохранение ----------

// Общая запись в репозиторий. mutate — правка state.data перед PUT (структурные действия).
// При конфликте данные перечитываются заново; буфер правок при этом не теряется.
async function putData(message, mutate) {
  if (!state.transport) { toast('Сохранение недоступно'); return false; }
  const cfg = { ...DEFAULT_CFG, token: state.token };
  try {
    let sha = state.sha;
    if (!sha) {
      const got = await state.transport.get(cfg);
      state.data = got.json;
      sha = got.sha;
    }
    if (mutate) mutate(state.data);
    const res = await state.transport.put(cfg, state.data, sha, message);
    state.sha = res.sha;
    return true;
  } catch (e) {
    if (e.code === 'conflict') {
      try {
        const got = await state.transport.get(cfg);
        state.data = got.json;
        state.sha = got.sha;
      } catch { /* сеть: показываем то, что было */ }
      toast('Данные обновились с другого устройства — проверьте и повторите действие');
    } else if (e.code === 'auth') {
      toast('GitHub отклонил токен — похоже, истёк срок. Обновите токен через setup-скрипт');
    } else {
      toast(`Ошибка сохранения (${e.code || 'сеть'})`);
    }
    return false;
  }
}

async function saveChanges() {
  if (!isDirty()) return;
  const btn = $('#btn-save');
  btn.disabled = true;
  btn.textContent = 'Сохраняю…';
  // буфер применяется внутри putData через mutate — уже после возможного перечитывания файла
  const ok = await putData(`Затраты: правки ${state.currentMonthKey}`, applyBufferToData);
  if (ok) {
    resetBuffer();
    toast('Сохранено ✓');
  } else {
    toast('Правки остались на экране — проверьте и жмите «Сохранить» ещё раз');
  }
  renderMonth();
  btn.disabled = false;
  btn.textContent = '💾 Сохранить';
}

// защита несохранённых правок перед структурным действием
function confirmDirtyLoss() {
  if (!isDirty()) return true;
  return confirm('Есть несохранённые правки — продолжить без сохранения? Правки будут потеряны.');
}

async function addMonth() {
  const keys = monthKeys();
  const last = keys[keys.length - 1];
  if (state.currentMonthKey !== last) {
    toast('Новый месяц создаётся от последнего — перейдите на него');
    return;
  }
  if (!confirmDirtyLoss()) return;
  const nk = nextMonthKey(last);
  const ok = await putData(`Затраты: новый месяц ${nk}`, (d) => {
    d.months[nk] = newMonthFrom(d.months[last]);
    d.currentMonth = nk;
  });
  if (ok) {
    resetBuffer();
    state.currentMonthKey = nk;
    renderApp();
    toast(`${monthTitle(nk)} создан — план и счётчик унаследованы`);
  } else {
    toast('Не получилось создать месяц — попробуйте ещё раз');
  }
}

async function toggleLock() {
  const key = state.currentMonthKey;
  if (!confirmDirtyLoss()) return;
  const closing = !state.data.months[key].closed;
  const ok = await putData(`Затраты: ${closing ? 'закрыт' : 'открыт'} месяц ${key}`, (d) => {
    d.months[key].closed = closing;
  });
  if (ok) {
    resetBuffer();
    renderApp();
    toast(closing ? 'Месяц закрыт 🔒 — редактировать и удалить нельзя' : 'Месяц открыт 🔓');
  }
}

async function deleteCurrentMonth() {
  const key = state.currentMonthKey;
  const month = state.data.months[key];
  if (month.closed) { toast('Закрытый месяц удалить нельзя — сначала откройте'); return; }
  const keys = monthKeys();
  if (keys.length <= 1) { toast('Единственный месяц удалить нельзя'); return; }
  if (!confirmDirtyLoss()) return;
  const idx = keys.indexOf(key);
  const mid = idx > 0 && idx < keys.length - 1;
  const question = mid
    ? `Удалить ${monthTitle(key)}? Цепочка счётчика сошьётся: следующий месяц получит показание от предыдущего.`
    : `Удалить ${monthTitle(key)}?`;
  if (!confirm(question)) return;
  const ok = await putData(`Затраты: удалён месяц ${key}`, (d) => {
    d.months = deleteMonth(d.months, key);
    if (d.currentMonth === key) {
      d.currentMonth = idx > 0 ? keys[idx - 1] : keys[1];
    }
  });
  if (ok) {
    const remaining = monthKeys();
    state.currentMonthKey = remaining[Math.min(idx, remaining.length - 1)];
    resetBuffer();
    renderApp();
    toast('Месяц удалён');
  }
}

// ---------- настройки ----------

let settingsDraft = null;

function openSettings() {
  if (settingsDraft) return;
  const keys = monthKeys();
  const last = keys[keys.length - 1];
  const onLast = state.currentMonthKey === last;
  const s = state.data.settings;
  settingsDraft = {
    income: s.income,
    electricityRateVnd: s.electricityRateVnd,
    waterPeople: s.waterPeople,
    waterRateVnd: s.waterRateVnd,
    cleaningRateVnd: s.cleaningRateVnd,
    defaultVndPerRub: s.defaultVndPerRub,
    items: s.items.map((it) => ({ ...it })),
  };
  const rows = settingsDraft.items.map((it, i) => `
    <div class="settings-row" data-i="${i}">
      <input class="s-name" data-k="name" value="${esc(it.name)}">
      <input class="s-amount num-input" data-k="amount" inputmode="numeric" value="${it.amount}">
      <button class="btn-danger s-del" data-i="${i}" title="Удалить статью">✕</button>
    </div>`).join('');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'settings-modal';
  overlay.innerHTML = `
    <div class="modal">
      <h2>Настройки</h2>
      ${onLast ? '' : '<div class="warn">Вы на историческом месяце — правки плана применяются только к последнему месяцу. План прошлого месяца изменить нельзя.</div>'}
      <div id="settings-form" ${onLast ? '' : 'hidden'}>
        <label>Доход, ₽ <input class="s-num" data-k="income" inputmode="numeric" value="${settingsDraft.income}"></label>
        <h3>Статьи расходов</h3>
        <div id="items-rows">${rows}</div>
        <button id="btn-add-item" class="btn-secondary">＋ статья</button>
        <h3>Коммуналка (₫)</h3>
        <label>Ставка электричества, ₫/кВт·ч <input class="s-num" data-k="electricityRateVnd" inputmode="numeric" value="${settingsDraft.electricityRateVnd}"></label>
        <label>Человек (вода) <input class="s-num" data-k="waterPeople" inputmode="numeric" value="${settingsDraft.waterPeople}"></label>
        <label>Ставка воды, ₫/чел <input class="s-num" data-k="waterRateVnd" inputmode="numeric" value="${settingsDraft.waterRateVnd}"></label>
        <label>Уборка, ₫ <input class="s-num" data-k="cleaningRateVnd" inputmode="numeric" value="${settingsDraft.cleaningRateVnd}"></label>
        <label>Курс по умолчанию, ₫ за 1 ₽ <input class="s-num" data-k="defaultVndPerRub" inputmode="numeric" value="${settingsDraft.defaultVndPerRub}"></label>
      </div>
      <h3>Смена пароля</h3>
      ${state.data.secrets?.token ? `
        <div id="password-form">
          <label>Текущий пароль <input type="password" id="pw-old" autocomplete="current-password"></label>
          <label>Новый пароль <input type="password" id="pw-new" autocomplete="new-password"></label>
          <label>Новый ещё раз <input type="password" id="pw-new2" autocomplete="new-password"></label>
          <button id="btn-change-password" class="btn-secondary">Сменить пароль</button>
        </div>` : '<p class="hint">Токен не настроен — смена пароля недоступна.</p>'}
      <div class="modal-actions">
        ${onLast ? '<button id="btn-settings-save" class="btn-primary">Сохранить настройки</button>' : ''}
        <button id="btn-settings-close" class="btn-secondary">Закрыть</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  overlay.querySelector('#btn-settings-close').onclick = closeSettings;
  overlay.onclick = (e) => { if (e.target === overlay) closeSettings(); };

  if (onLast) {
    overlay.querySelector('#btn-add-item').onclick = () => {
      settingsDraft.items.push({ id: `item-${Date.now()}`, name: 'Новая статья', amount: 0 });
      const row = document.createElement('div');
      row.className = 'settings-row';
      row.dataset.i = String(settingsDraft.items.length - 1);
      row.innerHTML = `
        <input class="s-name" data-k="name" value="Новая статья">
        <input class="s-amount num-input" data-k="amount" inputmode="numeric" value="0">
        <button class="btn-danger s-del" data-i="${row.dataset.i}" title="Удалить статью">✕</button>`;
      overlay.querySelector('#items-rows').appendChild(row);
      row.querySelector('.s-del').onclick = () => row.remove();
    };
    overlay.querySelectorAll('.s-del').forEach((b) => {
      b.onclick = () => b.closest('.settings-row').remove();
    });
    overlay.querySelector('#btn-settings-save').onclick = applySettings;
  }

  const pwBtn = overlay.querySelector('#btn-change-password');
  if (pwBtn) pwBtn.onclick = changePassword;
}

function closeSettings() {
  $('#settings-modal').remove();
  settingsDraft = null;
}

function collectSettingsForm() {
  const overlay = $('#settings-modal');
  for (const el of overlay.querySelectorAll('.s-num')) {
    const v = parseAmount(el.value);
    if (v === null || v < 0) { toast('Проверьте числа в настройках — введено не целое число'); return null; }
    settingsDraft[el.dataset.k] = v;
  }
  const items = [];
  for (const row of overlay.querySelectorAll('.settings-row')) {
    const name = row.querySelector('.s-name').value.trim();
    const amount = parseAmount(row.querySelector('.s-amount').value);
    if (!name || amount === null) { toast('У статьи должно быть имя и целая сумма'); return null; }
    const i = Number(row.dataset.i);
    items.push({ id: settingsDraft.items[i].id, name, amount });
  }
  if (items.length === 0) { toast('Нужна хотя бы одна статья'); return null; }
  settingsDraft.items = items;
  return settingsDraft;
}

async function applySettings() {
  const draft = collectSettingsForm();
  if (!draft) return;
  if (!confirmDirtyLoss()) return;
  const keys = monthKeys();
  const last = keys[keys.length - 1];
  const lastClosed = state.data.months[last].closed;
  const ok = await putData('Затраты: настройки', (d) => {
    d.settings.income = draft.income;
    d.settings.electricityRateVnd = draft.electricityRateVnd;
    d.settings.waterPeople = draft.waterPeople;
    d.settings.waterRateVnd = draft.waterRateVnd;
    d.settings.cleaningRateVnd = draft.cleaningRateVnd;
    d.settings.defaultVndPerRub = draft.defaultVndPerRub;
    d.settings.items = draft.items.map((it) => ({ ...it }));
    // снапшот последнего месяца обновляется теми же правками; замок месяца не обходится
    if (!d.months[last].closed) {
      const plan = d.months[last].plan;
      plan.income = draft.income;
      plan.electricityRateVnd = draft.electricityRateVnd;
      plan.waterPeople = draft.waterPeople;
      plan.waterRateVnd = draft.waterRateVnd;
      plan.cleaningRateVnd = draft.cleaningRateVnd;
      plan.items = draft.items.map((it) => ({ ...it }));
    }
  });
  if (ok) {
    closeSettings();
    resetBuffer();
    renderApp();
    toast(lastClosed
      ? 'Настройки сохранены — снапшот обновится при создании следующего месяца (текущий закрыт)'
      : 'Настройки сохранены — действуют с последнего месяца');
  }
}

async function changePassword() {
  const oldPw = $('#pw-old').value;
  const newPw = $('#pw-new').value;
  const newPw2 = $('#pw-new2').value;
  if (!oldPw || !newPw || newPw !== newPw2) { toast('Пароли пустые или не совпадают'); return; }
  const btn = $('#btn-change-password');
  btn.disabled = true;
  btn.textContent = 'Меняю пароль…';
  let token;
  try {
    token = await decryptToken(state.data.secrets.token, oldPw);
  } catch {
    btn.disabled = false;
    btn.textContent = 'Сменить пароль';
    toast('Текущий пароль неверный');
    return;
  }
  const blob = await encryptToken(token, newPw);
  const ok = await putData('Затраты: смена пароля', (d) => {
    d.secrets.token = blob;
  });
  btn.disabled = false;
  btn.textContent = 'Сменить пароль';
  if (ok) {
    state.token = token;
    state.adminPassword = newPw;
    localStorage.setItem(PASSWORD_KEY, newPw);
    // остаёмся в настройках и показываем явное подтверждение
    const form = $('#password-form');
    form.replaceChildren();
    const msg = document.createElement('p');
    msg.className = 'ok-msg';
    msg.textContent = 'Пароль изменён ✓ — на этом устройстве запомнен, на других войдите им же';
    form.appendChild(msg);
    toast('Пароль сменён и сохранён в репозиторий');
  } else {
    toast('Пароль НЕ сменён — не удалось сохранить. Попробуйте ещё раз');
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
  if (transport) {
    state.transport = transport;
  } else if (params.has('e2e')) {
    state.transport = makeE2ETransport(state.data);
    window.__app = state; // для e2e-проверок
  } else {
    state.transport = { get: getRepoFile, put: putRepoFile };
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
