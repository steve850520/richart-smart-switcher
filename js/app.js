/* Richart 聰明切 v2.4.0 — 極簡化前端 + Google 記帳本多成員嚴格分流與雙向交叉核對 */
(function () {
  'use strict';

  const APP_VERSION = '2.4.0';
  const STORAGE_KEY = 'richart-smart-pro-v1';
  const SHARED_ENDPOINT_KEY = 'expense.endpoint';
  const SHARED_TOKEN_KEY = 'expense.token';
  const SHARED_MY_MEMBER_KEY = 'expense.myMemberId';
  const DEFAULT_FAVS = ['7-11', '全家', '一般餐廳（實體店）', '50嵐', '新光三越', '蝦皮', 'momo', 'Uber Eats'];

  const E = window.RichartEngine;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let REG = null;
  let NCCC = null;
  let openItemIds = new Set();
  let editingFavs = false;
  let lookupTargetName = null;
  let catalogYear = '2026';
  let importBannerText = '';
  let pendingParsedTxs = [];
  let tesseractPromise = null;
  let remoteNewVersion = null;
  let cachedLedgerTxs = null;
  let cachedLedgerCards = [];
  let syncingNow = false;

  const state = loadState();

  function defaultState() {
    const today = clampDate(E.todayTaipei());
    return {
      theme: 'auto',
      date: today,
      itemsDate: today,
      dateManual: false,
      holidayOverride: null,
      // 多成員清單（與記帳本同步）與目前選取的成員 ID
      ledgerMembers: [{ id: 'me', name: '我' }],
      defaultMemberId: 'me',
      activeMember: 'me',
      myDeviceMember: '',
      // 每位成員各自獨立的台新卡狀態（不同人獨立切換方案，不混用！）
      planByMember: { me: 'pay' },
      lv2ByMember: { me: true },
      lpByMember: {},     // memberId -> { '2026-12': true }
      last4ByMember: {},  // memberId -> '8899'
      itemsByMember: {},  // memberId -> items[]
      itemsDateByMember: {},
      // 相容舊版單人欄位
      currentPlan: 'pay',
      lv2: true,
      lpMonths: {},
      ledgerLast4: '',
      favs: [...DEFAULT_FAVS],
      custom: {},
      payOverrides: {},
      pushToLedger: true,
      history: [],
      example: true,
      items: [
        { id: 1, name: '全家', amt: 120, pay: 'tspay' },
        { id: 2, name: '海底撈', amt: 1500, pay: 'card' },
        { id: 3, name: '50嵐', amt: 65, pay: 'card' },
      ],
    };
  }

  function clampDate(d) {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) d = E.todayTaipei();
    if (d < '2026-07-01') return '2026-07-01';
    if (d > '2027-12-31') return '2027-12-31';
    return d;
  }

  function getLedgerCreds() {
    try {
      return {
        endpoint: (localStorage.getItem(SHARED_ENDPOINT_KEY) || '').trim(),
        token: (localStorage.getItem(SHARED_TOKEN_KEY) || '').trim(),
      };
    } catch (e) {
      return { endpoint: '', token: '' };
    }
  }

  function setLedgerCreds(endpoint, token) {
    try {
      if (endpoint) localStorage.setItem(SHARED_ENDPOINT_KEY, endpoint.trim());
      else localStorage.removeItem(SHARED_ENDPOINT_KEY);
      if (token) localStorage.setItem(SHARED_TOKEN_KEY, token.trim());
      else localStorage.removeItem(SHARED_TOKEN_KEY);
    } catch (e) {}
  }

  function hasLedgerConnected() {
    const c = getLedgerCreds();
    return Boolean(c.endpoint && c.token);
  }

  function sanitizeItems(arr, fallback) {
    if (!Array.isArray(arr)) return fallback;
    return arr.map((it, idx) => ({
      id: Number.isSafeInteger(it.id) ? it.id : idx + 1,
      name: String(it.name || '其他一般店家'),
      amt: Math.min(999999, Math.max(0, Math.floor(Number(it.amt) || 0))),
      pay: E.PAY_MAP[it.pay] ? it.pay : 'card',
      ledgerId: it.ledgerId || null,
      sourceText: it.sourceText || '',
      crossChecked: !!it.crossChecked,
      invoiceNo: it.invoiceNo || '',
    }));
  }

  function loadState() {
    const def = defaultState();
    let sharedMyId = '';
    try { sharedMyId = localStorage.getItem(SHARED_MY_MEMBER_KEY) || ''; } catch (e) {}
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        if (sharedMyId) { def.myDeviceMember = sharedMyId; def.activeMember = sharedMyId; }
        return def;
      }
      const s = JSON.parse(raw);
      if (!s || typeof s !== 'object') return def;
      const today = clampDate(E.todayTaipei());
      const members = Array.isArray(s.ledgerMembers) && s.ledgerMembers.length
        ? s.ledgerMembers.filter(m => m && m.id).map(m => ({ id: String(m.id), name: String(m.name || m.id) }))
        : def.ledgerMembers;
      const myDev = s.myDeviceMember || sharedMyId || members[0].id;
      const active = members.some(m => m.id === s.activeMember)
        ? s.activeMember
        : (members.some(m => m.id === myDev) ? myDev : members[0].id);

      const st = {
        theme: ['light', 'dark', 'auto'].includes(s.theme) ? s.theme : 'auto',
        date: s.dateManual ? clampDate(s.date) : today,
        itemsDate: /^\d{4}-\d{2}-\d{2}$/.test(s.itemsDate) ? s.itemsDate : (s.date || today),
        dateManual: !!s.dateManual,
        holidayOverride: typeof s.holidayOverride === 'boolean' ? s.holidayOverride : null,
        ledgerMembers: members,
        defaultMemberId: s.defaultMemberId || members[0].id,
        activeMember: active,
        myDeviceMember: myDev,
        planByMember: (s.planByMember && typeof s.planByMember === 'object') ? s.planByMember : { [active]: s.currentPlan || 'pay' },
        lv2ByMember: (s.lv2ByMember && typeof s.lv2ByMember === 'object') ? s.lv2ByMember : { [active]: s.lv2 !== false },
        lpByMember: (s.lpByMember && typeof s.lpByMember === 'object') ? s.lpByMember : { [active]: s.lpMonths || {} },
        last4ByMember: (s.last4ByMember && typeof s.last4ByMember === 'object') ? s.last4ByMember : (s.ledgerLast4 ? { [active]: s.ledgerLast4 } : {}),
        itemsByMember: (s.itemsByMember && typeof s.itemsByMember === 'object') ? s.itemsByMember : {},
        itemsDateByMember: (s.itemsDateByMember && typeof s.itemsDateByMember === 'object') ? s.itemsDateByMember : {},
        currentPlan: typeof s.currentPlan === 'string' ? s.currentPlan : 'pay',
        lv2: s.lv2 !== false,
        lpMonths: s.lpMonths && typeof s.lpMonths === 'object' ? s.lpMonths : {},
        ledgerLast4: typeof s.ledgerLast4 === 'string' ? s.ledgerLast4 : '',
        favs: Array.isArray(s.favs) ? s.favs : [...DEFAULT_FAVS],
        custom: s.custom && typeof s.custom === 'object' ? s.custom : {},
        payOverrides: s.payOverrides && typeof s.payOverrides === 'object' ? s.payOverrides : {},
        pushToLedger: s.pushToLedger !== false,
        history: Array.isArray(s.history) ? s.history.slice(0, 14) : [],
        example: !!s.example,
        items: sanitizeItems(s.items, def.items),
      };
      // 將目前成員的狀態對齊頂層工作欄位
      loadActiveMemberIntoWorkingFields(st);
      return st;
    } catch (e) {
      return def;
    }
  }

  // ---- 多成員獨立工作區切換 ----
  function getActiveMemberObj() {
    return state.ledgerMembers.find(m => m.id === state.activeMember) || state.ledgerMembers[0] || { id: 'me', name: '我' };
  }

  function persistWorkingFieldsToActiveMember(st = state) {
    const mid = st.activeMember || 'me';
    st.planByMember[mid] = st.currentPlan;
    st.lv2ByMember[mid] = st.lv2;
    st.lpByMember[mid] = st.lpMonths;
    st.last4ByMember[mid] = st.ledgerLast4;
    if (!st.example) {
      st.itemsByMember[mid] = st.items;
      st.itemsDateByMember[mid] = st.itemsDate;
    }
  }

  function loadActiveMemberIntoWorkingFields(st = state) {
    const mid = st.activeMember || 'me';
    st.currentPlan = st.planByMember[mid] || 'pay';
    st.lv2 = st.lv2ByMember[mid] !== undefined ? st.lv2ByMember[mid] : true;
    st.lpMonths = st.lpByMember[mid] || {};
    st.ledgerLast4 = st.last4ByMember[mid] || '';
    if (Array.isArray(st.itemsByMember[mid])) {
      st.items = sanitizeItems(st.itemsByMember[mid], []);
      st.itemsDate = st.itemsDateByMember[mid] || st.date;
      st.example = false;
    } else if (!st.example) {
      st.items = [];
      st.itemsDate = st.date;
    }
  }

  function switchActiveMember(nextMemberId) {
    if (!nextMemberId || nextMemberId === state.activeMember) return;
    persistWorkingFieldsToActiveMember();
    state.activeMember = nextMemberId;
    openItemIds.clear();
    importBannerText = '';
    loadActiveMemberIntoWorkingFields();
    if (cachedLedgerTxs) {
      applyCachedLedgerToCurrentDate();
    }
    $('ledgerLast4Input').value = state.ledgerLast4;
    renderAll();
  }

  function saveState() {
    persistWorkingFieldsToActiveMember();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function applyTheme() {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = state.theme === 'dark' || (state.theme === 'auto' && prefersDark);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    $('themeBtn').textContent = isDark ? '☀️' : '🌙';
  }

  function getCtx(overrideDate) {
    const d = overrideDate || state.date;
    const hInfo = E.holidayInfo(REG.cal, d);
    const holiday = (!overrideDate && state.holidayOverride !== null) ? state.holidayOverride : hInfo.holiday;
    const cInfo = E.couponOf(REG, d);
    const ym = d.slice(0, 7);
    return {
      date: d,
      holiday,
      hInfo,
      lv2: state.lv2,
      lp: !!cInfo && !!state.lpMonths[ym],
      currentPlan: REG.planById[state.currentPlan] ? state.currentPlan : 'pay',
    };
  }

  // ---- 與 Google Apps Script (expense-app 後端) API 通訊 ----
  async function callLedgerApi(action, payload = {}) {
    const { endpoint, token } = getLedgerCreds();
    if (!endpoint || !token) throw new Error('尚未設定 Apps Script 網址與 Token');
    const nonce = (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({
        token,
        action,
        timestamp: Date.now(),
        nonce,
      }, payload)),
    });
    const data = await res.json();
    if (!data || !data.ok) throw new Error((data && data.error) || 'Google 記帳本回應失敗');
    return data;
  }

  function setLedgerStatus(msg, isErr = false) {
    const el = $('ledgerStatusMsg');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isErr ? 'var(--red-tx)' : 'var(--green)';
  }

  function updateCloudBtnLabel(label) {
    const btn = $('cloudSyncBtn');
    if (!btn) return;
    btn.textContent = label || (hasLedgerConnected() ? '☁ 同步' : '☁ 連帳本');
  }

  function ingestLedgerSettings(settingsObj) {
    if (!settingsObj || typeof settingsObj !== 'object') return;
    if (Array.isArray(settingsObj.cards)) {
      cachedLedgerCards = settingsObj.cards;
    }
    if (Array.isArray(settingsObj.members) && settingsObj.members.length) {
      persistWorkingFieldsToActiveMember();
      state.ledgerMembers = settingsObj.members
        .filter(m => m && m.id)
        .map(m => ({ id: String(m.id), name: String(m.name || m.id) }));
      state.defaultMemberId = settingsObj.defaultMember || state.ledgerMembers[0].id;

      // 確認這台手機預設本人與目前選取成員在清單內
      let sharedMy = '';
      try { sharedMy = localStorage.getItem(SHARED_MY_MEMBER_KEY) || ''; } catch (e) {}
      const preferred = state.myDeviceMember || sharedMy || state.defaultMemberId;
      if (!state.ledgerMembers.some(m => m.id === state.activeMember)) {
        state.activeMember = state.ledgerMembers.some(m => m.id === preferred)
          ? preferred
          : state.ledgerMembers[0].id;
      }
      if (!state.ledgerMembers.some(m => m.id === state.myDeviceMember)) {
        state.myDeviceMember = state.activeMember;
      }
      loadActiveMemberIntoWorkingFields();
      $('ledgerLast4Input').value = state.ledgerLast4;
    }
  }

  // 將快取的雲端帳本交易（僅限目前選取的這一位成員！）套用到目前檢視的日期
  function applyCachedLedgerToCurrentDate() {
    if (!cachedLedgerTxs) return 0;
    const mid = state.activeMember;
    const mapped = E.filterAndMapLedgerTransactions(REG, cachedLedgerTxs, {
      dateStr: state.date,
      ledgerCards: cachedLedgerCards,
      ledgerMembers: state.ledgerMembers,
      defaultMemberId: state.defaultMemberId,
      last4Filter: state.ledgerLast4,
      memberFilter: mid,
      customMap: state.custom,
      payOverrides: state.payOverrides,
    });

    if (state.example) {
      state.items = [];
      state.example = false;
      openItemIds.clear();
    }

    const localNonLedger = (state.itemsDate === state.date ? state.items : []).filter(it => !it.ledgerId);
    const mergedItems = [];
    const usedLocalIdx = new Set();

    let seq = 1;
    for (const cloudTx of mapped) {
      if (!cloudTx.isKnown && !REG.byName.has(cloudTx.name) && !state.custom[cloudTx.name]) {
        state.custom[cloudTx.name] = { cat: 'general', needsCat: true };
      }
      const matchIdx = localNonLedger.findIndex((loc, idx) =>
        !usedLocalIdx.has(idx) && loc.amt === cloudTx.amt && E.normalize(loc.name) === E.normalize(cloudTx.name)
      );
      if (matchIdx >= 0) usedLocalIdx.add(matchIdx);

      const existingRow = state.items.find(x => x.ledgerId === cloudTx.ledgerId);
      mergedItems.push({
        id: existingRow ? existingRow.id : (Date.now() + (seq++)),
        name: cloudTx.name,
        amt: cloudTx.amt,
        pay: cloudTx.pay,
        ledgerId: cloudTx.ledgerId,
        sourceText: cloudTx.sourceText,
        crossChecked: cloudTx.crossChecked,
        invoiceNo: cloudTx.invoiceNo,
      });
    }

    localNonLedger.forEach((loc, idx) => {
      if (!usedLocalIdx.has(idx)) mergedItems.push(loc);
    });

    state.items = mergedItems;
    state.itemsDate = state.date;
    persistWorkingFieldsToActiveMember();
    return mapped.length;
  }

  async function syncWithLedger({ scanGmail = false, silent = false } = {}) {
    if (!hasLedgerConnected()) {
      if (!silent) {
        $('settingsPanel').hidden = false;
        $('ledgerAcc').open = true;
        $('ledgerUrlInput').focus();
      }
      return;
    }
    if (syncingNow) return;
    syncingNow = true;
    updateCloudBtnLabel(scanGmail ? '掃信中…' : '同步中…');
    if (!silent) setLedgerStatus(scanGmail ? '正在掃描最新 Gmail／發票並交叉核對…' : '正在讀取 Google 記帳本…');

    try {
      // 先取一次完整清單與成員／卡片設定，確保成員名單永遠最新
      if (scanGmail) {
        const sRes = await callLedgerApi('sync', { days: 2, includeList: true });
        if (sRes.settings) ingestLedgerSettings(sRes.settings);
        if (Array.isArray(sRes.transactions) && cachedLedgerCards.length) {
          cachedLedgerTxs = sRes.transactions;
        } else {
          const listRes = await callLedgerApi('list', { includeSettings: true });
          if (listRes.settings) ingestLedgerSettings(listRes.settings);
          cachedLedgerTxs = listRes.transactions || [];
        }
      } else {
        const listRes = await callLedgerApi('list', { includeSettings: true });
        if (listRes.settings) ingestLedgerSettings(listRes.settings);
        cachedLedgerTxs = listRes.transactions || [];
      }

      const count = applyCachedLedgerToCurrentDate();
      const memberObj = getActiveMemberObj();
      const whoPrefix = state.ledgerMembers.length > 1 ? `【${memberObj.name}】` : '';
      const crossCount = state.items.filter(i => i.crossChecked).length;
      const msg = `✓ 已同步${whoPrefix} ${state.date.slice(5)} 共 ${count} 筆台新消費${crossCount ? `（${crossCount} 筆已交叉核對）` : ''}`;
      setLedgerStatus(msg, false);
      if (!silent) importBannerText = msg;
      renderAll();
    } catch (err) {
      setLedgerStatus(`同步失敗：${err.message}`, true);
      if (!silent) alert(`Google 記帳本同步失敗：${err.message}`);
    } finally {
      syncingNow = false;
      updateCloudBtnLabel();
    }
  }

  // 手動新增或貼上的消費同步送回 Google 記帳本時，明確帶入目前成員 member！
  async function pushTxToLedgerInBackground(item) {
    if (!hasLedgerConnected() || !state.pushToLedger || !(item.amt > 0) || item.pushedToLedger) return;
    item.pushedToLedger = true;
    const payWord = item.pay === 'linepay' ? 'LINE Pay'
      : item.pay === 'tspay' ? '台新Pay 信用卡'
      : item.pay === 'twqr' ? 'TWQR 信用卡'
      : '信用卡';
    const l4 = state.ledgerLast4.trim().match(/^\d{4}/);
    const l4Text = l4 ? ` 卡號末四碼${l4[0]}` : '';
    try {
      const res = await callLedgerApi('ingest', {
        source: 'notification',
        member: state.activeMember,
        merchant: item.name,
        occurredAt: state.date,
        text: `${payWord} 於 ${item.name} 消費金額 NT$${item.amt}${l4Text}`,
      });
      const first = res && Array.isArray(res.results) && res.results[0];
      if (first && first.transaction && first.transaction.id) {
        item.ledgerId = String(first.transaction.id);
        const srcs = first.transaction.sources || ['notification'];
        item.crossChecked = srcs.length >= 2;
        item.sourceText = srcs.length >= 2 ? '已與帳本交叉合併' : '已寫入記帳本';
        renderPurchases();
        saveState();
      }
    } catch (e) {
      item.pushedToLedger = false;
    }
  }

  async function init() {
    applyTheme();
    $('verBtn').textContent = `v${APP_VERSION}`;
    $('aboutVer').textContent = `v${APP_VERSION}`;

    if (location.search.includes('_upd=')) {
      const p = new URLSearchParams(location.search);
      p.delete('_upd');
      const qs = p.toString();
      try { history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash); } catch (e) {}
    }

    const inline = window.__RICHART_INLINE_DATA__;
    try {
      let rulesJson, calJson;
      if (inline && inline.rules && inline.holidays) {
        rulesJson = inline.rules;
        calJson = inline.holidays;
      } else {
        const [rulesRes, calRes] = await Promise.all([
          fetch('data/rules.json', { cache: 'no-cache' }),
          fetch('data/holidays.json', { cache: 'no-cache' }),
        ]);
        if (!rulesRes.ok || !calRes.ok) throw new Error('無法讀取規則資料');
        [rulesJson, calJson] = await Promise.all([rulesRes.json(), calRes.json()]);
      }
      REG = E.createRegistry(rulesJson, calJson);
    } catch (err) {
      const box = $('loadError');
      box.textContent = `載入失敗（${err.message}），請點右上角「設定 → 強制重抓最新版本」。`;
      box.hidden = false;
      return;
    }

    for (const [oldN, newN] of Object.entries(REG.R.renamed || {})) {
      state.items.forEach(i => { if (i.name === oldN) i.name = newN; });
      state.favs = [...new Set(state.favs.map(n => (n === oldN ? newN : n)))];
      if (state.custom[oldN]) {
        state.custom[newN] = state.custom[newN] || state.custom[oldN];
        delete state.custom[oldN];
      }
    }

    $('rulesDate').textContent = REG.R.checked || '2026/12/24';
    catalogYear = state.date.startsWith('2027') ? '2027' : '2026';

    $('inlineCurrentPlan').innerHTML = REG.plans
      .map(p => `<option value="${esc(p.id)}"${p.id === state.currentPlan ? ' selected' : ''}>${esc(p.name)}</option>`)
      .join('');
    $('newStoreCat').innerHTML = E.CATS
      .map(c => `<option value="${esc(c.id)}">${esc(c.short)}</option>`)
      .join('');

    const creds = getLedgerCreds();
    $('ledgerUrlInput').value = creds.endpoint;
    $('ledgerTokenInput').value = creds.token;
    $('ledgerLast4Input').value = state.ledgerLast4;
    $('pushBackCheck').checked = state.pushToLedger;
    if (hasLedgerConnected()) $('ledgerAcc').open = false;
    updateCloudBtnLabel();

    bindEvents();
    initShortcutGuideUrls();
    consumeUrlImports();
    renderAll();

    if (hasLedgerConnected()) {
      syncWithLedger({ scanGmail: false, silent: true });
    }

    if (inline && inline.nccc) {
      NCCC = E.prepareNccc(inline.nccc);
      renderPurchases();
      if (lookupTargetName) renderLookupResult();
    } else {
      fetch('data/nccc.json')
        .then(r => (r.ok ? r.json() : null))
        .then(json => {
          if (!json) return;
          NCCC = E.prepareNccc(json);
          renderPurchases();
          if (lookupTargetName) renderLookupResult();
        })
        .catch(() => {});
    }

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').then(reg => { reg.update().catch(() => {}); }).catch(() => {});
      checkVersionSilent();
    }
  }

  async function checkVersionSilent() {
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (info && info.appVersion && info.appVersion !== APP_VERSION) {
        remoteNewVersion = info.appVersion;
        const btn = $('verBtn');
        btn.textContent = `⬆ 更新 v${info.appVersion}`;
        btn.classList.add('has-upd');
      }
    } catch (e) {}
  }

  async function forceUpdateApp() {
    $('verBtn').textContent = '更新中…';
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } catch (e) {}
    location.replace(`${location.pathname}?_upd=${Date.now()}${location.hash}`);
  }

  async function handleVersionClick() {
    if (remoteNewVersion) { await forceUpdateApp(); return; }
    const btn = $('verBtn');
    btn.textContent = '檢查中…';
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const info = await res.json();
      if (info && info.appVersion && info.appVersion !== APP_VERSION) {
        remoteNewVersion = info.appVersion;
        if (confirm(`發現新版本 v${info.appVersion}，是否立即更新？`)) {
          await forceUpdateApp();
          return;
        }
        btn.textContent = `⬆ 更新 v${info.appVersion}`;
        btn.classList.add('has-upd');
      } else {
        btn.textContent = `✓ 最新 v${APP_VERSION}`;
        setTimeout(() => { btn.textContent = `v${APP_VERSION}`; }, 2500);
      }
    } catch (e) {
      btn.textContent = `離線 v${APP_VERSION}`;
      setTimeout(() => { btn.textContent = `v${APP_VERSION}`; }, 2500);
    }
  }

  function archivePreviousDay() {
    if (!state.items.length) return;
    const prevDate = state.itemsDate || state.date;
    const prevCalc = E.calcDay(REG, state.items, getCtx(prevDate), state.custom);
    const bestPlan = prevCalc.best ? prevCalc.best.plan : REG.planById[state.currentPlan];
    const mObj = getActiveMemberObj();
    const entry = {
      date: prevDate,
      memberId: mObj.id,
      memberName: mObj.name,
      planId: bestPlan.id,
      planName: bestPlan.name,
      pts: prevCalc.best ? prevCalc.best.sure : 0,
      totalAmt: state.items.reduce((s, i) => s + (i.amt || 0), 0),
      items: state.items.map(i => ({ name: i.name, amt: i.amt, pay: i.pay })),
    };
    state.history = [entry, ...state.history.filter(h => !(h.date === prevDate && (h.memberId || 'me') === mObj.id))].slice(0, 14);
    if (prevCalc.best && prevCalc.best.sure > 0 && E.planOpen(REG, bestPlan.id, state.date)) {
      state.currentPlan = bestPlan.id;
    }
    state.items = [];
    state.itemsDate = state.date;
    state.example = false;
    openItemIds.clear();
    if (cachedLedgerTxs) applyCachedLedgerToCurrentDate();
    renderAll();
  }

  function bindEvents() {
    $('verBtn').addEventListener('click', handleVersionClick);
    $('forceRefreshBtn').addEventListener('click', forceUpdateApp);
    $('cloudSyncBtn').addEventListener('click', () => syncWithLedger({ scanGmail: false, silent: false }));

    // 成員切換列點擊
    $('memberBar').addEventListener('click', e => {
      const btn = e.target.closest('button[data-member-id]');
      if (!btn) return;
      switchActiveMember(btn.dataset.memberId);
    });

    // 設定這台手機的預設本人
    $('myMemberSelect').addEventListener('change', e => {
      const chosen = e.target.value;
      state.myDeviceMember = chosen;
      try { localStorage.setItem(SHARED_MY_MEMBER_KEY, chosen); } catch (err) {}
      switchActiveMember(chosen);
      saveState();
      renderMemberBar();
    });

    $('ledgerLast4Input').addEventListener('change', e => {
      state.ledgerLast4 = e.target.value.trim();
      persistWorkingFieldsToActiveMember();
      if (cachedLedgerTxs) {
        state.items = [];
        applyCachedLedgerToCurrentDate();
      }
      renderAll();
    });

    $('saveLedgerBtn').addEventListener('click', () => {
      const url = $('ledgerUrlInput').value.trim();
      const tok = $('ledgerTokenInput').value.trim();
      if (!url || !tok) {
        setLedgerStatus('請填入完整的 Apps Script /exec 網址與 Token', true);
        return;
      }
      setLedgerCreds(url, tok);
      state.ledgerLast4 = $('ledgerLast4Input').value.trim();
      state.pushToLedger = $('pushBackCheck').checked;
      saveState();
      updateCloudBtnLabel();
      syncWithLedger({ scanGmail: false, silent: false });
    });

    $('scanGmailBtn').addEventListener('click', () => {
      const url = $('ledgerUrlInput').value.trim();
      const tok = $('ledgerTokenInput').value.trim();
      if (url && tok) setLedgerCreds(url, tok);
      state.ledgerLast4 = $('ledgerLast4Input').value.trim();
      state.pushToLedger = $('pushBackCheck').checked;
      saveState();
      syncWithLedger({ scanGmail: true, silent: false });
    });

    $('unlinkLedgerBtn').addEventListener('click', () => {
      setLedgerCreds('', '');
      $('ledgerUrlInput').value = '';
      $('ledgerTokenInput').value = '';
      cachedLedgerTxs = null;
      updateCloudBtnLabel();
      setLedgerStatus('已中斷 Google 記帳本連線（保留本機資料）', false);
    });

    $('pushBackCheck').addEventListener('change', e => {
      state.pushToLedger = e.target.checked;
      saveState();
    });

    $('copyExecUrlBtn').addEventListener('click', async () => {
      const { endpoint } = getLedgerCreds();
      if (!endpoint) {
        alert('請先在右上角「設定 → 連結 Google 自動記帳本」貼上並儲存您的 /exec 網址！');
        $('settingsPanel').hidden = false;
        $('ledgerAcc').open = true;
        return;
      }
      try {
        await navigator.clipboard.writeText(endpoint);
        const btn = $('copyExecUrlBtn');
        const orig = btn.textContent;
        btn.textContent = '✓ 已複製 /exec 網址';
        setTimeout(() => { btn.textContent = orig; }, 2200);
      } catch (e) {
        prompt('請複製您的 Apps Script 網址：', endpoint);
      }
    });

    $('themeBtn').addEventListener('click', () => {
      const curDark = document.documentElement.dataset.theme === 'dark';
      state.theme = curDark ? 'light' : 'dark';
      applyTheme();
      saveState();
    });

    $('settingsBtn').addEventListener('click', () => {
      const p = $('settingsPanel');
      p.hidden = !p.hidden;
      $('settingsBtn').setAttribute('aria-expanded', String(!p.hidden));
    });
    $('closeSettingsBtn').addEventListener('click', () => {
      $('settingsPanel').hidden = true;
      $('settingsBtn').setAttribute('aria-expanded', 'false');
    });

    $('inlineCurrentPlan').addEventListener('change', e => {
      state.currentPlan = e.target.value;
      renderAll();
    });

    $('markSwitchedBtn').addEventListener('click', () => {
      const dayCalc = E.calcDay(REG, state.items, getCtx(), state.custom);
      if (dayCalc.best && dayCalc.best.open) {
        state.currentPlan = dayCalc.best.plan.id;
        renderAll();
      }
    });

    $('dateInput').addEventListener('change', e => {
      if (!e.target.value) return;
      state.date = clampDate(e.target.value);
      state.dateManual = state.date !== clampDate(E.todayTaipei());
      state.holidayOverride = null;
      catalogYear = state.date.startsWith('2027') ? '2027' : '2026';
      if (cachedLedgerTxs) {
        state.items = [];
        applyCachedLedgerToCurrentDate();
      }
      renderAll();
    });

    $('todayBtn').addEventListener('click', () => {
      state.date = clampDate(E.todayTaipei());
      state.dateManual = false;
      state.holidayOverride = null;
      if (cachedLedgerTxs) {
        state.items = [];
        applyCachedLedgerToCurrentDate();
      }
      renderAll();
    });

    $('holidayCheck').addEventListener('change', e => {
      const autoH = E.holidayInfo(REG.cal, state.date).holiday;
      state.holidayOverride = e.target.checked === autoH ? null : e.target.checked;
      renderAll();
    });

    $('lv2Check').addEventListener('change', e => {
      state.lv2 = e.target.checked;
      renderAll();
    });

    $('lpCouponCheck').addEventListener('change', e => {
      state.lpMonths[state.date.slice(0, 7)] = e.target.checked;
      renderAll();
    });

    $('historyBox').addEventListener('click', e => {
      const restoreBtn = e.target.closest('button[data-hrestore]');
      if (restoreBtn) {
        const idx = Number(restoreBtn.dataset.hrestore);
        const found = state.history[idx];
        if (!found) return;
        if (found.memberId && state.ledgerMembers.some(m => m.id === found.memberId)) {
          switchActiveMember(found.memberId);
        }
        state.date = clampDate(found.date);
        state.dateManual = state.date !== clampDate(E.todayTaipei());
        state.itemsDate = state.date;
        state.example = false;
        state.items = found.items.map((it, i) => ({ id: Date.now() + i, name: it.name, amt: it.amt, pay: it.pay }));
        $('settingsPanel').hidden = true;
        renderAll();
        return;
      }
      const delBtn = e.target.closest('button[data-hdel]');
      if (delBtn) {
        const idx = Number(delBtn.dataset.hdel);
        state.history = state.history.filter((_, i) => i !== idx);
        renderAll();
      }
    });

    $('addCustomStoreBtn').addEventListener('click', () => {
      const name = $('newStoreName').value.trim();
      const msg = $('customStoreMsg');
      if (!name) return;
      const ex = REG.byName.get(name);
      if (ex && !ex.guess) {
        msg.textContent = `「${name}」已是官網正式通路。`;
        msg.hidden = false;
        return;
      }
      state.custom[name] = { cat: $('newStoreCat').value };
      $('newStoreName').value = '';
      msg.textContent = `已儲存「${name}」`;
      msg.hidden = false;
      renderAll();
    });
    $('customStoreList').addEventListener('change', e => {
      const sel = e.target.closest('select[data-cname]');
      if (!sel) return;
      state.custom[sel.dataset.cname] = { cat: sel.value };
      renderAll();
    });
    $('customStoreList').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cdel]');
      if (!btn) return;
      delete state.custom[btn.dataset.cdel];
      renderAll();
    });

    $('exportBtn').addEventListener('click', () => {
      persistWorkingFieldsToActiveMember();
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `richart-backup-${state.date}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
    $('importInput').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (parsed && typeof parsed === 'object') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
            location.reload();
          }
        } catch (err) {
          alert('備份檔案格式不正確');
        }
      };
      reader.readAsText(file);
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.id));
    });

    setupAutocomplete($('calcSearchInput'), $('calcSuggBox'), {
      allowCreate: true,
      onPick(name) {
        addPurchaseByName(name);
        $('calcSearchInput').value = '';
      },
    });
    $('calcAddBtn').addEventListener('click', () => {
      const q = $('calcSearchInput').value.trim();
      if (!q) { $('calcSearchInput').focus(); return; }
      addPurchaseByName(q);
      $('calcSearchInput').value = '';
      $('calcSuggBox').hidden = true;
    });

    setupAutocomplete($('lookupSearchInput'), $('lookupSuggBox'), {
      allowCreate: false,
      onPick(name) {
        lookupTargetName = name;
        $('lookupSearchInput').value = name;
        document.querySelectorAll('#genericLookupChips .chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
        renderLookupResult();
      },
    });
    $('lookupSearchInput').addEventListener('input', () => {
      if (!$('lookupSearchInput').value.trim()) {
        lookupTargetName = null;
        renderLookupResult();
      }
    });
    $('genericLookupChips').addEventListener('click', e => {
      const btn = e.target.closest('button[data-generic]');
      if (!btn) return;
      lookupTargetName = btn.dataset.generic;
      $('lookupSearchInput').value = lookupTargetName;
      document.querySelectorAll('#genericLookupChips .chip').forEach(c => c.setAttribute('aria-pressed', String(c === btn)));
      renderLookupResult();
    });
    $('lookupResultBox').addEventListener('click', e => {
      const favBtn = e.target.closest('button[data-lookup-fav]');
      if (favBtn) {
        toggleFav(favBtn.dataset.lookupFav);
        renderFavs();
        renderLookupResult();
        return;
      }
      const addBtn = e.target.closest('button[data-lookup-add]');
      if (addBtn) {
        addPurchaseByName(addBtn.dataset.lookupAdd, addBtn.dataset.pay || 'card');
        switchTab('tab-calc');
      }
    });

    $('editFavBtn').addEventListener('click', () => {
      editingFavs = !editingFavs;
      renderFavs();
    });
    $('resetFavBtn').addEventListener('click', () => {
      state.favs = [...DEFAULT_FAVS];
      editingFavs = false;
      renderAll();
    });
    $('favChips').addEventListener('click', e => {
      const btn = e.target.closest('button[data-fav]');
      if (!btn) return;
      if (editingFavs) {
        toggleFav(btn.dataset.fav);
        renderAll();
      } else {
        addPurchaseByName(btn.dataset.fav);
      }
    });

    $('toggleImportBtn').addEventListener('click', () => {
      const d = $('importDrawer');
      d.hidden = !d.hidden;
      if (!d.hidden && !$('importPasteView').hidden) $('importTextarea').focus();
    });
    $('closeImportBtn').addEventListener('click', () => {
      $('importDrawer').hidden = true;
    });
    $('importDrawer').addEventListener('click', async e => {
      const modeBtn = e.target.closest('button[data-imode]');
      if (modeBtn) {
        const m = modeBtn.dataset.imode;
        document.querySelectorAll('#importDrawer button[data-imode]').forEach(b => b.setAttribute('aria-pressed', String(b === modeBtn)));
        $('importPasteView').hidden = m !== 'paste';
        $('importShortcutView').hidden = m !== 'shortcut';
        return;
      }
      const copyBtn = e.target.closest('button[data-copy-url]');
      if (copyBtn) {
        const url = `${getBaseAppUrl()}?text=`;
        try {
          await navigator.clipboard.writeText(url);
          const orig = copyBtn.textContent;
          copyBtn.textContent = '✓ 已複製';
          setTimeout(() => { copyBtn.textContent = orig; }, 2000);
        } catch (err) {
          prompt('請長按複製網址：', url);
        }
      }
    });

    $('readClipboardBtn').addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.trim()) {
          $('importTextarea').value = clip;
          renderImportPreview();
        } else {
          alert('剪貼簿目前沒有文字');
        }
      } catch (err) {
        $('importTextarea').focus();
        alert('請長按下方文字框點「貼上」');
      }
    });
    $('importTextarea').addEventListener('input', renderImportPreview);
    $('clearImportTextBtn').addEventListener('click', () => {
      $('importTextarea').value = '';
      $('ocrStatusMsg').hidden = true;
      renderImportPreview();
    });
    $('confirmImportBtn').addEventListener('click', () => {
      if (!pendingParsedTxs.length) return;
      commitImportedTxs(pendingParsedTxs, '智慧匯入');
      $('importTextarea').value = '';
      $('ocrStatusMsg').hidden = true;
      $('importDrawer').hidden = true;
      renderImportPreview();
    });

    $('ocrImageInput').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      $('importDrawer').hidden = false;
      $('importPasteView').hidden = false;
      $('importShortcutView').hidden = true;
      document.querySelectorAll('#importDrawer button[data-imode]').forEach(b =>
        b.setAttribute('aria-pressed', String(b.dataset.imode === 'paste'))
      );
      const msgBox = $('ocrStatusMsg');
      msgBox.hidden = false;
      msgBox.textContent = '正在辨識截圖文字…';
      try {
        const T = await loadTesseract();
        const res = await T.recognize(file, 'chi_tra+eng', {
          logger: m => {
            if (m && m.status === 'recognizing text' && typeof m.progress === 'number') {
              msgBox.textContent = `正在辨識截圖… ${Math.round(m.progress * 100)}%`;
            }
          },
        });
        const text = (res && res.data && res.data.text) ? res.data.text.trim() : '';
        if (!text) {
          msgBox.textContent = '未辨識出文字，建議用 iPhone 相簿長按拷貝原況文字貼上。';
          return;
        }
        $('importTextarea').value = text;
        renderImportPreview();
        msgBox.textContent = pendingParsedTxs.length
          ? `✓ 抓出 ${pendingParsedTxs.length} 筆消費，請點右下角「匯入」`
          : '已讀出文字，請在下方微調為「店名 金額」格式';
      } catch (err) {
        msgBox.textContent = 'OCR 引擎載入失敗，請改用貼上文字或 iPhone 捷徑。';
      }
    });

    $('clearItemsBtn').addEventListener('click', () => {
      state.items = [];
      state.example = false;
      state.itemsDate = state.date;
      openItemIds.clear();
      renderAll();
    });
    $('calcNoticeBox').addEventListener('click', e => {
      if (e.target.closest('[data-clear-example]')) {
        state.items = [];
        state.example = false;
        state.itemsDate = state.date;
        openItemIds.clear();
        renderAll();
      } else if (e.target.closest('[data-archive-prev]')) {
        archivePreviousDay();
      } else if (e.target.closest('[data-dismiss-import]')) {
        importBannerText = '';
        renderPurchases();
      }
    });

    $('purchaseList').addEventListener('input', e => {
      if (e.target.dataset.role !== 'amt') return;
      const id = Number(e.target.closest('.item-row').dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
      if (digits !== e.target.value) e.target.value = digits;
      item.amt = Number(digits) || 0;
      state.example = false;
      state.itemsDate = state.date;
      softRefreshRow(id);
    });
    $('purchaseList').addEventListener('focusin', e => {
      if (e.target.dataset.role === 'amt') e.target.value = e.target.value.replace(/\D/g, '');
    });
    $('purchaseList').addEventListener('focusout', e => {
      if (e.target.dataset.role === 'amt') {
        if (e.target.value) {
          const n = Number(e.target.value.replace(/\D/g, ''));
          e.target.value = n ? n.toLocaleString('en-US') : '';
        }
        const id = Number(e.target.closest('.item-row').dataset.id);
        const item = state.items.find(x => x.id === id);
        if (item && !item.ledgerId && item.amt > 0) {
          pushTxToLedgerInBackground(item);
        }
      }
    });
    $('purchaseList').addEventListener('change', e => {
      if (e.target.dataset.role !== 'pay') return;
      const id = Number(e.target.closest('.item-row').dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      item.pay = e.target.value;
      if (item.ledgerId) state.payOverrides[item.ledgerId] = item.pay;
      state.example = false;
      state.itemsDate = state.date;
      renderAll();
    });

    $('purchaseList').addEventListener('click', e => {
      const row = e.target.closest('.item-row');
      if (!row) return;
      const id = Number(row.dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;

      const swBtn = e.target.closest('button[data-switch-pay]');
      if (swBtn) {
        item.pay = swBtn.dataset.switchPay;
        if (item.ledgerId) state.payOverrides[item.ledgerId] = item.pay;
        state.example = false;
        renderAll();
        return;
      }
      if (e.target.closest('button[data-more]')) {
        if (openItemIds.has(id)) openItemIds.delete(id);
        else openItemIds.add(id);
        renderPurchases();
        return;
      }
      if (e.target.closest('button[data-remove]')) {
        state.items = state.items.filter(x => x.id !== id);
        openItemIds.delete(id);
        state.example = false;
        renderAll();
        return;
      }
      const catBtn = e.target.closest('button[data-set-cat]');
      if (catBtn) {
        state.custom[item.name] = { cat: catBtn.dataset.setCat };
        renderAll();
        return;
      }
      if (e.target.closest('button[data-item-fav]')) {
        toggleFav(item.name);
        renderAll();
      }
    });

    $('catalogSeasonSwitch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cseason]');
      if (!btn) return;
      catalogYear = btn.dataset.cseason;
      renderPlanCatalog();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const nowToday = clampDate(E.todayTaipei());
      if (!state.dateManual && nowToday !== state.date) {
        state.date = nowToday;
      }
      if (hasLedgerConnected()) {
        syncWithLedger({ scanGmail: false, silent: true });
      } else {
        renderAll();
      }
    });
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      const on = btn.id === tabId;
      btn.setAttribute('aria-selected', String(on));
      $(btn.getAttribute('aria-controls')).hidden = !on;
    });
  }

  function setupAutocomplete(input, box, { allowCreate, onPick }) {
    const close = () => { box.hidden = true; box.innerHTML = ''; };
    const update = () => {
      const q = input.value.trim();
      if (!q) return close();
      const hits = E.searchMerchants(REG, q, { dateStr: state.date, customMap: state.custom, limit: 7 });
      let html = hits.map(h => {
        const m = h.merchant;
        const via = h.via && h.via !== m.name ? ` <span class="small">(${esc(h.via)})</span>` : '';
        return `<button type="button" class="sugg-item" data-pick="${esc(m.name)}">
          <span><b>${esc(m.name)}</b>${via}</span>
          <span class="small">${esc(E.kindLabel(m))}</span>
        </button>`;
      }).join('');

      if (allowCreate && !E.findMerchantExact(REG, q, state.date, state.custom)) {
        html += `<button type="button" class="sugg-item" data-create="${esc(q)}">
          <span>＋ 新增「<b>${esc(q)}</b>」</span>
          <span class="small">自訂</span>
        </button>`;
      }

      if (NCCC && !hits.some(h => h.merchant.nccc || h.merchant.excluded)) {
        const nIdx = E.ncccHits(NCCC, q);
        if (nIdx.length) {
          html += `<div class="sugg-note">聯卡小額名單有 ${E.ncccBranchCount(NCCC, nIdx)} 間「${esc(q)}」相關門市不回饋</div>`;
        }
      }
      if (!html) return close();
      box.innerHTML = html;
      box.hidden = false;
    };

    input.addEventListener('input', update);
    input.addEventListener('focus', update);
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter') {
        const first = box.querySelector('button.sugg-item');
        if (first && !box.hidden) { e.preventDefault(); first.click(); }
      }
    });
    box.addEventListener('click', e => {
      const p = e.target.closest('button[data-pick]');
      if (p) { close(); onPick(p.dataset.pick); return; }
      const c = e.target.closest('button[data-create]');
      if (c) {
        const n = c.dataset.create;
        state.custom[n] = { cat: 'general', needsCat: true };
        close();
        onPick(n);
      }
    });
    document.addEventListener('click', e => {
      if (!box.contains(e.target) && e.target !== input) close();
    });
  }

  function addPurchaseByName(rawName, forcedPay) {
    if (state.example) {
      state.items = [];
      state.example = false;
      openItemIds.clear();
    }
    state.itemsDate = state.date;
    let m = E.findMerchantExact(REG, rawName, state.date, state.custom);
    if (!m) {
      const top = E.searchMerchants(REG, rawName, { dateStr: state.date, customMap: state.custom, limit: 1 })[0];
      if (top && top.score >= 295) {
        m = top.merchant;
      } else {
        state.custom[rawName] = state.custom[rawName] || { cat: 'general', needsCat: true };
        m = E.getMerchant(REG, rawName, state.date, state.custom);
      }
    }
    const id = Date.now() + Math.floor(Math.random() * 1000);
    state.items.push({ id, name: m.name, amt: 0, pay: forcedPay || m.defaultPay || 'card' });
    if (m.needsCat) openItemIds.add(id);
    renderAll();
    const amtEl = document.getElementById(`amt-${id}`);
    if (amtEl) amtEl.focus();
  }

  function toggleFav(name) {
    state.favs = state.favs.includes(name)
      ? state.favs.filter(n => n !== name)
      : [...state.favs, name];
  }

  function getBaseAppUrl() {
    return location.protocol.startsWith('http')
      ? `${location.origin}${location.pathname}`
      : 'https://steve850520.github.io/richart-smart-switcher/';
  }

  function initShortcutGuideUrls() {
    $('ocrUrlSample').textContent = `${getBaseAppUrl()}?text=`;
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractPromise) return tesseractPromise;
    tesseractPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR 載入異常')));
      s.onerror = () => { tesseractPromise = null; reject(new Error('網路連線失敗')); };
      document.head.appendChild(s);
    });
    return tesseractPromise;
  }

  function renderImportPreview() {
    const raw = $('importTextarea').value;
    pendingParsedTxs = E.parseTransactionsText(REG, raw, { dateStr: state.date, customMap: state.custom });
    const box = $('importPreviewBox');
    const btn = $('confirmImportBtn');
    if (!raw.trim()) {
      box.innerHTML = '';
      btn.disabled = true;
      btn.textContent = '匯入';
      return;
    }
    if (!pendingParsedTxs.length) {
      box.innerHTML = '<p class="small" style="color:var(--warn)">未偵測到「店名＋金額」，例：<code>全家 120</code></p>';
      btn.disabled = true;
      btn.textContent = '匯入';
      return;
    }
    btn.disabled = false;
    btn.textContent = `匯入 ${pendingParsedTxs.length} 筆`;
    box.innerHTML = `<ul class="preview-list">${pendingParsedTxs.map(tx => {
      const payLabel = E.PAY_MAP[tx.pay] ? E.PAY_MAP[tx.pay].short : '信用卡';
      return `<li class="preview-row">
        <span><b>${esc(tx.name)}</b> <span class="small">・${esc(payLabel)}</span></span>
        <span class="num" style="color:var(--red-tx)">$${tx.amt.toLocaleString('en-US')}</span>
      </li>`;
    }).join('')}</ul>`;
  }

  function commitImportedTxs(txList, sourceName) {
    if (!txList || !txList.length) return;
    if (state.example) {
      state.items = [];
      state.example = false;
      openItemIds.clear();
    }
    state.itemsDate = state.date;
    const baseId = Date.now();
    const addedItems = [];
    txList.forEach((tx, idx) => {
      if (!tx.isKnown && !REG.byName.has(tx.name) && !state.custom[tx.name]) {
        state.custom[tx.name] = { cat: 'general', needsCat: true };
      }
      const id = baseId + idx;
      const newItem = { id, name: tx.name, amt: tx.amt, pay: E.PAY_MAP[tx.pay] ? tx.pay : 'card' };
      state.items.push(newItem);
      addedItems.push(newItem);
      const m = E.getMerchant(REG, tx.name, state.date, state.custom);
      if (m.needsCat) openItemIds.add(id);
    });
    importBannerText = `✓ 已從${sourceName}加入 ${txList.length} 筆消費`;
    renderAll();
    addedItems.forEach(it => pushTxToLedgerInBackground(it));
  }

  function consumeUrlImports() {
    if (!location.search) return;
    const params = new URLSearchParams(location.search);
    const memberParam = params.get('member') || params.get('user');
    if (memberParam) {
      const mHit = state.ledgerMembers.find(m => m.id === memberParam || m.name === memberParam);
      if (mHit) switchActiveMember(mHit.id);
    }

    const shopParam = params.get('shop') || params.get('store') || params.get('merchant') || params.get('add') || params.get('name');
    const amtParam = params.get('amt') || params.get('amount') || params.get('price');
    const payParam = params.get('pay') || params.get('payment') || '';
    const textParam = params.get('text') || params.get('ocr') || params.get('msg');

    const imported = [];
    if (shopParam && amtParam) {
      const amount = E.parseAmountString(amtParam);
      const resolved = E.resolveImportedMerchant(REG, shopParam, payParam, { dateStr: state.date, customMap: state.custom });
      if (resolved && amount > 0) {
        imported.push({ rawShop: resolved.rawShop, name: resolved.matchedName, isKnown: resolved.isKnown, amt: amount, pay: resolved.pay });
      }
    }
    if (textParam) {
      imported.push(...E.parseTransactionsText(REG, textParam, { dateStr: state.date, customMap: state.custom }));
    }
    if (shopParam || amtParam || textParam || memberParam) {
      try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {}
    }
    if (imported.length) commitImportedTxs(imported, 'iPhone 捷徑');
  }

  // ---- 畫面渲染 ----
  function renderMemberBar() {
    const bar = $('memberBar');
    const multi = state.ledgerMembers.length > 1;
    bar.hidden = !multi;
    $('myMemberRow').hidden = !multi;

    if (multi) {
      bar.innerHTML = state.ledgerMembers.map(m => {
        const isActive = m.id === state.activeMember;
        const isMe = m.id === state.myDeviceMember;
        return `<button type="button" class="member-pill${isActive ? ' active' : ''}" data-member-id="${esc(m.id)}">${isMe ? '👤 ' : ''}${esc(m.name)}</button>`;
      }).join('');

      $('myMemberSelect').innerHTML = state.ledgerMembers.map(m =>
        `<option value="${esc(m.id)}"${m.id === state.myDeviceMember ? ' selected' : ''}>${esc(m.name)}</option>`
      ).join('');
    }

    const mObj = getActiveMemberObj();
    const sampleEl = $('shortcutMemberSample');
    if (sampleEl) sampleEl.textContent = mObj.name;
  }

  function renderAll() {
    renderMemberBar();
    renderSettingsAndContext();
    renderFavs();
    const dayCalc = E.calcDay(REG, state.items, getCtx(), state.custom);
    renderVerdict(dayCalc);
    renderPurchases(dayCalc);
    if (lookupTargetName) renderLookupResult();
    renderPlanCatalog();
    saveState();
  }

  function softRefreshRow(itemId) {
    const ctx = getCtx();
    const dayCalc = E.calcDay(REG, state.items, ctx, state.custom);
    renderVerdict(dayCalc);
    const bestPlanId = dayCalc.best ? dayCalc.best.plan.id : ctx.currentPlan;
    state.items.forEach(it => {
      const row = document.querySelector(`.item-row[data-id="${it.id}"]`);
      if (!row) return;
      const res = E.itemPoints(REG, it, bestPlanId, ctx, state.custom);
      const ptsEl = row.querySelector('[data-pts]');
      if (ptsEl) ptsEl.textContent = `${res.sure} 點`;
      const hintEl = row.querySelector('[data-hints]');
      if (hintEl) hintEl.innerHTML = buildRowHintsHtml(it, res, ctx);
      if (openItemIds.has(it.id) && it.id === itemId) {
        const detEl = row.querySelector('[data-detail]');
        if (detEl) detEl.innerHTML = buildItemDetailHtml(it, res.merchant, bestPlanId, ctx);
      }
    });
    saveState();
  }

  function renderSettingsAndContext() {
    const ctx = getCtx();
    const todayStr = clampDate(E.todayTaipei());
    const [, m, d] = state.date.split('-').map(Number);
    const mObj = getActiveMemberObj();

    const tags = [];
    if (state.ledgerMembers.length > 1) tags.push(mObj.name);
    tags.push(`${m}/${d}(${E.WEEKDAY[ctx.hInfo.wd]})`);
    if (ctx.holiday) tags.push('假日');
    if (hasLedgerConnected()) tags.push('☁記帳本');
    if (!ctx.lv2) tags.push('LV1');
    if (ctx.lp) tags.push('LP券');
    $('contextDateText').textContent = tags.join('・');
    $('inlineCurrentPlan').value = ctx.currentPlan;

    $('dateInput').value = state.date;
    $('todayBtn').hidden = state.date === todayStr;
    $('holidayCheck').checked = ctx.holiday;
    $('holidayDesc').textContent = ctx.hInfo.label + (E.seasonOf(REG, state.date) ? '（已套用 2027 Chill刷 2.0 名單）' : '');

    $('lv2Check').checked = state.lv2;
    const cInfo = E.couponOf(REG, state.date);
    $('lpCouponCheck').disabled = !cInfo || !state.lv2;
    $('lpCouponCheck').checked = ctx.lp;
    $('lpCouponTitle').textContent = cInfo ? `已領 ${m} 月 LINE Pay 加碼券（+${cInfo.rate}%）` : '當月無 LINE Pay 加碼券';
    $('lpCouponDesc').textContent = cInfo ? `每月上限 ${cInfo.cap} 點` : '';

    $('historyBox').innerHTML = state.history.length
      ? state.history.map((h, idx) => {
          const who = (state.ledgerMembers.length > 1 && h.memberName) ? `${h.memberName}・` : '';
          return `<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-top:1px solid var(--line)">
            <span><b>${esc(h.date.slice(5))}</b>・${esc(who)}${esc(h.planName)}（${h.pts} 點／$${h.totalAmt.toLocaleString('en-US')}）</span>
            <span style="display:flex;gap:6px">
              <button type="button" class="btn-text accent" data-hrestore="${idx}">載入</button>
              <button type="button" class="btn-text" data-hdel="${idx}">✕</button>
            </span>
          </div>`;
        }).join('')
      : '<p class="small">尚無本機歸檔（連上 Google 記帳本後可直接改日期調閱任何一天的雲端消費）。</p>';

    const cNames = Object.keys(state.custom);
    $('customStoreList').innerHTML = cNames.length
      ? cNames.map(n => {
          const curCat = (state.custom[n] && state.custom[n].cat) || 'general';
          const opts = E.CATS.map(c => `<option value="${esc(c.id)}"${c.id === curCat ? ' selected' : ''}>${esc(c.short)}</option>`).join('');
          return `<div style="display:grid;grid-template-columns:1fr 96px auto;gap:6px;align-items:center;padding:4px 0">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(n)}</span>
            <select class="input" style="height:32px;font-size:0.84rem" data-cname="${esc(n)}">${opts}</select>
            <button type="button" class="btn btn-sm" data-cdel="${esc(n)}">✕</button>
          </div>`;
        }).join('')
      : '<p class="small">尚無自訂店家</p>';
  }

  function renderFavs() {
    $('editFavBtn').textContent = editingFavs ? '完成' : '編輯';
    $('resetFavBtn').hidden = !editingFavs;
    $('favChips').innerHTML = state.favs.map(name => {
      const label = E.stripNote(name) || name;
      return `<button type="button" class="chip" data-fav="${esc(name)}">
        <span>${esc(label)}</span>${editingFavs ? '<span>✕</span>' : ''}
      </button>`;
    }).join('');
  }

  function renderVerdict(dayCalc) {
    const hero = $('verdictHero');
    const planEl = $('verdictPlanName');
    const ptsEl = $('verdictPtsText');
    const advEl = $('verdictAdviceText');
    const doneBtn = $('markSwitchedBtn');
    const mObj = getActiveMemberObj();
    const who = state.ledgerMembers.length > 1 ? `【${mObj.name}】` : '';

    hero.classList.remove('is-switch', 'is-stay');
    doneBtn.hidden = true;

    if (dayCalc.verdict === 'empty') {
      planEl.className = 'hero-plan idle';
      planEl.textContent = `${who}尚未加入消費`;
      ptsEl.textContent = '';
      advEl.textContent = hasLedgerConnected()
        ? `今日 Google 記帳本尚無${mObj.name}的台新卡消費`
        : '輸入店家與金額，自動算 23:59 前切哪個最多點';
    } else if (dayCalc.verdict === 'no_amt') {
      planEl.className = 'hero-plan idle';
      planEl.textContent = '請輸入消費金額';
      ptsEl.textContent = '';
      advEl.textContent = '在下方明細填入金額即可算出點數';
    } else if (dayCalc.verdict === 'zero') {
      planEl.className = 'hero-plan idle';
      planEl.textContent = '各方案皆 0 點';
      ptsEl.textContent = '0 點';
      advEl.textContent = '不需切換（不回饋通路、支付不適用或未達 1 點門檻）';
    } else if (dayCalc.verdict === 'stay') {
      hero.classList.add('is-stay');
      planEl.className = 'hero-plan stay';
      planEl.textContent = `不用切（保留${dayCalc.cur.plan.name}）`;
      ptsEl.textContent = `${dayCalc.cur.sure.toLocaleString('en-US')} 點`;
      advEl.textContent = `${who}目前方案已是最高點數，省下今日切換次數`;
    } else {
      hero.classList.add('is-switch');
      const tieNames = dayCalc.ties.length > 2
        ? `${dayCalc.best.plan.name} 等`
        : dayCalc.ties.map(t => t.plan.name).join('／');
      planEl.className = 'hero-plan';
      planEl.textContent = `切 ${tieNames}`;
      ptsEl.textContent = `${dayCalc.best.sure.toLocaleString('en-US')} 點`;
      advEl.textContent = `${who}比目前「${dayCalc.cur.plan.name}」（${dayCalc.cur.sure} 點）多 +${dayCalc.diffPts} 點${dayCalc.couponCapped ? '・LP券已封頂' : ''}`;
      doneBtn.hidden = false;
    }

    const maxPts = Math.max(1, dayCalc.best ? dayCalc.best.sure : 1);
    const curId = getCtx().currentPlan;
    $('verdictRankList').innerHTML = dayCalc.rows.map(r => {
      const isTop = dayCalc.best && dayCalc.best.sure > 0 && r.sure === dayCalc.best.sure && r.open;
      const pct = Math.round((r.sure / maxPts) * 100);
      const tag = !r.open ? ' (未開放)' : r.plan.id === curId ? ' (目前)' : '';
      return `<li class="rank-row${isTop ? ' top' : ''}">
        <span>${esc(r.plan.name)}</span>
        <div class="rank-track"><div class="rank-fill" style="width:${pct}%"></div></div>
        <span class="num rank-pts">${r.sure} 點<span class="small">${esc(tag)}</span></span>
      </li>`;
    }).join('');
  }

  function buildRowHintsHtml(item, res, ctx) {
    const hints = [];
    const tip = E.betterPayTip(REG, item, ctx, state.custom);
    if (tip) {
      const txt = tip.gainPts !== null && tip.gainPts > 0
        ? `改用「${tip.payShort}」可拿 ${tip.pts} 點（+${tip.gainPts} 點）`
        : `改用「${tip.payShort}」享最高 ${E.fmtRate(tip.rate)}`;
      hints.push(`<div class="item-hint tip">
        <span>💡 ${esc(txt)}</span>
        <button type="button" class="btn-text accent" style="padding:0" data-switch-pay="${esc(tip.pay)}">改用</button>
      </div>`);
    } else if (res.warning) {
      hints.push(`<div class="item-hint warn"><span>⚠ ${esc(res.warning)}</span></div>`);
    }
    return hints.join('');
  }

  function buildItemDetailHtml(item, m, bestPlanId, ctx) {
    const out = [];
    if (item.sourceText) {
      const statusHtml = item.crossChecked
        ? `<span style="color:var(--green);font-weight:600">✓ 已交叉核對（${esc(item.sourceText)}${item.invoiceNo ? `・發票 ${esc(item.invoiceNo)}` : ''}）</span>`
        : `<span class="muted">☁ 記帳本來源：${esc(item.sourceText)}（待 Gmail／發票入帳後自動交叉核對）</span>`;
      out.push(`<div>${statusHtml}</div>`);
    }

    if (m.guess || m.custom) {
      out.push(`<div>
        <span class="small">分類（${m.guess ? '系統推測' : '自訂'}，依實際簽單為準）：</span>
        <div class="cat-pills">
          ${E.CATS.map(c => `<button type="button" class="chip" data-set-cat="${esc(c.id)}" aria-pressed="${!m.needsCat && m.catId === c.id}">${esc(c.short)}</button>`).join('')}
        </div>
      </div>`);
    }

    const warn = E.ncccWarn(NCCC, m);
    if (warn) out.push(`<div style="color:var(--warn)">⚠ ${esc(warn)}</div>`);
    if (m.note) out.push(`<div class="muted">${esc(m.note)}</div>`);

    const rows = REG.plans
      .map(p => ({ p, r: E.itemPoints(REG, item, p.id, ctx, state.custom) }))
      .filter(x => x.r.ev.sure.rate > 0 || x.r.sure > 0)
      .sort((a, b) => b.r.sure - a.r.sure || b.r.ev.sure.rate - a.r.ev.sure.rate);

    if (rows.length) {
      const summary = rows.slice(0, 4).map(x => {
        const rate = E.fmtRate(x.r.ev.sure.rate + (x.r.lpBonus > 0 ? E.couponOf(REG, ctx.date).rate : 0));
        const mark = x.p.id === bestPlanId ? '★' : '';
        return `${mark}${x.p.name} ${rate}(${x.r.sure}點)`;
      }).join(' ｜ ');
      out.push(`<div class="small">各方案：${esc(summary)}</div>`);
    }

    const isFav = state.favs.includes(m.name);
    out.push(`<div style="display:flex;justify-content:space-between;border-top:1px solid var(--line);padding-top:6px">
      <button type="button" class="btn-text" data-item-fav>${isFav ? '★ 移除常用' : '☆ 加常用'}</button>
      <button type="button" class="btn-text accent" data-remove>從試算移除</button>
    </div>`);
    return out.join('');
  }

  function renderPurchases(dayCalcInput) {
    const ctx = getCtx();
    const dayCalc = dayCalcInput || E.calcDay(REG, state.items, ctx, state.custom);
    const bestPlanId = dayCalc.best ? dayCalc.best.plan.id : ctx.currentPlan;

    $('itemCountLabel').textContent = state.items.length ? `(${state.items.length})` : '';
    $('clearItemsBtn').hidden = !state.items.length;

    let notices = '';
    if (importBannerText) {
      notices += `<div class="notice-strip notice-ok"><span>${esc(importBannerText)}</span><button type="button" class="btn-text" data-dismiss-import>✕</button></div>`;
    }
    if (!state.example && state.items.length && state.itemsDate && state.itemsDate !== state.date) {
      notices += `<div class="notice-strip notice-warn">
        <span>📅 這是 ${esc(state.itemsDate.slice(5))} 的消費紀錄</span>
        <button type="button" class="btn btn-sm" data-archive-prev>歸檔並開始今天</button>
      </div>`;
    } else if (state.example && state.items.length) {
      notices += `<div class="notice-strip notice-info">
        <span>目前為範例資料${hasLedgerConnected() ? '' : '（點右上角 ☁ 連帳本 自動帶入）'}</span>
        <button type="button" class="btn-text accent" data-clear-example>清空</button>
      </div>`;
    }
    $('calcNoticeBox').innerHTML = notices;

    if (!state.items.length) {
      $('purchaseList').innerHTML = '<p class="muted" style="text-align:center;padding:18px 0">尚無消費，請從上方輸入、點常用店家或點右上角「☁ 同步」</p>';
      return;
    }

    $('purchaseList').innerHTML = state.items.map(it => {
      const res = E.itemPoints(REG, it, bestPlanId, ctx, state.custom);
      const m = res.merchant;
      const isOpen = openItemIds.has(it.id);
      const payOpts = E.PAYS.map(p => `<option value="${esc(p.id)}"${p.id === it.pay ? ' selected' : ''}>${esc(p.short)}</option>`).join('');
      const flagTag = m.needsCat
        ? '<span class="item-tag">選分類</span>'
        : (it.crossChecked ? '<span class="item-tag" style="background:var(--green-soft);color:var(--green)">✓核對</span>' : '');

      return `<div class="item-row" data-id="${it.id}">
        <div class="item-line">
          <div class="item-name" title="${esc(m.name)}">${esc(m.shortName)}${flagTag}</div>
          <input id="amt-${it.id}" class="amt-input num" data-role="amt" type="text" inputmode="numeric" maxlength="6" placeholder="$金額" value="${it.amt ? it.amt.toLocaleString('en-US') : ''}" aria-label="${esc(m.name)} 金額">
          <select class="pay-select" data-role="pay" aria-label="付款方式">${payOpts}</select>
          <span class="num item-pts" data-pts>${res.sure} 點</span>
          <button type="button" class="more-btn" data-more aria-label="更多設定">${isOpen ? '▲' : '⋯'}</button>
        </div>
        <div data-hints>${buildRowHintsHtml(it, res, ctx)}</div>
        <div class="item-detail" data-detail ${isOpen ? '' : 'hidden'}>
          ${isOpen ? buildItemDetailHtml(it, m, bestPlanId, ctx) : ''}
        </div>
      </div>`;
    }).join('');
  }

  function renderLookupResult() {
    const box = $('lookupResultBox');
    if (!lookupTargetName) { box.innerHTML = ''; return; }
    const ctx = getCtx();
    const cmp = E.compareMerchant(REG, lookupTargetName, ctx, state.custom);
    const m = cmp.merchant;
    const isFav = state.favs.includes(m.name);
    const bestPayId = cmp.sureBest.primary ? cmp.sureBest.primary.cell.pay : (m.defaultPay || 'card');

    let heroHtml = '';
    if (cmp.sureBest.primary) {
      const byPlan = new Map();
      cmp.sureBest.combos.forEach(({ plan, cell }) => {
        if (!byPlan.has(plan.name)) byPlan.set(plan.name, []);
        byPlan.get(plan.name).push(E.PAY_MAP[cell.pay].short);
      });
      const planTitle = byPlan.size > 3 ? '不限方案' : [...byPlan.keys()].join('／');
      const payList = [...new Set(cmp.sureBest.combos.map(c => E.PAY_MAP[c.cell.pay].short))].join('／');
      const actionNote = cmp.adviceKind === 'stay'
        ? `✓ 目前已在「${cmp.curPlan.name}」，不用切換`
        : cmp.adviceKind === 'switch'
          ? `⚡ 建議切到「${cmp.sureBest.primary.plan.name}」（比目前多 +${E.fmtRateNum(cmp.diffRate)}%）`
          : '一般基本回饋';
      const overseasFeeNote = (m.overseas && bestPayId === 'card')
        ? '<div class="small" style="margin-top:4px">※ 海外刷卡另收 1.5% 手續費，扣除後淨回饋約 ' + E.fmtRateNum(Math.max(0, cmp.sureBest.rate - 1.5)) + '%（日韓用台新Pay+切Pay著刷 3.8% 免手續費）</div>'
        : '';
      const perkNote = cmp.sureBest.primary.cell.perk
        ? `<div class="small" style="color:var(--green);margin-top:4px">✨ ${esc(cmp.sureBest.primary.cell.perk)}</div>`
        : '';

      heroHtml = `<div class="lookup-hero">
        <span class="small">最划算刷法</span>
        <span class="big">${esc(planTitle)}・<span class="num">${E.fmtRate(cmp.sureBest.rate)}</span></span>
        <div style="font-size:0.9rem">付款方式：<b>${esc(payList)}</b>（${esc(actionNote)}）</div>
        ${perkNote}${overseasFeeNote}
      </div>`;
    } else {
      heroHtml = `<div class="notice-strip notice-warn">0% 無回饋（${esc(m.exWhy || '屬不回饋項目')}）</div>`;
    }

    let maybeHtml = '';
    if (cmp.maybeHigher.length) {
      const txt = cmp.maybeHigher.map(x => `${x.payShort} → 切${x.plan.name} ${E.fmtRate(x.rate)}`).join('；');
      maybeHtml = `<div class="notice-strip notice-info"><span>💡 若現場支援：${esc(txt)}</span></div>`;
    }

    const warn = E.ncccWarn(NCCC, m);
    const maxRate = cmp.allBest.rate;
    const ths = cmp.cols.map(c => `<th>${esc(E.PAY_MAP[c].short)}</th>`).join('');
    const trs = cmp.matrix.map(row => {
      const tds = row.cells.map(cell => {
        const cls = cell.sure <= 0 ? 'zero-cell' : (cell.sure === maxRate && maxRate > 0 ? 'top-cell' : '');
        return `<td class="num ${cls}">${E.fmtRate(cell.sure)}</td>`;
      }).join('');
      return `<tr><td>${esc(row.plan.name)}${!row.open ? '<span class="small">(未開)</span>' : ''}</td>${tds}</tr>`;
    }).join('');

    box.innerHTML = `<article class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div>
          <h2 style="font-size:1.15rem">${esc(m.name)}</h2>
          <span class="small">${esc(E.tagLabel(m))}</span>
        </div>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn btn-sm" data-lookup-fav="${esc(m.name)}">${isFav ? '★ 常用' : '☆ 常用'}</button>
          <button type="button" class="btn btn-sm btn-primary" data-lookup-add="${esc(m.name)}" data-pay="${esc(bestPayId)}">＋ 加入試算</button>
        </div>
      </div>
      ${heroHtml}
      ${maybeHtml}
      ${warn ? `<div class="notice-strip notice-warn">${esc(warn)}</div>` : ''}
      ${m.note ? `<p class="muted" style="margin:6px 0">${esc(m.note)}</p>` : ''}
      <details class="acc" style="margin-top:6px">
        <summary>查看完整回饋率對照表</summary>
        <div class="acc-body">
          <div class="table-wrap"><table class="matrix-table"><thead><tr><th>方案</th>${ths}</tr></thead><tbody>${trs}</tbody></table></div>
        </div>
      </details>
    </article>`;
  }

  function renderPlanCatalog() {
    document.querySelectorAll('#catalogSeasonSwitch button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.cseason === catalogYear));
    });
    const catalog = REG.R.planCatalog || [];
    const s2027 = (REG.R.chillSeasons || [])[0];

    $('planCatalogBox').innerHTML = catalog.map(p => {
      let body = '';
      if (p.name === 'Chill刷' && catalogYear === '2027' && s2027) {
        body = ['10', '5', '3.3'].map(r => `<div><b>${r}%</b>：${esc((s2027.rates[r] || []).join('、'))}</div>`).join('');
      } else {
        body = (p.channels || []).map(ch => {
          const list = ch.stores && ch.stores.length ? `：${esc(ch.stores.join('、'))}` : (ch.scope ? `：${esc(ch.scope)}` : '');
          return `<div><b>${esc(ch.name)} ${ch.rate_pct}%</b><span class="small">${list}</span></div>`;
        }).join('');
      }
      return `<details class="acc">
        <summary><span>${esc(p.name)} <span class="muted">最高 ${p.max_rate_pct}%</span></span></summary>
        <div class="acc-body">${body}</div>
      </details>`;
    }).join('');
  }

  init();
})();
