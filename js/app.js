/* Richart 權益聰明切 Pro — 前端互動層（連接 js/engine.js 與 DOM / localStorage / PWA） */
(function () {
  'use strict';

  const E = window.RichartEngine;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const STORAGE_KEY = 'richart-smart-pro-v1';
  const DEFAULT_FAVS = [
    '7-11', '全家', '一般餐廳（實體店）', '50嵐', '新光三越',
    '蝦皮', 'momo', 'Uber Eats', '高鐵', 'Netflix',
  ];

  let REG = null;
  let NCCC = null;
  let openItemIds = new Set();
  let editingFavs = false;
  let lookupTargetName = null;
  let catalogYear = '2026';
  let importBannerText = '';
  let pendingParsedTxs = [];
  let tesseractPromise = null;

  const state = loadState();

  function defaultState() {
    const today = E.todayTaipei();
    return {
      theme: 'auto',
      date: clampDate(today),
      dateManual: false,
      holidayOverride: null, // null = 自動依行政院日曆表
      currentPlan: 'pay',
      lv2: true,
      lpMonths: {},
      favs: [...DEFAULT_FAVS],
      custom: {},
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
      return {
        theme: ['light', 'dark', 'auto'].includes(s.theme) ? s.theme : 'auto',
        date: s.dateManual ? clampDate(s.date) : clampDate(E.todayTaipei()),
        dateManual: !!s.dateManual,
        holidayOverride: typeof s.holidayOverride === 'boolean' ? s.holidayOverride : null,
        currentPlan: typeof s.currentPlan === 'string' ? s.currentPlan : 'pay',
        lv2: s.lv2 !== false,
        lpMonths: s.lpMonths && typeof s.lpMonths === 'object' ? s.lpMonths : {},
        favs: Array.isArray(s.favs) ? s.favs : [...DEFAULT_FAVS],
        custom: s.custom && typeof s.custom === 'object' ? s.custom : {},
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
    $('themeBtn').title = isDark ? '切換為淺色模式' : '切換為深色模式';
  }

  function getCtx() {
    const hInfo = E.holidayInfo(REG.cal, state.date);
    const holiday = state.holidayOverride === null ? hInfo.holiday : state.holidayOverride;
    const cInfo = E.couponOf(REG, state.date);
    const ym = state.date.slice(0, 7);
    return {
      date: state.date,
      holiday,
      hInfo,
      lv2: state.lv2,
      lp: !!cInfo && !!state.lpMonths[ym],
      currentPlan: REG.planById[state.currentPlan] ? state.currentPlan : 'pay',
    };
  }

  async function init() {
    applyTheme();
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
        if (!rulesRes.ok || !calRes.ok) throw new Error('無法讀取規則檔');
        [rulesJson, calJson] = await Promise.all([rulesRes.json(), calRes.json()]);
      }
      REG = E.createRegistry(rulesJson, calJson);
    } catch (err) {
      const box = $('loadError');
      box.textContent = `規則資料載入失敗（${err.message}）。請透過網址（如 GitHub Pages）或使用單一離線檔 richart-mobile-standalone.html 開啟。`;
      box.hidden = false;
      return;
    }

    // 處理更名品牌（例如可不可熟成紅茶 -> 可不可熟成茶行）
    const renamed = REG.R.renamed || {};
    for (const [oldN, newN] of Object.entries(renamed)) {
      state.items.forEach(i => { if (i.name === oldN) i.name = newN; });
      state.favs = [...new Set(state.favs.map(n => (n === oldN ? newN : n)))];
      if (state.custom[oldN]) {
        state.custom[newN] = state.custom[newN] || state.custom[oldN];
        delete state.custom[oldN];
      }
    }

    $('rulesDate').textContent = REG.R.checked || '2026/12/24';
    catalogYear = state.date.startsWith('2027') ? '2027' : '2026';

    // Populate selects
    $('currentPlanSelect').innerHTML = REG.plans
      .map(p => `<option value="${esc(p.id)}"${p.id === state.currentPlan ? ' selected' : ''}>${esc(p.name)}</option>`)
      .join('');
    $('newStoreCat').innerHTML = E.CATS
      .map(c => `<option value="${esc(c.id)}">${esc(c.short)}</option>`)
      .join('');

    bindEvents();
    initShortcutGuideUrls();
    consumeUrlImports();
    renderAll();

    // 背景非同步載入 19,794 筆聯卡小額支付名單（或直接讀取內嵌離線資料）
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

    // 註冊 Service Worker 支援離線使用
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  function bindEvents() {
    $('themeBtn').addEventListener('click', () => {
      const curDark = document.documentElement.dataset.theme === 'dark';
      state.theme = curDark ? 'light' : 'dark';
      applyTheme();
      saveState();
    });

    const toggleSettings = force => {
      const drawer = $('settingsDrawer');
      const next = typeof force === 'boolean' ? force : drawer.hidden;
      drawer.hidden = !next;
      $('settingsBtn').setAttribute('aria-expanded', String(next));
    };
    $('settingsBtn').addEventListener('click', () => toggleSettings());
    $('closeSettingsBtn').addEventListener('click', () => toggleSettings(false));
    $('quickPlanBtn').addEventListener('click', () => {
      toggleSettings(true);
      $('settingsDrawer').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    $('quickTodayBtn').addEventListener('click', () => {
      state.date = clampDate(E.todayTaipei());
      state.dateManual = false;
      state.holidayOverride = null;
      renderAll();
    });

    $('currentPlanSelect').addEventListener('change', e => {
      state.currentPlan = e.target.value;
      renderAll();
    });

    $('dateInput').addEventListener('change', e => {
      if (!e.target.value) return;
      state.date = clampDate(e.target.value);
      state.dateManual = state.date !== clampDate(E.todayTaipei());
      state.holidayOverride = null;
      catalogYear = state.date.startsWith('2027') ? '2027' : '2026';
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
      const ym = state.date.slice(0, 7);
      state.lpMonths[ym] = e.target.checked;
      renderAll();
    });

    // 自訂店家新增／修改／刪除
    $('addCustomStoreBtn').addEventListener('click', () => {
      const name = $('newStoreName').value.trim();
      const msg = $('customStoreMsg');
      if (!name) return;
      const ex = REG.byName.get(name);
      if (ex && !ex.guess) {
        msg.textContent = `「${name}」已是官網正式通路，無需自訂覆寫。`;
        msg.hidden = false;
        return;
      }
      state.custom[name] = { cat: $('newStoreCat').value };
      $('newStoreName').value = '';
      msg.textContent = `已儲存自訂店家「${name}」！`;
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
      const name = btn.dataset.cdel;
      delete state.custom[name];
      renderAll();
    });

    // 備份匯出／匯入
    $('exportBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `richart-smart-backup-${state.date}.json`;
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
          alert('JSON 格式不正確，無法匯入。');
        }
      };
      reader.readAsText(file);
    });

    // 分頁切換
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.id));
    });

    // 搜尋自動完成綁定：今日試算 & 查店家
    setupAutocomplete($('calcSearchInput'), $('calcSuggBox'), {
      allowCreate: true,
      onPick(merchantName) {
        addPurchaseByName(merchantName);
        $('calcSearchInput').value = '';
      },
    });
    $('calcAddBtn').addEventListener('click', () => {
      const q = $('calcSearchInput').value.trim();
      if (!q) {
        $('calcSearchInput').focus();
        return;
      }
      addPurchaseByName(q);
      $('calcSearchInput').value = '';
      $('calcSuggBox').hidden = true;
    });

    setupAutocomplete($('lookupSearchInput'), $('lookupSuggBox'), {
      allowCreate: false,
      onPick(merchantName) {
        lookupTargetName = merchantName;
        $('lookupSearchInput').value = merchantName;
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
      const gName = btn.dataset.generic;
      lookupTargetName = gName;
      $('lookupSearchInput').value = gName;
      document.querySelectorAll('#genericLookupChips .chip').forEach(c =>
        c.setAttribute('aria-pressed', String(c === btn))
      );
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
        const name = addBtn.dataset.lookupAdd;
        const pay = addBtn.dataset.pay || 'card';
        addPurchaseByName(name, pay);
        switchTab('tab-calc');
      }
    });

    // 常用店家互動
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
      const name = btn.dataset.fav;
      if (editingFavs) {
        toggleFav(name);
        renderAll();
      } else {
        addPurchaseByName(name);
      }
    });

    // 消費明細清單互動
    $('clearItemsBtn').addEventListener('click', () => {
      state.items = [];
      state.example = false;
      openItemIds.clear();
      renderAll();
    });
    $('calcNoticeBox').addEventListener('click', e => {
      if (e.target.closest('[data-clear-example]')) {
        state.items = [];
        state.example = false;
        openItemIds.clear();
        renderAll();
      }
      if (e.target.closest('[data-dismiss-import]')) {
        importBannerText = '';
        renderPurchases();
      }
    });

    $('purchaseList').addEventListener('input', e => {
      if (e.target.dataset.role !== 'amt') return;
      const id = Number(e.target.closest('.purchase-item').dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
      if (digits !== e.target.value) e.target.value = digits;
      item.amt = Number(digits) || 0;
      state.example = false;
      softRefreshVerdictAndRow(id);
    });

    $('purchaseList').addEventListener('focusin', e => {
      if (e.target.dataset.role === 'amt') {
        e.target.value = e.target.value.replace(/\D/g, '');
      }
    });
    $('purchaseList').addEventListener('focusout', e => {
      if (e.target.dataset.role === 'amt' && e.target.value) {
        const n = Number(e.target.value.replace(/\D/g, ''));
        e.target.value = n ? n.toLocaleString('en-US') : '';
      }
    });

    $('purchaseList').addEventListener('change', e => {
      if (e.target.dataset.role !== 'pay') return;
      const id = Number(e.target.closest('.purchase-item').dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      item.pay = e.target.value;
      state.example = false;
      renderAll();
    });

    $('purchaseList').addEventListener('click', e => {
      const rowEl = e.target.closest('.purchase-item');
      if (!rowEl) return;
      const id = Number(rowEl.dataset.id);
      const item = state.items.find(x => x.id === id);
      if (!item) return;

      const switchPayBtn = e.target.closest('button[data-switch-pay]');
      if (switchPayBtn) {
        item.pay = switchPayBtn.dataset.switchPay;
        state.example = false;
        renderAll();
        return;
      }
      const toggleBtn = e.target.closest('button[data-toggle-detail]');
      if (toggleBtn) {
        if (openItemIds.has(id)) openItemIds.delete(id);
        else openItemIds.add(id);
        renderPurchases();
        return;
      }
      const delBtn = e.target.closest('button[data-remove-item]');
      if (delBtn) {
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
      const favBtn = e.target.closest('button[data-item-fav]');
      if (favBtn) {
        toggleFav(item.name);
        renderAll();
      }
    });

    // 方案總覽年份切換
    $('catalogSeasonSwitch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cseason]');
      if (!btn) return;
      catalogYear = btn.dataset.cseason;
      renderPlanCatalog();
    });

    // 手機底部懸浮建議列捲動至看板
    $('mobileBarScrollBtn').addEventListener('click', () => {
      $('verdictSidebar').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // ---- 智慧匯入（貼上文字／剪貼簿／截圖 OCR／iPhone 捷徑教學）----
    $('openPasteModalBtn').addEventListener('click', () => {
      const p = $('smartImportPanel');
      p.hidden = !p.hidden;
      if (!p.hidden) {
        $('shortcutGuidePanel').hidden = true;
        $('importTextarea').focus();
        renderImportPreview();
      }
    });
    $('closeImportPanelBtn').addEventListener('click', () => {
      $('smartImportPanel').hidden = true;
    });
    $('openShortcutGuideBtn').addEventListener('click', () => {
      const g = $('shortcutGuidePanel');
      g.hidden = !g.hidden;
      if (!g.hidden) $('smartImportPanel').hidden = true;
    });
    $('closeShortcutGuideBtn').addEventListener('click', () => {
      $('shortcutGuidePanel').hidden = true;
    });

    $('shortcutGuidePanel').addEventListener('click', async e => {
      const btn = e.target.closest('button[data-copy-url]');
      if (!btn) return;
      const base = getBaseAppUrl();
      const url = btn.dataset.copyUrl === 'applepay'
        ? `${base}?shop=商家名稱&amt=金額數字&pay=card`
        : `${base}?text=`;
      try {
        await navigator.clipboard.writeText(url);
        const orig = btn.textContent;
        btn.textContent = '✓ 已複製！';
        setTimeout(() => { btn.textContent = orig; }, 2200);
      } catch (err) {
        prompt('請長按複製以下網址範本：', url);
      }
    });

    $('readClipboardBtn').addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.trim()) {
          $('importTextarea').value = clip;
          renderImportPreview();
        } else {
          alert('剪貼簿目前沒有文字內容，請先複製刷卡通知或明細文字。');
        }
      } catch (err) {
        $('importTextarea').focus();
        alert('iOS 瀏覽器需要您點一下下方輸入框並按「貼上」。');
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
      $('smartImportPanel').hidden = true;
      renderImportPreview();
    });

    $('ocrImageInput').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      $('smartImportPanel').hidden = false;
      $('shortcutGuidePanel').hidden = true;
      const msgBox = $('ocrStatusMsg');
      msgBox.hidden = false;
      msgBox.textContent = '🔍 正在載入繁體中文 OCR 引擎並辨識截圖（首次約需數秒，若設定 iPhone 捷徑可用原生原況文字 0.2 秒完成）…';
      try {
        const T = await loadTesseract();
        const res = await T.recognize(file, 'chi_tra+eng', {
          logger: m => {
            if (m && m.status === 'recognizing text' && typeof m.progress === 'number') {
              msgBox.textContent = `🔍 正在辨識截圖文字… ${Math.round(m.progress * 100)}%`;
            }
          },
        });
        const text = (res && res.data && res.data.text) ? res.data.text.trim() : '';
        if (!text) {
          msgBox.textContent = '⚠ 未能從圖片辨識出文字，建議改用 iPhone 照片長按「原況文字」複製貼上，或使用「iPhone 捷徑教學」做法 B。';
          return;
        }
        $('importTextarea').value = text;
        renderImportPreview();
        msgBox.textContent = pendingParsedTxs.length
          ? `✓ 截圖辨識完成！共抓出 ${pendingParsedTxs.length} 筆消費，確認無誤請點下方「＋ 匯入消費」（亦可直接微調下方文字）。`
          : '已辨識出圖片文字，但未偵測到明確的「店名＋金額」格式，您可以在下方文字框微調修正。';
      } catch (err) {
        msgBox.textContent = `⚠ 網頁版 OCR 載入失敗（${err.message}）。推薦使用 iPhone 照片直接圈選原況文字複製貼上，或設定 iPhone 捷徑！`;
      }
    });
  }

  function getBaseAppUrl() {
    if (location.protocol.startsWith('http')) {
      return `${location.origin}${location.pathname}`;
    }
    return 'https://steve850520.github.io/richart-smart-switcher/';
  }

  function initShortcutGuideUrls() {
    const base = getBaseAppUrl();
    $('applePayUrlSample').textContent = `${base}?shop=商家名稱&amt=金額數字&pay=card`;
    $('ocrUrlSample').textContent = `${base}?text=`;
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractPromise) return tesseractPromise;
    tesseractPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('Tesseract 未就緒')));
      s.onerror = () => {
        tesseractPromise = null;
        reject(new Error('無法連線至套件伺服器'));
      };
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
      btn.textContent = '＋ 匯入消費';
      return;
    }
    if (!pendingParsedTxs.length) {
      box.innerHTML = '<p class="small" style="color:var(--warn)">尚未偵測到有效的「店家＋金額」，請確認每筆包含店名與數字金額（例如：<code>全家 NT$120</code>）。</p>';
      btn.disabled = true;
      btn.textContent = '＋ 匯入消費';
      return;
    }
    btn.disabled = false;
    btn.textContent = `＋ 匯入 ${pendingParsedTxs.length} 筆消費`;
    const itemsHtml = pendingParsedTxs.map(tx => {
      const payLabel = E.PAY_MAP[tx.pay] ? E.PAY_MAP[tx.pay].short : '信用卡';
      const badge = tx.isKnown ? '✓ 已對上通路' : '自訂店家（匯入後可選分類）';
      const rawHint = tx.rawShop && tx.rawShop !== tx.name ? `<span class="small">（原字：${esc(tx.rawShop)}）</span>` : '';
      return `<li class="preview-row">
        <span><b>${esc(tx.name)}</b> ${rawHint} <span class="pill">${esc(payLabel)}</span> <span class="small">${esc(badge)}</span></span>
        <span class="num" style="color:var(--red-tx)">NT$${tx.amt.toLocaleString('en-US')}</span>
      </li>`;
    }).join('');
    box.innerHTML = `<div class="small" style="margin-bottom:4px">預覽解析結果（共 ${pendingParsedTxs.length} 筆）：</div><ul class="preview-list">${itemsHtml}</ul>`;
  }

  function commitImportedTxs(txList, sourceName) {
    if (!txList || !txList.length) return;
    if (state.example) {
      state.items = [];
      state.example = false;
      openItemIds.clear();
    }
    let baseId = Date.now();
    txList.forEach((tx, idx) => {
      if (!tx.isKnown && !REG.byName.has(tx.name) && !state.custom[tx.name]) {
        state.custom[tx.name] = { cat: 'general', needsCat: true };
      }
      const id = baseId + idx;
      state.items.push({
        id,
        name: tx.name,
        amt: tx.amt,
        pay: E.PAY_MAP[tx.pay] ? tx.pay : 'card',
      });
      const m = E.getMerchant(REG, tx.name, state.date, state.custom);
      if (m.needsCat) openItemIds.add(id);
    });
    const summary = txList.slice(0, 3).map(t => `${t.name} NT$${t.amt.toLocaleString('en-US')}`).join('、')
      + (txList.length > 3 ? ` 等 ${txList.length} 筆` : '');
    importBannerText = `✅ 已透過${sourceName}自動帶入 ${txList.length} 筆消費（${summary}）！`;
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
        imported.push({
          rawShop: resolved.rawShop,
          name: resolved.matchedName,
          isKnown: resolved.isKnown,
          amt: amount,
          pay: resolved.pay,
        });
      }
    }
    if (textParam) {
      const batch = E.parseTransactionsText(REG, textParam, { dateStr: state.date, customMap: state.custom });
      imported.push(...batch);
    }

    if (shopParam || amtParam || textParam) {
      try {
        history.replaceState(null, '', location.pathname + location.hash);
      } catch (e) {}
    }

    if (imported.length) {
      commitImportedTxs(imported, 'iPhone 捷徑');
    }
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      const on = btn.id === tabId;
      btn.setAttribute('aria-selected', String(on));
      $(btn.getAttribute('aria-controls')).hidden = !on;
    });
    const showSidebar = tabId === 'tab-calc';
    $('verdictSidebar').hidden = !showSidebar;
    $('mobileFloatBar').hidden = !showSidebar;
    $('workspace').classList.toggle('has-sidebar', showSidebar);
  }

  function setupAutocomplete(input, box, { allowCreate, onPick }) {
    const close = () => { box.hidden = true; box.innerHTML = ''; };
    const update = () => {
      const q = input.value.trim();
      if (!q) return close();
      const hits = E.searchMerchants(REG, q, { dateStr: state.date, customMap: state.custom, limit: 8 });
      let html = hits.map(h => {
        const m = h.merchant;
        const viaHtml = h.via && h.via !== m.name ? ` <span class="small">（別名：${esc(h.via)}）</span>` : '';
        return `<button type="button" class="sugg-item" data-pick="${esc(m.name)}">
          <span><b>${esc(m.name)}</b>${viaHtml}</span>
          <span class="sugg-meta">${esc(E.tagLabel(m))}</span>
        </button>`;
      }).join('');

      if (allowCreate && !E.findMerchantExact(REG, q, state.date, state.custom)) {
        html += `<button type="button" class="sugg-item" data-create="${esc(q)}">
          <span>＋ 新增清單外店家「<b>${esc(q)}</b>」</span>
          <span class="sugg-meta">自訂分類</span>
        </button>`;
      } else if (!hits.length) {
        html += `<div class="sugg-note">找不到「${esc(q)}」，可點下方通用類型（餐飲／海外／一般店家）判斷。</div>`;
      }

      if (NCCC && !hits.some(h => h.merchant.nccc || h.merchant.excluded)) {
        const nIdx = E.ncccHits(NCCC, q);
        if (nIdx.length) {
          const cnt = E.ncccBranchCount(NCCC, nIdx);
          const examples = nIdx.slice(0, 3).map(i => NCCC.names[i]).join('、');
          html += `<div class="sugg-note">⚠ 聯卡小額名單（${esc(NCCC.asOf)}）有 ${cnt} 間以「${esc(q)}」開頭的分店不回饋（例：${esc(examples)}）。</div>`;
        }
      }
      box.innerHTML = html;
      box.hidden = false;
    };

    input.addEventListener('input', update);
    input.addEventListener('focus', update);
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter') {
        const firstBtn = box.querySelector('button.sugg-item');
        if (firstBtn && !box.hidden) {
          e.preventDefault();
          firstBtn.click();
        }
      }
    });
    box.addEventListener('click', e => {
      const pickBtn = e.target.closest('button[data-pick]');
      if (pickBtn) {
        close();
        onPick(pickBtn.dataset.pick);
        return;
      }
      const createBtn = e.target.closest('button[data-create]');
      if (createBtn) {
        const newName = createBtn.dataset.create;
        state.custom[newName] = { cat: 'general', needsCat: true };
        close();
        onPick(newName);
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
    const pay = forcedPay || m.defaultPay || 'card';
    state.items.push({ id, name: m.name, amt: 0, pay });
    if (m.guess || m.custom) openItemIds.add(id);
    renderAll();
    const amtInput = document.getElementById(`amt-${id}`);
    if (amtInput) amtInput.focus();
  }

  function toggleFav(name) {
    if (state.favs.includes(name)) {
      state.favs = state.favs.filter(n => n !== name);
    } else {
      state.favs.push(name);
    }
  }

  // ---- Renderers ----
  function renderAll() {
    renderStatusAndSettings();
    renderFavs();
    const dayCalc = E.calcDay(REG, state.items, getCtx(), state.custom);
    renderVerdict(dayCalc);
    renderPurchases(dayCalc);
    if (lookupTargetName) renderLookupResult();
    renderPlanCatalog();
    saveState();
  }

  // 輸入金額時不重建整個 input，避免游標跳動
  function softRefreshVerdictAndRow(itemId) {
    const ctx = getCtx();
    const dayCalc = E.calcDay(REG, state.items, ctx, state.custom);
    renderVerdict(dayCalc);
    const bestPlanId = dayCalc.best ? dayCalc.best.plan.id : ctx.currentPlan;
    state.items.forEach(it => {
      const row = document.querySelector(`.purchase-item[data-id="${it.id}"]`);
      if (!row) return;
      const res = E.itemPoints(REG, it, bestPlanId, ctx, state.custom);
      const ptsEl = row.querySelector('[data-pts-box]');
      if (ptsEl) ptsEl.textContent = `${res.sure.toLocaleString('en-US')} 點`;
      const tipWrap = row.querySelector('[data-tip-wrap]');
      if (tipWrap) tipWrap.innerHTML = buildPayTipHtml(it, ctx);
      if (openItemIds.has(it.id) && it.id === itemId) {
        const detEl = row.querySelector('[data-detail-box]');
        if (detEl) detEl.innerHTML = buildDetailInnerHtml(it, res.merchant, bestPlanId, ctx);
      }
    });
    saveState();
  }

  function renderStatusAndSettings() {
    const ctx = getCtx();
    const todayStr = clampDate(E.todayTaipei());
    const [y, m, d] = state.date.split('-').map(Number);
    const curPlanObj = REG.planById[ctx.currentPlan];
    const curOpen = E.planOpen(REG, ctx.currentPlan, state.date);
    const season = E.seasonOf(REG, state.date);

    let pills = `<span class="pill">${m}/${d} 週${E.WEEKDAY[ctx.hInfo.wd]}${state.date !== todayStr ? '（模擬）' : ''}</span>`;
    pills += ctx.holiday
      ? `<span class="pill holiday">🎉 ${esc(ctx.hInfo.name || '假日')}・假日刷適用</span>`
      : `<span class="pill">平日</span>`;
    pills += `<span class="pill ${curOpen ? 'ok' : 'warn'}">目前方案：${esc(curPlanObj.name)}${curOpen ? '' : '（非開放期）'}</span>`;
    pills += ctx.lv2
      ? `<span class="pill">LEVEL 2 自扣</span>`
      : `<span class="pill warn">LEVEL 1（上限 1.3%）</span>`;
    if (season) pills += `<span class="pill holiday">✨ Chill刷 2.0 名單</span>`;
    if (ctx.lp) pills += `<span class="pill ok">🎫 LINE Pay 加碼券</span>`;

    $('statusTags').innerHTML = pills;
    $('quickTodayBtn').hidden = state.date === todayStr;

    $('currentPlanSelect').value = ctx.currentPlan;
    $('currentPlanWarn').textContent = curOpen
      ? ''
      : `提醒：「${curPlanObj.name}」在 ${state.date} 不在開放切換期間（${curPlanObj.open.join(' ～ ')}）。`;

    $('dateInput').value = state.date;
    $('holidayCheck').checked = ctx.holiday;
    let hDesc = `自動判斷：${ctx.hInfo.label}`;
    if (state.holidayOverride !== null) hDesc = `手動覆寫為「${ctx.holiday ? '假日' : '平日'}」（原為 ${ctx.hInfo.label}）`;
    if (!E.planOpen(REG, 'chill', state.date)) hDesc += '｜注意：此日期 Chill刷 不開放切換';
    $('holidayDesc').textContent = hDesc;

    $('lv2Check').checked = state.lv2;
    const cInfo = E.couponOf(REG, state.date);
    $('lpCouponCheck').disabled = !cInfo || !state.lv2;
    $('lpCouponCheck').checked = ctx.lp;
    $('lpCouponTitle').textContent = cInfo
      ? `已領 ${m} 月 LINE Pay 加碼券（+${cInfo.rate}%）`
      : '當月無 LINE Pay 加碼券活動';
    $('lpCouponDesc').textContent = cInfo
      ? `額外加碼 ${cInfo.rate}%（每月上限 ${cInfo.cap} 點，逐筆無條件捨去，須設定自動扣繳 LEVEL 2）`
      : '目前官方公告加碼券活動至 2027 年 3 月底止';

    // 自訂店家清單
    const cNames = Object.keys(state.custom);
    $('customStoreList').innerHTML = cNames.length
      ? cNames.map(n => {
          const curCat = (state.custom[n] && state.custom[n].cat) || 'general';
          const isOverride = REG.byName.has(n);
          const opts = E.CATS.map(c => `<option value="${esc(c.id)}"${c.id === curCat ? ' selected' : ''}>${esc(c.short)}</option>`).join('');
          return `<div class="my-store-row">
            <span><b>${esc(n)}</b> <span class="small">${isOverride ? '（覆寫推測）' : '（自訂新增）'}</span></span>
            <select class="input" style="min-height:36px" data-cname="${esc(n)}">${opts}</select>
            <button type="button" class="btn btn-sm" data-cdel="${esc(n)}">${isOverride ? '還原' : '刪除'}</button>
          </div>`;
        }).join('')
      : '<p class="small">目前尚無自訂或覆寫類型的店家。</p>';
  }

  function renderFavs() {
    $('editFavBtn').textContent = editingFavs ? '完成編輯' : '編輯';
    $('resetFavBtn').hidden = !editingFavs;
    if (!state.favs.length) {
      $('favChips').innerHTML = '<span class="small">尚無常用店家，可在「查店家」加入或點「恢復預設」。</span>';
      return;
    }
    $('favChips').innerHTML = state.favs.map(name => {
      const label = E.stripNote(name) || name;
      return `<button type="button" class="chip" data-fav="${esc(name)}">
        <span>${esc(label)}</span>${editingFavs ? '<span aria-hidden="true">✕</span>' : ''}
      </button>`;
    }).join('');
  }

  function buildPayTipHtml(item, ctx) {
    const tip = E.betterPayTip(REG, item, ctx, state.custom);
    if (!tip) return '';
    const gainText = tip.gainPts !== null && tip.gainPts > 0
      ? `可拿 <b>${tip.pts} 點</b>（多 +${tip.gainPts} 點，最高 ${E.fmtRate(tip.rate)}）`
      : `切「${esc(tip.planName)}」享最高 <b>${E.fmtRate(tip.rate)}</b>`;
    return `<div class="pay-tip-bar">
      <span>💡 改用「<b>${esc(tip.payShort)}</b>」付款${gainText}</span>
      <button type="button" class="btn btn-sm btn-outline-red" data-switch-pay="${esc(tip.pay)}">改用 ${esc(tip.payShort)}</button>
    </div>`;
  }

  function buildDetailInnerHtml(item, m, bestPlanId, ctx) {
    const parts = [];
    if (m.guess || m.custom) {
      parts.push(`<div>
        <b>設定店家回饋類型</b> <span class="small">（${m.guess ? '預設為系統推測' : '您自訂的店家'}，實際依刷卡簽單行業別為準）</span>
        <div class="cat-grid">
          ${E.CATS.map(c => {
            const on = !m.needsCat && m.catId === c.id;
            return `<button type="button" class="cat-btn" data-set-cat="${esc(c.id)}" aria-pressed="${on}">
              <b>${esc(c.short)}</b><small>${esc(c.hint)}</small>
            </button>`;
          }).join('')}
        </div>
      </div>`);
    } else {
      parts.push(`<div>類型：<b>${esc(E.tagLabel(m))}</b></div>`);
    }

    const warn = E.ncccWarn(NCCC, m);
    if (warn) parts.push(`<div class="alert alert-warn" style="margin:0">${esc(warn)}</div>`);
    if (m.note) parts.push(`<p class="muted">${esc(m.note)}</p>`);

    // 列出這筆消費在各方案的點數與回饋率
    const planRows = REG.plans.map(p => {
      const r = E.itemPoints(REG, item, p.id, ctx, state.custom);
      return { p, r };
    }).filter(x => x.r.ev.sure.rate > 0 || x.r.sure > 0)
      .sort((a, b) => b.r.sure - a.r.sure || b.r.ev.sure.rate - a.r.ev.sure.rate);

    if (planRows.length) {
      const lis = planRows.map(x => {
        const isBest = x.p.id === bestPlanId;
        const rateTxt = E.fmtRate(x.r.ev.sure.rate + (x.r.lpBonus > 0 ? E.couponOf(REG, ctx.date).rate : 0));
        return `<li style="display:flex;justify-content:space-between;padding:4px 0;border-top:1px dashed var(--line);${isBest ? 'color:var(--red-tx);font-weight:700' : ''}">
          <span>${esc(x.p.name)}（${rateTxt}・${esc(x.r.ev.sure.why)}）${isBest ? ' ★建議' : ''}</span>
          <span class="num">${x.r.sure} 點</span>
        </li>`;
      }).join('');
      parts.push(`<div><span class="small">此筆消費於各方案點數：</span><ul style="list-style:none;margin-top:4px">${lis}</ul></div>`);
    } else {
      parts.push(`<div class="muted">此筆消費在所有方案皆為 0 點（${esc(m.exWhy || '金額過低或支付方式不適用')}）。</div>`);
    }

    const isFav = state.favs.includes(m.name);
    parts.push(`<div style="display:flex;justify-content:space-between;padding-top:6px;border-top:1px solid var(--line)">
      <button type="button" class="btn-link" data-item-fav>${isFav ? '★ 從常用移除' : '☆ 加入常用店家'}</button>
      <button type="button" class="btn-link" data-remove-item>🗑 移除此筆消費</button>
    </div>`);

    return parts.join('');
  }

  function renderPurchases(dayCalcInput) {
    const ctx = getCtx();
    const dayCalc = dayCalcInput || E.calcDay(REG, state.items, ctx, state.custom);
    const bestPlanId = dayCalc.best ? dayCalc.best.plan.id : ctx.currentPlan;

    $('itemCountLabel').textContent = state.items.length ? `（共 ${state.items.length} 筆）` : '';
    $('clearItemsBtn').hidden = !state.items.length;

    let notices = '';
    if (importBannerText) {
      notices += `<div class="alert alert-ok">
        <span>${esc(importBannerText)}</span>
        <button type="button" class="btn btn-sm" data-dismiss-import>知道了</button>
      </div>`;
    }
    if (state.example && state.items.length) {
      notices += `<div class="alert alert-info">
        <span>目前顯示的是<b>範例消費</b>，可直接修改金額、清空，或點上方「📋 貼上通知／文字」匯入今日實際消費。</span>
        <button type="button" class="btn btn-sm" data-clear-example>清空範例</button>
      </div>`;
    }
    $('calcNoticeBox').innerHTML = notices;

    if (!state.items.length) {
      $('purchaseList').innerHTML = '<p class="muted" style="padding:16px 0;text-align:center">今天還沒有消費紀錄，請從上方搜尋店家或點選「常用店家捷徑」加入。</p>';
      return;
    }

    $('purchaseList').innerHTML = state.items.map(it => {
      const res = E.itemPoints(REG, it, bestPlanId, ctx, state.custom);
      const m = res.merchant;
      const isOpen = openItemIds.has(it.id);
      const payOpts = E.PAYS.map(p => `<option value="${esc(p.id)}"${p.id === it.pay ? ' selected' : ''}>${esc(p.short)}</option>`).join('');

      return `<div class="purchase-item" data-id="${it.id}">
        <div class="purchase-main">
          <div class="purchase-title">
            <span>${esc(m.shortName)}</span>
            <span class="pill">${esc(E.tagLabel(m))}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px">
            <span class="num pts-badge" data-pts-box>${res.sure.toLocaleString('en-US')} 點</span>
            <button type="button" class="btn btn-sm" data-toggle-detail aria-expanded="${isOpen}">${isOpen ? '收合 ▲' : '詳情 ▼'}</button>
          </div>
        </div>
        <div class="purchase-controls">
          <label class="money-box num">
            <span>NT$</span>
            <input id="amt-${it.id}" data-role="amt" type="text" inputmode="numeric" maxlength="6" placeholder="輸入金額" value="${it.amt ? it.amt.toLocaleString('en-US') : ''}" aria-label="${esc(m.name)} 消費金額">
          </label>
          <select class="input" style="min-height:40px" data-role="pay" aria-label="${esc(m.name)} 付款方式">${payOpts}</select>
          <button type="button" class="btn btn-sm" data-remove-item title="刪除此筆" aria-label="刪除 ${esc(m.name)}">✕</button>
        </div>
        <div data-tip-wrap>${buildPayTipHtml(it, ctx)}</div>
        <div class="purchase-detail" data-detail-box ${isOpen ? '' : 'hidden'}>
          ${isOpen ? buildDetailInnerHtml(it, m, bestPlanId, ctx) : ''}
        </div>
      </div>`;
    }).join('');
  }

  function renderVerdict(dayCalc) {
    const ctx = getCtx();
    const todayStr = clampDate(E.todayTaipei());
    const isToday = state.date === todayStr;
    const [y, m, d] = state.date.split('-').map(Number);
    const eyebrow = isToday ? '今日睡前（23:59 前）切換建議' : `${m}/${d} 模擬試算切換建議`;

    $('verdictEyebrow').textContent = eyebrow;
    $('mobileBarEyebrow').textContent = eyebrow;

    const planEl = $('verdictPlanName');
    const totalEl = $('verdictTotalLine');
    const adviceEl = $('verdictAdviceBox');
    const floatBar = $('mobileFloatBar');
    floatBar.classList.remove('stay-bar');

    if (dayCalc.verdict === 'empty') {
      planEl.className = 'verdict-plan muted-plan';
      planEl.textContent = '尚未加入消費';
      totalEl.textContent = '';
      adviceEl.className = 'verdict-advice none';
      adviceEl.textContent = '輸入今天刷卡的店家與金額，自動算出最高點數方案。';
      $('mobileBarMain').textContent = '尚未加入消費';
    } else if (dayCalc.verdict === 'no_amt') {
      planEl.className = 'verdict-plan muted-plan';
      planEl.textContent = '請輸入消費金額';
      totalEl.textContent = '';
      adviceEl.className = 'verdict-advice none';
      adviceEl.textContent = '輸入金額後即可計算台新 Point（逐筆小數點後無條件捨去）。';
      $('mobileBarMain').textContent = '請輸入消費金額';
    } else if (dayCalc.verdict === 'zero') {
      planEl.className = 'verdict-plan muted-plan';
      planEl.textContent = '各方案皆為 0 點';
      totalEl.textContent = '請留意是否為不回饋通路、小額未滿 1 點或支付方式不適用';
      adviceEl.className = 'verdict-advice none';
      adviceEl.textContent = '不需切換方案（切哪個都是 0 點）。';
      $('mobileBarMain').textContent = '各方案皆為 0 點';
    } else if (dayCalc.verdict === 'stay') {
      const curName = dayCalc.cur.plan.name;
      planEl.className = 'verdict-plan stay';
      planEl.textContent = `${curName}（不用切）`;
      totalEl.innerHTML = `共得台新 Point <b class="num" style="font-size:1.35rem;color:var(--tx)">${dayCalc.cur.sure.toLocaleString('en-US')}</b> 點`;
      adviceEl.className = 'verdict-advice stay';
      adviceEl.textContent = `✓ 您目前的方案「${curName}」已可拿滿最高點數，不需浪費今日切換次數！`;
      floatBar.classList.add('stay-bar');
      $('mobileBarMain').textContent = `不用切（保留${curName}）・${dayCalc.cur.sure} 點`;
    } else {
      const tieNames = dayCalc.ties.length > 2
        ? `${dayCalc.best.plan.name} 等 ${dayCalc.ties.length} 方案`
        : dayCalc.ties.map(t => t.plan.name).join('／');
      planEl.className = 'verdict-plan';
      planEl.textContent = tieNames;
      totalEl.innerHTML = `共得台新 Point <b class="num" style="font-size:1.4rem;color:var(--tx)">${dayCalc.best.sure.toLocaleString('en-US')}</b> 點`;
      adviceEl.className = 'verdict-advice switch';
      adviceEl.textContent = `⚡ 建議於 23:59 前切到「${dayCalc.best.plan.name}」，比目前方案「${dayCalc.cur.plan.name}」（${dayCalc.cur.sure} 點）多拿 +${dayCalc.diffPts} 點！`;
      $('mobileBarMain').textContent = `切 ${dayCalc.best.plan.name}・共 ${dayCalc.best.sure} 點（+${dayCalc.diffPts}）`;
    }

    const maxPts = Math.max(1, dayCalc.best ? dayCalc.best.sure : 1);
    $('verdictRankList').innerHTML = dayCalc.rows.map(r => {
      const isTop = dayCalc.best && dayCalc.best.sure > 0 && r.sure === dayCalc.best.sure && r.open;
      const isCur = r.plan.id === ctx.currentPlan;
      const pct = Math.round((r.sure / maxPts) * 100);
      const offNote = !r.open ? '未開放' : r.nonHolidayOff ? '非假日' : isCur ? '目前方案' : '';
      return `<li class="rank-row${isTop ? ' top' : ''}">
        <span>${esc(r.plan.name)}</span>
        <div class="rank-track"><div class="rank-fill" style="width:${pct}%"></div></div>
        <span class="num rank-pts">${r.sure.toLocaleString('en-US')} 點${offNote ? `<small>${esc(offNote)}</small>` : ''}</span>
      </li>`;
    }).join('');

    const notes = ['每日限正卡人於 Richart Life App 切換一次，當日 00:00–23:59 消費皆依最終方案計算。'];
    if (!ctx.lv2) notes.push('⚠ 目前未勾選自動扣繳（以 LEVEL 1 加碼上限 1.3% 計算）。');
    if (dayCalc.couponCapped) notes.push(`⚠ LINE Pay 加碼券已達當月上限 ${dayCalc.lpCap} 點並自動封頂。`);
    $('verdictFootnote').innerHTML = notes.map(esc).join('<br>');
  }

  // ---- 查店家渲染 ----
  function renderLookupResult() {
    const box = $('lookupResultBox');
    if (!lookupTargetName) {
      box.innerHTML = '';
      return;
    }
    const ctx = getCtx();
    const cmp = E.compareMerchant(REG, lookupTargetName, ctx, state.custom);
    const m = cmp.merchant;
    const isFav = state.favs.includes(m.name);

    const bestPayId = cmp.sureBest.primary ? cmp.sureBest.primary.cell.pay : (m.defaultPay || 'card');

    // 組裝確定最佳推薦卡片
    let sureHtml = '';
    if (cmp.sureBest.primary) {
      const byPlan = new Map();
      cmp.sureBest.combos.forEach(({ plan, cell }) => {
        if (!byPlan.has(plan.name)) byPlan.set(plan.name, []);
        byPlan.get(plan.name).push(E.PAY_MAP[cell.pay].short);
      });
      const planTitle = byPlan.size > 3 ? '任意方案皆同率' : [...byPlan.keys()].join('／');
      const payText = [...byPlan.entries()].map(([pName, pList]) =>
        byPlan.size === 1 ? `使用 <b>${esc(pList.join('／'))}</b> 付款` : `${esc(pName)}：${esc(pList.join('／'))}`
      ).join('；');
      const perk = cmp.sureBest.primary.cell.perk ? `<div class="small" style="color:var(--green);margin-top:4px">✨ ${esc(cmp.sureBest.primary.cell.perk)}</div>` : '';
      sureHtml = `<div class="best-box highlight">
        <span class="muted">確定拿得到・最划算組合</span>
        <span class="big">${esc(planTitle)}・<span class="num">${E.fmtRate(cmp.sureBest.rate)}</span></span>
        <div style="font-size:0.9rem">${payText}</div>
        ${perk}
      </div>`;
    } else {
      sureHtml = `<div class="best-box">
        <span class="muted">確定回饋</span>
        <span class="big" style="color:var(--tx2)">0%（不回饋項目）</span>
        <div class="small">${esc(m.exWhy || '此店家無回饋')}</div>
      </div>`;
    }

    // 若最佳組合不是單純刷卡，並排顯示「只能刷實體卡時」
    let cardOnlyHtml = '';
    if (cmp.cardOnly.rate !== cmp.sureBest.rate) {
      const cTitle = cmp.cardOnly.primary ? `${cmp.cardOnly.primary.plan.name}・${E.fmtRate(cmp.cardOnly.rate)}` : '0%（刷卡無回饋）';
      cardOnlyHtml = `<div class="best-box">
        <span class="muted">只能刷實體卡／Apple Pay 時</span>
        <span class="big">${esc(cTitle)}</span>
        <div class="small">${cmp.cardOnly.primary ? esc(cmp.cardOnly.primary.cell.why) : '請改用指定行動支付'}</div>
      </div>`;
    }

    // 與目前方案比較提示
    let adviceBanner = '';
    if (cmp.adviceKind === 'stay') {
      adviceBanner = `<div class="alert alert-ok">✓ 您目前的方案「<b>${esc(cmp.curPlan.name)}</b>」就是最佳方案（${E.fmtRate(cmp.sureBest.rate)}），結帳不用切！</div>`;
    } else if (cmp.adviceKind === 'switch') {
      adviceBanner = `<div class="alert alert-info">⚡ 建議切到「<b>${esc(cmp.sureBest.primary.plan.name)}</b>」（${E.fmtRate(cmp.sureBest.rate)}），比目前方案「${esc(cmp.curPlan.name)}」（${E.fmtRate(cmp.curRateUnderBestPay)}）高出 <b>+${E.fmtRateNum(cmp.diffRate)}%</b>！</div>`;
    } else if (cmp.adviceKind === 'base') {
      adviceBanner = `<div class="alert alert-warn">此通路無指定加碼，各方案一般刷卡皆為基本回饋 ${E.fmtRate(cmp.sureBest.rate)}（若現場支援台新Pay／LINE Pay 可看下方Pay著刷）。</div>`;
    }

    // 若現場支援台新Pay / TWQR / LINE Pay 可更高
    let maybeHtml = '';
    if (cmp.maybeHigher.length) {
      const items = cmp.maybeHigher.map(x =>
        `<li>若現場可刷 <b>${esc(x.payShort)}</b> → 切「<b>${esc(x.plan.name)}</b>」享 <b class="num">${E.fmtRate(x.rate)}</b>${x.perk ? `（${esc(x.perk)}）` : ''}</li>`
      ).join('');
      maybeHtml = `<div class="alert alert-info" style="display:block">
        <b>💡 若該門市現場接受以下行動支付，回饋還可以更高：</b>
        <ul style="margin-top:6px;padding-left:1.2rem">${items}</ul>
      </div>`;
    }

    const warn = E.ncccWarn(NCCC, m);
    const maxMatrixRate = cmp.allBest.rate;

    // 8 方案 × 各付款方式完整矩陣表
    const ths = cmp.cols.map(c => `<th>${esc(E.PAY_MAP[c].short)}</th>`).join('');
    const trs = cmp.matrix.map(row => {
      const badge = !row.open ? ' <span class="small">（未開放）</span>' : row.nonHolidayOff ? ' <span class="small">（非假日）</span>' : '';
      const tds = row.cells.map(cell => {
        const cls = cell.sure <= 0 ? 'zero-cell' : (cell.sure === maxMatrixRate && maxMatrixRate > 0 ? 'top-cell' : '');
        const optHint = cell.opt > cell.sure ? ` <span class="small">(${E.fmtRate(cell.opt)}?)</span>` : '';
        return `<td class="num ${cls}">${E.fmtRate(cell.sure)}${optHint}</td>`;
      }).join('');
      return `<tr><td><b>${esc(row.plan.name)}</b>${badge}</td>${tds}</tr>`;
    }).join('');

    box.innerHTML = `<article class="card">
      <div class="section-head" style="flex-wrap:wrap">
        <div>
          <h2 style="font-size:1.3rem">${esc(m.name)}</h2>
          <span class="muted">${esc(E.tagLabel(m))}</span>
        </div>
        <div style="display:flex;wrap:wrap;gap:8px">
          <button type="button" class="btn btn-sm" data-lookup-fav="${esc(m.name)}">${isFav ? '★ 已在常用' : '☆ 加入常用'}</button>
          <button type="button" class="btn btn-sm btn-primary" data-lookup-add="${esc(m.name)}" data-pay="${esc(bestPayId)}">＋ 加入今日試算</button>
        </div>
      </div>

      ${adviceBanner}
      <div class="best-grid">${sureHtml}${cardOnlyHtml}</div>
      ${maybeHtml}
      ${warn ? `<div class="alert alert-warn">${esc(warn)}</div>` : ''}
      ${m.note ? `<p class="muted" style="margin-bottom:10px">📌 ${esc(m.note)}</p>` : ''}

      <details class="acc" open>
        <summary>完整 8 大方案 × 付款方式回饋率對照表</summary>
        <div class="acc-body">
          <div class="table-wrap">
            <table class="matrix-table">
              <thead><tr><th>權益方案</th>${ths}</tr></thead>
              <tbody>${trs}</tbody>
            </table>
          </div>
          ${cmp.extraLp > 0 ? `<p class="small">※ LINE Pay 欄位已疊加當月 LINE Pay 加碼券 +${cmp.extraLp}%。</p>` : ''}
        </div>
      </details>
    </article>`;
  }

  // ---- 方案總覽渲染（支援 2026 版與 2027 Q1 Chill刷 2.0 切換）----
  function renderPlanCatalog() {
    document.querySelectorAll('#catalogSeasonSwitch button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.cseason === catalogYear));
    });

    const catalog = REG.R.planCatalog || [];
    const s2027 = (REG.R.chillSeasons || [])[0];

    $('planCatalogBox').innerHTML = catalog.map(p => {
      let periodText = `${p.period.start} ～ ${p.period.end}`;
      let channelsHtml = '';

      if (p.name === 'Chill刷' && catalogYear === '2027' && s2027) {
        periodText = `${s2027.start} ～ ${s2027.end}（Chill刷 2.0 新名單）`;
        channelsHtml = ['10', '5', '3.3'].map(rateKey => {
          const stores = (s2027.rates && s2027.rates[rateKey]) || [];
          return `<div class="channel-item">
            <div><b>Chill刷 2.0 指定品牌</b> <span class="num" style="color:var(--red-tx)">${rateKey}%</span></div>
            <div class="small" style="margin-top:4px">${esc(stores.join('、'))}</div>
          </div>`;
        }).join('');
      } else {
        channelsHtml = (p.channels || []).map(ch => {
          const stores = ch.stores && ch.stores.length
            ? `<div class="small" style="margin-top:4px">${esc(ch.stores.join('、'))}${ch.stores_complete === false ? ' 等' : ''}</div>`
            : '';
          const scope = ch.scope ? `<div class="small">適用範圍：${esc(ch.scope)}</div>` : '';
          const note = ch.note ? `<div class="small">備註：${esc(ch.note)}</div>` : '';
          const perk = ch.perk ? `<div class="small" style="color:var(--green)">✨ ${esc(ch.perk)}</div>` : '';
          return `<div class="channel-item">
            <div><b>${ch.theme ? `#${esc(ch.theme)}・` : ''}${esc(ch.name)}</b> <span class="num" style="color:var(--red-tx)">${ch.rate_pct}%</span></div>
            ${scope}${stores}${perk}${note}
          </div>`;
        }).join('');
      }

      return `<details class="acc">
        <summary>
          <span><b>${esc(p.name)}</b> <span class="pill holiday">最高 ${p.max_rate_pct}%</span></span>
          <span class="small">${esc(periodText)}</span>
        </summary>
        <div class="acc-body">
          ${p.note ? `<p class="small">${esc(p.note)}</p>` : ''}
          ${channelsHtml}
        </div>
      </details>`;
    }).join('');
  }

  init();
})();
