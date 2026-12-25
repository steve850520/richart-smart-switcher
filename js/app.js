/* Richart 聰明切 v2.2.0 — 極簡化前端互動層（完整保留所有計算、免打字匯入、跨日歸檔與版本檢查功能） */
(function () {
  'use strict';

  const APP_VERSION = '2.2.0';
  const STORAGE_KEY = 'richart-smart-pro-v1';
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

  const state = loadState();

  function defaultState() {
    const today = clampDate(E.todayTaipei());
    return {
      theme: 'auto',
      date: today,
      itemsDate: today,
      dateManual: false,
      holidayOverride: null,
      currentPlan: 'pay',
      lv2: true,
      lpMonths: {},
      favs: [...DEFAULT_FAVS],
      custom: {},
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

  function loadState() {
    const def = defaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const s = JSON.parse(raw);
      if (!s || typeof s !== 'object') return def;
      const today = clampDate(E.todayTaipei());
      return {
        theme: ['light', 'dark', 'auto'].includes(s.theme) ? s.theme : 'auto',
        date: s.dateManual ? clampDate(s.date) : today,
        itemsDate: /^\d{4}-\d{2}-\d{2}$/.test(s.itemsDate) ? s.itemsDate : (s.date || today),
        dateManual: !!s.dateManual,
        holidayOverride: typeof s.holidayOverride === 'boolean' ? s.holidayOverride : null,
        currentPlan: typeof s.currentPlan === 'string' ? s.currentPlan : 'pay',
        lv2: s.lv2 !== false,
        lpMonths: s.lpMonths && typeof s.lpMonths === 'object' ? s.lpMonths : {},
        favs: Array.isArray(s.favs) ? s.favs : [...DEFAULT_FAVS],
        custom: s.custom && typeof s.custom === 'object' ? s.custom : {},
        history: Array.isArray(s.history) ? s.history.slice(0, 7) : [],
        example: !!s.example,
        items: Array.isArray(s.items)
          ? s.items.map((it, idx) => ({
              id: Number.isSafeInteger(it.id) ? it.id : idx + 1,
              name: String(it.name || '其他一般店家'),
              amt: Math.min(999999, Math.max(0, Math.floor(Number(it.amt) || 0))),
              pay: E.PAY_MAP[it.pay] ? it.pay : 'card',
            }))
          : def.items,
      };
    } catch (e) {
      return def;
    }
  }

  function saveState() {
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

  async function init() {
    applyTheme();
    $('verBtn').textContent = `v${APP_VERSION}`;
    $('aboutVer').textContent = `v${APP_VERSION}`;

    // 若網址帶有強制更新後綴，順便清理網址列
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

    // 品牌更名自動遷移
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

    bindEvents();
    initShortcutGuideUrls();
    consumeUrlImports();
    renderAll();

    // 背景載入聯卡小額名單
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

    // 註冊 Service Worker 並背景靜默檢查是否有新版本
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').then(reg => { reg.update().catch(() => {}); }).catch(() => {});
      checkVersionSilent();
    }
  }

  // ---- 版本檢查與強制清除快取更新 ----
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
    const btn = $('verBtn');
    btn.textContent = '更新中…';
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
    if (remoteNewVersion) {
      await forceUpdateApp();
      return;
    }
    const btn = $('verBtn');
    btn.textContent = '檢查中…';
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const info = await res.json();
      if (info && info.appVersion && info.appVersion !== APP_VERSION) {
        remoteNewVersion = info.appVersion;
        if (confirm(`發現新版本 v${info.appVersion}（目前為 v${APP_VERSION}），是否立即更新？`)) {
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

  // ---- 跨日自動歸檔 ----
  function archivePreviousDay() {
    if (!state.items.length) return;
    const prevDate = state.itemsDate || state.date;
    const prevCalc = E.calcDay(REG, state.items, getCtx(prevDate), state.custom);
    const bestPlan = prevCalc.best ? prevCalc.best.plan : REG.planById[state.currentPlan];
    const entry = {
      date: prevDate,
      planId: bestPlan.id,
      planName: bestPlan.name,
      pts: prevCalc.best ? prevCalc.best.sure : 0,
      totalAmt: state.items.reduce((s, i) => s + (i.amt || 0), 0),
      items: state.items.map(i => ({ name: i.name, amt: i.amt, pay: i.pay })),
    };
    state.history = [entry, ...state.history.filter(h => h.date !== prevDate)].slice(0, 7);
    if (prevCalc.best && prevCalc.best.sure > 0 && E.planOpen(REG, bestPlan.id, state.date)) {
      state.currentPlan = bestPlan.id;
    }
    state.items = [];
    state.itemsDate = state.date;
    state.example = false;
    openItemIds.clear();
    renderAll();
  }

  function bindEvents() {
    $('verBtn').addEventListener('click', handleVersionClick);
    $('forceRefreshBtn').addEventListener('click', forceUpdateApp);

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
      renderAll();
    });

    $('todayBtn').addEventListener('click', () => {
      state.date = clampDate(E.todayTaipei());
      state.dateManual = false;
      state.holidayOverride = null;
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

    // 歷史紀錄還原／刪除
    $('historyBox').addEventListener('click', e => {
      const restoreBtn = e.target.closest('button[data-hrestore]');
      if (restoreBtn) {
        const d = restoreBtn.dataset.hrestore;
        const found = state.history.find(h => h.date === d);
        if (!found) return;
        state.date = clampDate(found.date);
        state.dateManual = state.date !== clampDate(E.todayTaipei());
        state.itemsDate = state.date;
        state.example = false;
        state.items = found.items.map((it, idx) => ({ id: Date.now() + idx, name: it.name, amt: it.amt, pay: it.pay }));
        $('settingsPanel').hidden = true;
        renderAll();
        return;
      }
      const delBtn = e.target.closest('button[data-hdel]');
      if (delBtn) {
        state.history = state.history.filter(h => h.date !== delBtn.dataset.hdel);
        renderAll();
      }
    });

    // 自訂店家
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

    // 備份匯出／匯入
    $('exportBtn').addEventListener('click', () => {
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

    // 主分頁切換
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.id));
    });

    // 店家搜尋自動完成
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

    // 常用店家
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

    // 免打字匯入抽屜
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
        const base = getBaseAppUrl();
        const url = copyBtn.dataset.copyUrl === 'applepay'
          ? `${base}?shop=商家&amt=金額&pay=card`
          : `${base}?text=`;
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

    // 清單通知列與明細操作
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
      if (e.target.dataset.role === 'amt' && e.target.value) {
        const n = Number(e.target.value.replace(/\D/g, ''));
        e.target.value = n ? n.toLocaleString('en-US') : '';
      }
    });
    $('purchaseList').addEventListener('change', e => {
      if (e.target.dataset.role !== 'pay') return;
      const id = Number(e.target.closest('.item-row').dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      item.pay = e.target.value;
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

    // 午夜過後回到畫面時自動推進今天日期
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || state.dateManual) return;
      const nowToday = clampDate(E.todayTaipei());
      if (nowToday !== state.date) {
        state.date = nowToday;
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
    const base = getBaseAppUrl();
    $('applePayUrlSample').textContent = `${base}?shop=商家&amt=金額&pay=card`;
    $('ocrUrlSample').textContent = `${base}?text=`;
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
    txList.forEach((tx, idx) => {
      if (!tx.isKnown && !REG.byName.has(tx.name) && !state.custom[tx.name]) {
        state.custom[tx.name] = { cat: 'general', needsCat: true };
      }
      const id = baseId + idx;
      state.items.push({ id, name: tx.name, amt: tx.amt, pay: E.PAY_MAP[tx.pay] ? tx.pay : 'card' });
      const m = E.getMerchant(REG, tx.name, state.date, state.custom);
      if (m.needsCat) openItemIds.add(id);
    });
    importBannerText = `✓ 已從${sourceName}加入 ${txList.length} 筆消費`;
    renderAll();
  }

  function consumeUrlImports() {
    if (!location.search) return;
    const params = new URLSearchParams(location.search);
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
    if (shopParam || amtParam || textParam) {
      try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {}
    }
    if (imported.length) commitImportedTxs(imported, 'iPhone 捷徑');
  }

  // ---- 畫面渲染 ----
  function renderAll() {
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

    // 單行精簡狀態文字
    const tags = [`${m}/${d}(${E.WEEKDAY[ctx.hInfo.wd]})`];
    if (ctx.holiday) tags.push('假日');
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

    // 最近 7 天歷史紀錄
    $('historyBox').innerHTML = state.history.length
      ? state.history.map(h => `<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-top:1px solid var(--line)">
          <span><b>${esc(h.date.slice(5))}</b>・${esc(h.planName)}（${h.pts} 點／$${h.totalAmt.toLocaleString('en-US')}）</span>
          <span style="display:flex;gap:6px">
            <button type="button" class="btn-text accent" data-hrestore="${esc(h.date)}">載入</button>
            <button type="button" class="btn-text" data-hdel="${esc(h.date)}">✕</button>
          </span>
        </div>`).join('')
      : '<p class="small">尚無歸檔紀錄（隔天開啟時可一鍵歸檔前日消費）。</p>';

    // 自訂店家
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

    hero.classList.remove('is-switch', 'is-stay');
    doneBtn.hidden = true;

    if (dayCalc.verdict === 'empty') {
      planEl.className = 'hero-plan idle';
      planEl.textContent = '尚未加入消費';
      ptsEl.textContent = '';
      advEl.textContent = '輸入店家與金額，自動算 23:59 前切哪個最多點';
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
      advEl.textContent = '目前方案已是最高點數，省下今日切換次數';
    } else {
      hero.classList.add('is-switch');
      const tieNames = dayCalc.ties.length > 2
        ? `${dayCalc.best.plan.name} 等`
        : dayCalc.ties.map(t => t.plan.name).join('／');
      planEl.className = 'hero-plan';
      planEl.textContent = `切 ${tieNames}`;
      ptsEl.textContent = `${dayCalc.best.sure.toLocaleString('en-US')} 點`;
      advEl.textContent = `比目前「${dayCalc.cur.plan.name}」（${dayCalc.cur.sure} 點）多 +${dayCalc.diffPts} 點${dayCalc.couponCapped ? '・LP券已封頂' : ''}`;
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
      <button type="button" class="btn-text accent" data-remove>刪除此筆</button>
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
        <span>目前為範例資料</span>
        <button type="button" class="btn-text accent" data-clear-example>清空開始記帳</button>
      </div>`;
    }
    $('calcNoticeBox').innerHTML = notices;

    if (!state.items.length) {
      $('purchaseList').innerHTML = '<p class="muted" style="text-align:center;padding:18px 0">尚無消費，請從上方輸入或點選常用店家</p>';
      return;
    }

    $('purchaseList').innerHTML = state.items.map(it => {
      const res = E.itemPoints(REG, it, bestPlanId, ctx, state.custom);
      const m = res.merchant;
      const isOpen = openItemIds.has(it.id);
      const payOpts = E.PAYS.map(p => `<option value="${esc(p.id)}"${p.id === it.pay ? ' selected' : ''}>${esc(p.short)}</option>`).join('');
      const flagTag = m.needsCat ? '<span class="item-tag">選分類</span>' : '';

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

  // ---- 查店家極簡渲染 ----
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
