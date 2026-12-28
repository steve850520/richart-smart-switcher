/* Richart 聰明切 Pro — 整合核心計算與搜尋引擎（純邏輯、零 DOM 依賴，瀏覽器與 Node.js 測試共用）
 * 融合專案：
 *   1. Xuancissus/richart-point-switcher（逐筆無條件捨去點數、LEVEL 1/2、LINE Pay 加碼券、2027 Chill刷 2.0、聯卡小額名單、自訂與推測品牌）
 *   2. shuadui/shuadui.github.io（純函式架構、目前方案免切換判斷、NFKC 智慧別名搜尋、付款方式確定/可能雙層比較、2026-2027 完整辦公日曆表）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RichartEngine = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PAYS = [
    { id: 'card',      short: '信用卡',   full: '實體卡／線上刷卡／Apple Pay／Google 錢包' },
    { id: 'tspay',     short: '台新Pay',  full: '台新Pay（門市條碼）' },
    { id: 'twqr',      short: 'TWQR',     full: '台新Pay（TWQR／台灣Pay 掃碼）' },
    { id: 'linepay',   short: 'LINE Pay', full: 'LINE Pay 綁定支付' },
    { id: 'plus',      short: '全盈+Pay', full: '全盈+Pay 綁定支付' },
    { id: 'tspayplus', short: '台新Pay+', full: '台新Pay+（日韓海外跨境）' },
    { id: 'other',     short: '其他支付', full: '其他（街口、全支付、OPEN錢包、百貨自家錢包等）' },
  ];
  const PAY_MAP = Object.fromEntries(PAYS.map(p => [p.id, p]));

  const GROUPS = {
    cvs: '便利商店', food: '餐飲', drink: '手搖飲／咖啡', dept: '百貨／Outlet',
    shop: '網購電商', home: '居家／服飾', tech: '3C／家電', ent: '娛樂／訂閱',
    fit: '運動／保健', daily: '量販／生活', transit: '交通／加油', drug: '藥妝藥局',
    travel: '旅遊／海外', hotel: '指定飯店', bill: '繳費／保費', other: '一般通路',
  };

  const CATS = [
    { id: 'food',     short: '餐飲',     hint: '餐廳、飲料、速食（MCC 5811–5814）', tpl: '一般餐廳（實體店）', group: 'food' },
    { id: 'overseas', short: '海外消費', hint: '外幣或海外註冊商家',                 tpl: '海外消費（外幣或海外商家）', group: 'travel' },
    { id: 'general',  short: '一般店家', hint: '未列名百貨、網購、生活店',           tpl: '其他一般店家', group: 'other' },
    { id: 'none',     short: '沒有回饋', hint: '聯卡小額或確認無點數店家',           tpl: '萊爾富', group: 'other' },
  ];
  const CAT_BY_ID = Object.fromEntries(CATS.map(c => [c.id, c]));
  const CAT_BY_TPL = Object.assign(
    Object.fromEntries(CATS.map(c => [c.tpl, c.id])),
    { '其他手搖飲（未列名品牌）': 'food' }
  );

  const GENERIC_NAMES = new Set([
    '一般餐廳（實體店）',
    '其他手搖飲（未列名品牌）',
    '海外消費（外幣或海外商家）',
    '其他一般店家',
  ]);

  const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

  // ---- 字串正規化（融合 shuadui 的 NFKC、臺→台、去括號與標點）----
  function stripNote(s) {
    return String(s || '').replace(/\s*[(（][^)）]*[)）]/g, '').trim();
  }

  function normalize(s) {
    return String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/臺/g, '台')
      .replace(/[\s\p{P}\p{S}]/gu, '');
  }

  function fmtRate(r) {
    if (!r || r <= 0) return '0%';
    return (Math.round(r * 100) / 100) + '%';
  }

  function fmtRateNum(r) {
    return String(Math.round((r || 0) * 100) / 100);
  }

  function permille(rate) {
    return Math.round((rate || 0) * 10);
  }

  // 台新 Point 逐筆計算、小數點後無條件捨去
  function points(amt, rate) {
    const a = Math.max(0, Math.floor(Number(amt) || 0));
    if (!a || !rate || rate <= 0) return 0;
    return Math.floor((a * permille(rate)) / 1000);
  }

  // 計算特定回饋率下至少要刷多少錢才拿得到 1 點（例如 3.8% 需 NT$27、3.3% 需 NT$31、0.3% 需 NT$334）
  function minAmountForOnePoint(rate) {
    const pm = permille(rate);
    if (pm <= 0) return null;
    return Math.ceil(1000 / pm);
  }

  function todayTaipei(now) {
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now || new Date()).forEach(p => { parts[p.type] = p.value; });
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function weekday(dateStr) {
    return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  }

  // 假日判斷：整合行政院人事行政總處 2026-2027 全年日曆表（含補假與補班日）
  function holidayInfo(cal, dateStr) {
    const wd = weekday(dateStr);
    const weekend = wd === 0 || wd === 6;
    const year = Number(String(dateStr).slice(0, 4));
    const covered = !!(cal && Array.isArray(cal.years) && cal.years.includes(year));
    const work = cal && cal.workdays && cal.workdays[dateStr];
    if (work) {
      return { holiday: false, weekend, national: false, name: work, label: `${work}（補班日・週${WEEKDAY[wd]}）`, covered, wd };
    }
    const hName = cal && cal.holidays && cal.holidays[dateStr];
    if (hName) {
      return { holiday: true, weekend, national: true, name: hName, label: `${hName}（週${WEEKDAY[wd]}）`, covered, wd };
    }
    if (weekend) {
      return { holiday: true, weekend: true, national: false, name: null, label: `週末（週${WEEKDAY[wd]}）`, covered, wd };
    }
    return { holiday: false, weekend: false, national: false, name: null, label: `平日（週${WEEKDAY[wd]}）`, covered, wd };
  }

  // ---- 建立資料庫索引 ----
  function createRegistry(rulesData, calData) {
    const R = rulesData;
    const plans = R.plans.map(p => ({ id: p.id, name: p.name, open: p.open || null }));
    const planById = Object.fromEntries(plans.map(p => [p.id, p]));
    const planByName = Object.fromEntries(plans.map(p => [p.name, p]));

    const byName = new Map();
    const list = [];

    function put(namesArr, group, patch) {
      for (const raw of namesArr) {
        const name = raw.trim();
        let m = byName.get(name);
        if (!m) {
          m = { name, shortName: stripNote(name) || name, group, plans: {}, maybe: {}, kw: '', note: '' };
          byName.set(name, m);
          list.push(m);
        }
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'plans' || k === 'maybe' || k === 'added') {
            m[k] = Object.assign({}, m[k] || {}, v);
          } else if (k === 'note') {
            m.note = m.note ? m.note + ' ' + v : v;
          } else if (k === 'kw') {
            m.kw = (m.kw + ' ' + v).trim();
          } else {
            m[k] = v;
          }
        }
      }
    }

    const GUESS_NOTE = '此品牌不在台新官網明列名單內，類型依品牌常識推測，實際依刷卡簽單行業別（MCC）為準（如百貨店中櫃簽單可能歸屬百貨）。';
    const ncccAsOf = (R.nccc && R.nccc.asOf) || '2026/11/30';

    for (const b of R.blocks) {
      if (b.type === 'stores') {
        for (const item of b.items) {
          const patch = Object.assign({}, item);
          const names = patch.names;
          delete patch.names;
          delete patch.group;
          if (patch.note && R.texts && R.texts.chill) {
            patch.note = patch.note.replace('{chill}', R.texts.chill);
          }
          put(names, item.group, patch);
        }
      } else if (b.type === 'ncccChains') {
        const tpl = byName.get('萊爾富');
        for (const [name, n, kw = '', keys] of b.items) {
          const m = Object.assign({}, tpl, {
            name,
            shortName: stripNote(name) || name,
            group: b.group,
            kw: `${kw} ${b.group}`.trim(),
            guess: true,
            nccc: n,
            ncccKeys: keys,
            catId: 'none',
            defaultPay: 'card',
            exWhy: '在聯卡中心小額支付名單上，預設屬不回饋項目',
            note: `聯卡中心「小額支付平台通路名單」（${ncccAsOf}）共有 ${n} 間此品牌分店；台新規定小額支付平台消費不回饋，故預設為 0 點。若該分店非小額支付並實測有回饋，可手動更改類型。`,
          });
          byName.set(name, m);
          list.push(m);
        }
      } else if (b.type === 'guesses') {
        const tpl = byName.get(b.template);
        for (const [name, kw = ''] of b.items) {
          if (byName.has(name)) continue;
          const m = Object.assign({}, tpl, {
            name,
            shortName: stripNote(name) || name,
            group: b.group || tpl.group,
            kw: `${kw} ${tpl.kw || ''}`.trim(),
            guess: true,
            catId: CAT_BY_TPL[b.template] || 'general',
            defaultPay: tpl.defaultPay || 'card',
            note: GUESS_NOTE + (tpl.note ? ' ' + tpl.note : ''),
          });
          byName.set(name, m);
          list.push(m);
        }
      }
    }

    // 處理 Chill刷 季度切換（如 2027/01/01–2027/03/31 Chill刷 2.0）
    const seasons = (R.chillSeasons || []).map(s => ({
      start: s.start,
      end: s.end,
      offNote: s.offNote || '',
      food: s.food || [],
      ncccKeys: s.ncccKeys || {},
      notes: s.notes || {},
      rateMap: new Map(
        Object.entries(s.rates || {}).flatMap(([rateStr, names]) => names.map(n => [n, Number(rateStr)]))
      ),
    }));

    // LINE Pay 加碼券區間
    const coupons = [
      { start: R.coupon.start, end: R.coupon.end, rate: R.rates.coupon, cap: R.coupon.cap },
      ...(R.coupon.later || []),
    ];

    // 別名索引：正規化別名 -> 對應的商家名稱陣列
    const aliasMap = new Map();
    for (const [alias, targets] of Object.entries(R.aliases || {})) {
      const k = normalize(alias);
      if (!k) continue;
      const existing = aliasMap.get(k) || [];
      for (const t of targets) {
        if (!existing.some(e => e.target === t)) {
          existing.push({ alias, target: t });
        }
      }
      aliasMap.set(k, existing);
    }

    return {
      R,
      cal: calData,
      plans,
      planById,
      planByName,
      byName,
      list,
      seasons,
      coupons,
      aliasMap,
    };
  }

  function planOpen(reg, planId, dateStr) {
    const p = reg.planById[planId];
    if (!p || !p.open) return true;
    return dateStr >= p.open[0] && dateStr <= p.open[1];
  }

  function couponOf(reg, dateStr) {
    return reg.coupons.find(c => dateStr >= c.start && dateStr <= c.end) || null;
  }

  function seasonOf(reg, dateStr) {
    return reg.seasons.find(s => dateStr >= s.start && dateStr <= s.end) || null;
  }

  const CUSTOM_NOTE = '此店家的回饋類型由您自訂，實際回饋仍以刷卡簽單行業別為準。';

  // 取得不含季度變化的店家物件
  function baseMerchantOf(reg, name, customMap = {}) {
    const base = reg.byName.get(name);
    if (base && !base.guess) return base;
    const c = customMap && customMap[name];
    if (c) {
      const cat = CAT_BY_ID[c.cat] || CAT_BY_ID.general;
      const tpl = reg.byName.get(cat.tpl);
      return Object.assign({}, tpl, {
        name,
        shortName: stripNote(name) || name,
        group: cat.group,
        kw: `${base ? base.kw : ''} ${tpl.kw || ''}`.trim(),
        guess: false,
        custom: true,
        created: !base,
        catId: cat.id,
        needsCat: !!c.needsCat,
        defaultPay: tpl.defaultPay || 'card',
        note: CUSTOM_NOTE + (tpl.note ? ' ' + tpl.note : ''),
      });
    }
    if (base) return base;
    const fallback = reg.byName.get('其他一般店家');
    return Object.assign({}, fallback, {
      name,
      shortName: stripNote(name) || name,
      custom: true,
      created: true,
      catId: 'general',
      defaultPay: 'card',
      note: CUSTOM_NOTE,
    });
  }

  // 取得指定日期下套用季度名單（如 2027 Chill刷 2.0）後的店家物件
  function getMerchant(reg, name, dateStr, customMap = {}) {
    const s = seasonOf(reg, dateStr);
    const sRate = s && s.rateMap.get(name);
    const m = sRate ? (reg.byName.get(name) || baseMerchantOf(reg, name, customMap)) : baseMerchantOf(reg, name, customMap);
    if (!s || (!sRate && (!m.plans || m.plans.chill == null))) return m;

    const nextPlans = Object.assign({}, m.plans);
    delete nextPlans.chill;
    const chillText = (reg.R.texts && reg.R.texts.chill) || '';

    if (sRate) {
      nextPlans.chill = sRate;
      const ownNote = m.guess ? '' : String(m.note || '').replace(chillText, '').trim();
      return Object.assign({}, m, {
        plans: nextPlans,
        guess: false,
        nccc: undefined,
        excluded: false,
        exWhy: undefined,
        ncccKey: s.ncccKeys[name] || m.ncccKey,
        note: [chillText, s.notes[name], ownNote].filter(Boolean).join(' '),
      });
    }
    // 該季從 Chill刷 名單移除
    if (s.food.includes(name)) {
      nextPlans.food = 3.3;
      return Object.assign({}, m, {
        plans: nextPlans,
        note: `${s.offNote}比照未列名餐飲／手搖飲，可算好饗刷。`,
      });
    }
    return Object.assign({}, m, {
      plans: nextPlans,
      note: [s.offNote, String(m.note || '').replace(chillText, '').trim()].filter(Boolean).join(' '),
    });
  }

  function allMerchants(reg, dateStr, customMap = {}) {
    const customOnly = Object.keys(customMap || {})
      .filter(n => !reg.byName.has(n))
      .map(n => getMerchant(reg, n, dateStr, customMap));
    return [...reg.list.map(m => getMerchant(reg, m.name, dateStr, customMap)), ...customOnly];
  }

  function sourceLabel(m) {
    if (m.custom) return '自訂';
    if (m.nccc) return '聯卡小額名單';
    if (m.guess) return '推測';
    if (GENERIC_NAMES.has(m.name)) return '通用類型';
    return '官網通路';
  }

  function kindLabel(m) {
    if (m.guess || m.custom) {
      return m.needsCat ? '未分類' : (CAT_BY_ID[m.catId] || CAT_BY_ID.general).short;
    }
    if (GENERIC_NAMES.has(m.name)) {
      return (CAT_BY_ID[CAT_BY_TPL[m.name]] || CAT_BY_ID.general).short;
    }
    return GROUPS[m.group] || '其他';
  }

  function tagLabel(m) {
    const src = sourceLabel(m);
    return src ? `${kindLabel(m)}・${src}` : kindLabel(m);
  }

  // ---- 智慧搜尋（融合 shuadui 正規化別名評分 + xuancissus 關鍵字與類別搜尋）----
  function searchMerchants(reg, query, { dateStr, customMap = {}, limit = 10 } = {}) {
    const d = dateStr || reg.R.period.start;
    const qRaw = String(query || '').trim();
    const q = normalize(qRaw);
    if (!q) return [];

    const all = allMerchants(reg, d, customMap);
    const byNameNow = new Map(all.map(m => [m.name, m]));
    const scored = new Map();

    const record = (m, score, via = null) => {
      if (!m) return;
      const prev = scored.get(m.name);
      if (!prev || score > prev.score) {
        scored.set(m.name, { merchant: m, score, via });
      }
    };

    // 1. 別名命中
    for (const [aliasKey, entries] of reg.aliasMap.entries()) {
      let s = 0;
      if (aliasKey === q) s = 295;
      else if (aliasKey.startsWith(q)) s = 210 - Math.min(aliasKey.length, 40);
      else if (q.length >= 2 && aliasKey.includes(q)) s = 140 - Math.min(aliasKey.length, 40);
      else if (aliasKey.length >= 2 && q.includes(aliasKey)) s = 95;
      if (s > 0) {
        for (const e of entries) {
          const m = byNameNow.get(e.target);
          if (m) record(m, s, e.alias);
        }
      }
    }

    // 2. 店名、去括號簡稱、關鍵字與分類命中
    for (const m of all) {
      const kFull = normalize(m.name);
      const kShort = normalize(m.shortName);
      const kwNorm = normalize(`${m.kw || ''} ${GROUPS[m.group] || ''}`);

      if (kShort === q || kFull === q) {
        record(m, 300, null);
      } else if (kShort.startsWith(q) || kFull.startsWith(q)) {
        record(m, 240 - Math.min(kShort.length, 50), null);
      } else if (kShort.includes(q) || kFull.includes(q)) {
        record(m, 160 - Math.min(kShort.length, 50), null);
      } else if (kShort.length >= 2 && q.includes(kShort)) {
        // 反向包含：如輸入「新光三越信義新天地A11」命中「新光三越」
        record(m, 90 + Math.min(kShort.length, 20), null);
      } else if (kwNorm.includes(q)) {
        record(m, 70, null);
      }
    }

    return [...scored.values()]
      .sort((a, b) => b.score - a.score || a.merchant.name.localeCompare(b.merchant.name, 'zh-Hant'))
      .slice(0, limit);
  }

  function findMerchantExact(reg, name, dateStr, customMap = {}) {
    const raw = String(name || '').trim();
    if (!raw) return null;
    if (reg.byName.has(raw) || (customMap && customMap[raw])) {
      return getMerchant(reg, raw, dateStr, customMap);
    }
    const q = normalize(raw);
    const all = allMerchants(reg, dateStr, customMap);
    const hit = all.find(m => normalize(m.name) === q || normalize(m.shortName) === q);
    if (hit) return hit;
    const aliasEntries = reg.aliasMap.get(q);
    if (aliasEntries && aliasEntries.length === 1) {
      const t = aliasEntries[0].target;
      if (reg.byName.has(t)) return getMerchant(reg, t, dateStr, customMap);
    }
    return null;
  }

  // ---- NCCC 聯卡中心小額支付名單輔助 ----
  function prepareNccc(ncccJson) {
    if (!ncccJson || !Array.isArray(ncccJson.names) || !Array.isArray(ncccJson.n)) return null;
    const norm = t => String(t).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return {
      asOf: ncccJson.asOf || '2026/11/30',
      totalBranches: ncccJson.branches || 0,
      names: ncccJson.names,
      n: ncccJson.n,
      low: ncccJson.names.map(norm),
      cache: new Map(),
    };
  }

  function ncccHits(nccc, query) {
    if (!nccc) return [];
    const k = String(query || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    if (k.length < 2) return [];
    const out = [];
    for (let i = 0; i < nccc.low.length; i++) {
      const n = nccc.low[i];
      if (n.startsWith(k) || n.startsWith('台灣' + k) || n.startsWith('臺灣' + k)) {
        out.push(i);
      }
    }
    return out;
  }

  function ncccBranchCount(nccc, indices) {
    if (!nccc) return 0;
    return indices.reduce((sum, idx) => sum + (nccc.n[idx] || 1), 0);
  }

  function ncccWarn(nccc, m) {
    if (!nccc || !m || m.excluded || m.nccc || GENERIC_NAMES.has(m.name)) return '';
    const key = m.ncccKey || m.shortName;
    if (!nccc.cache.has(key)) {
      nccc.cache.set(key, ncccBranchCount(nccc, ncccHits(nccc, key)));
    }
    const count = nccc.cache.get(key);
    if (!count) return '';
    const tail = (m.guess || m.custom)
      ? '若該分店走小額支付無回饋，可將類型改為「沒有回饋」。'
      : '部分門市可能走聯卡小額支付（官網雖列指定通路但兩者有重疊），實際請以帳單入點為準。';
    return `聯卡中心小額支付名單（${nccc.asOf}）有 ${count} 間名稱以「${key}」開頭的分店屬不回饋通路。${tail}`;
  }

  // ---- 核心單筆回饋率評估 ----
  // ctx: { date, holiday, lv2, lp, currentPlan }
  function evaluate(reg, m, pay, planId, ctx) {
    const RATES = reg.R.rates;
    const lv = r => (ctx.lv2 === false ? Math.min(r, RATES.level1Cap) : r);
    const planObj = reg.planById[planId];
    const planName = planObj ? planObj.name : planId;
    const isOpen = planId !== 'none' && planOpen(reg, planId, ctx.date);
    const activePlan = isOpen ? planId : 'none';

    const candidates = [];

    // 1. 不回饋項目與例外（如 7-11 / 全家 + 台新Pay；麥當勞 + TWQR）
    if (m.excluded) {
      const exRate = activePlan !== 'none' && m.except && m.except[activePlan] && m.except[activePlan][pay];
      if (exRate) {
        candidates.push({
          rate: lv(exRate),
          sure: true,
          bonus: true,
          why: `${planName}（限定${PAY_MAP[pay] ? PAY_MAP[pay].short : pay}例外回饋）`,
        });
      } else {
        candidates.push({
          rate: 0,
          sure: true,
          bonus: false,
          why: m.exWhy || '屬不回饋項目',
        });
      }
      return pickBestCandidate(candidates);
    }

    // 2. 基本回饋（一般消費 0.3% 或保費 1.3%）
    if (m.base) {
      if (Array.isArray(m.basePays) && !m.basePays.includes(pay)) {
        candidates.push({
          rate: RATES.base,
          sure: true,
          bonus: false,
          base: true,
          why: `一般消費 ${RATES.base}%（此支付不適用保費 1.3%）`,
        });
      } else {
        candidates.push({
          rate: m.base,
          sure: true,
          bonus: true,
          base: true,
          why: m.baseWhy || `保費回饋 ${m.base}%`,
        });
      }
    } else {
      candidates.push({
        rate: RATES.base,
        sure: true,
        bonus: false,
        base: true,
        why: `一般消費 ${RATES.base}%`,
      });
    }

    if (activePlan === 'none') {
      return pickBestCandidate(candidates);
    }

    // 3. 指定通路方案回饋
    const addedSince = m.added && m.added[activePlan];
    const notYetAdded = addedSince && ctx.date < addedSince;
    const sureRate = notYetAdded ? null : (m.plans && m.plans[activePlan]);
    const maybeRate = notYetAdded ? null : (m.maybe && m.maybe[activePlan]);

    if (sureRate != null || maybeRate != null) {
      let ok = reg.R.channelPay[pay] || 'no';
      if (pay === 'linepay' && (activePlan === 'chill' || (activePlan === 'daily' && m.lpDaily))) {
        ok = 'yes';
      }
      if (ok !== 'no') {
        const isClear = ok === 'yes' && sureRate != null;
        const rateVal = lv(sureRate != null ? sureRate : maybeRate);
        const why = isClear
          ? `${planName}指定通路`
          : sureRate == null
            ? `${planName}（依餐飲／簽單行業別推測）`
            : `${planName}（官網未明載${PAY_MAP[pay].short}是否認列）`;
        candidates.push({ rate: rateVal, sure: isClear, bonus: true, why });
      }
    }

    // 4. Pay著刷（依綁定支付工具認列；國內台新Pay/TWQR不適用海外商家）
    if (activePlan === 'pay') {
      const payAddedSince = reg.R.payAdded && reg.R.payAdded[pay];
      const payReady = !payAddedSince || ctx.date >= payAddedSince;
      if (payReady) {
        if ((pay === 'tspay' || pay === 'twqr') && !m.overseas) {
          candidates.push({
            rate: lv(RATES.payTaishin),
            sure: true,
            bonus: true,
            why: `Pay著刷（${PAY_MAP[pay].short} 綁定支付）`,
          });
        } else if (pay === 'tspayplus') {
          candidates.push({
            rate: lv(RATES.payTaishin),
            sure: true,
            bonus: true,
            perk: '日韓交易再享免 1.5% 國外交易手續費',
            why: 'Pay著刷（台新Pay+ 海外綁定支付）',
          });
        } else if ((pay === 'linepay' || pay === 'plus') && !m.overseas) {
          candidates.push({
            rate: lv(RATES.payWallet),
            sure: true,
            bonus: true,
            why: `Pay著刷（${PAY_MAP[pay].short} 綁定支付）`,
          });
        }
      }
    }

    // 5. 假日刷（週六日及國定例假日不限通路，不含海外？官網寫國內節假日不限通路）
    if (activePlan === 'holiday' && ctx.holiday && pay !== 'other' && !m.noHoliday && !m.overseas) {
      candidates.push({
        rate: lv(RATES.holiday),
        sure: true,
        bonus: true,
        why: '假日刷（國內節假日不限通路）',
      });
    }

    return pickBestCandidate(candidates);
  }

  function pickBestCandidate(list) {
    const pick = arr => arr.reduce(
      (best, cur) => (cur.rate > best.rate || (cur.rate === best.rate && cur.bonus && !best.bonus) ? cur : best),
      { rate: 0, sure: true, bonus: false, why: '沒有回饋' }
    );
    return {
      sure: pick(list.filter(x => x.sure)),
      opt: pick(list),
    };
  }

  // LINE Pay 加碼券單筆計算
  function couponApplies(reg, m, pay, ctx) {
    if (!ctx.lp || ctx.lv2 === false || pay !== 'linepay' || m.excluded || m.overseas) return false;
    return !!couponOf(reg, ctx.date);
  }

  function couponBonusPoints(reg, m, pay, amt, ctx) {
    if (!couponApplies(reg, m, pay, ctx)) return 0;
    const c = couponOf(reg, ctx.date);
    return points(amt, c.rate);
  }

  function itemPoints(reg, item, planId, ctx, customMap = {}) {
    const m = item.merchant || getMerchant(reg, item.name, ctx.date, customMap);
    const ev = evaluate(reg, m, item.pay, planId, ctx);
    const lpBonus = couponBonusPoints(reg, m, item.pay, item.amt, ctx);
    const baseSurePts = points(item.amt, ev.sure.rate);
    const baseOptPts = points(item.amt, ev.opt.rate);
    const amt = Math.max(0, Math.floor(Number(item.amt) || 0));
    const totalPts = baseSurePts + lpBonus;

    // 貼心邊界預警：小額捨去 0 點提醒、超商台新Pay單筆 3,000 上限提醒
    let warning = null;
    if (m.group === 'cvs' && item.pay === 'tspay' && amt > 3000) {
      warning = '台新Pay 於便利商店單筆交易上限為 NT$3,000';
    } else if (amt > 0 && totalPts === 0 && ev.sure.rate > 0) {
      const minAmt = minAmountForOnePoint(ev.sure.rate);
      if (minAmt) {
        warning = `金額過低（${fmtRate(ev.sure.rate)} 需滿 NT$${minAmt} 才拿得到 1 點，小數點無條件捨去）`;
      }
    }

    return {
      merchant: m,
      ev,
      baseSurePts,
      lpBonus,
      sure: totalPts,
      opt: baseOptPts + lpBonus,
      exactCashback: (amt * ev.sure.rate) / 100,
      warning,
    };
  }

  // 單筆消費「換個付款方式更划算」智慧建議
  function betterPayTip(reg, item, ctx, customMap = {}) {
    const m = item.merchant || getMerchant(reg, item.name, ctx.date, customMap);
    const amt = Math.max(0, Math.floor(Number(item.amt) || 0));
    // 比較目前支付方式在最佳方案下的點數 vs 常見可行支付方式
    const curBestPts = Math.max(...reg.plans.map(p => itemPoints(reg, { name: m.name, merchant: m, amt: amt || 1000, pay: item.pay }, p.id, ctx, customMap).sure));
    const curBestRate = Math.max(...reg.plans.map(p => evaluate(reg, m, item.pay, p.id, ctx).sure.rate));

    // 只檢查對該店家合理且確定可行的支付方式：
    // 1. 信用卡 (card) — 除非該店明確排除刷卡（如 7-11/全家/麥當勞）
    // 2. 該店 defaultPay 或 except 明列的支付方式（如 7-11 的 tspay、麥當勞的 twqr、日本 LAWSON 的 tspayplus）
    const candidatePays = new Set(['card']);
    if (m.defaultPay) candidatePays.add(m.defaultPay);
    if (m.except) {
      Object.values(m.except).forEach(map => Object.keys(map).forEach(p => candidatePays.add(p)));
    }
    if (m.note && (m.note.includes('台新Pay場域') || m.note.includes('限台新Pay'))) candidatePays.add('tspay');
    if (m.note && m.note.includes('台新Pay（TWQR）場域')) candidatePays.add('twqr');

    let bestAlt = null;
    for (const altPay of candidatePays) {
      if (altPay === item.pay) continue;
      for (const p of reg.plans) {
        const res = itemPoints(reg, { name: m.name, merchant: m, amt: amt || 1000, pay: altPay }, p.id, ctx, customMap);
        const rate = res.ev.sure.rate + (couponApplies(reg, m, altPay, ctx) ? couponOf(reg, ctx.date).rate : 0);
        if (rate > curBestRate && (!bestAlt || res.sure > bestAlt.pts || (res.sure === bestAlt.pts && rate > bestAlt.rate))) {
          bestAlt = {
            pay: altPay,
            payShort: PAY_MAP[altPay].short,
            planId: p.id,
            planName: p.name,
            rate,
            pts: amt > 0 ? res.sure : null,
            gainPts: amt > 0 ? Math.max(0, res.sure - curBestPts) : null,
          };
        }
      }
    }
    if (!bestAlt) return null;
    if (amt > 0 && bestAlt.gainPts <= 0 && curBestRate > 0) return null;
    return bestAlt;
  }

  // ---- 今日多筆消費總試算（含目前方案免切換判斷 + LINE Pay 加碼券月上限封頂提醒）----
  function calcDay(reg, items, ctx, customMap = {}) {
    const curPlanId = ctx.currentPlan || 'pay';
    const cInfo = couponOf(reg, ctx.date);
    const lpCap = cInfo ? cInfo.cap : Infinity;

    const rows = reg.plans.map((plan, order) => {
      const open = planOpen(reg, plan.id, ctx.date);
      let rawSure = 0;
      let rawOpt = 0;
      let totalLpBonus = 0;
      let exactSum = 0;

      const lines = items.map(it => {
        const res = itemPoints(reg, it, plan.id, ctx, customMap);
        rawSure += res.baseSurePts;
        rawOpt += points(it.amt, res.ev.opt.rate);
        totalLpBonus += res.lpBonus;
        exactSum += res.exactCashback;
        return Object.assign({ item: it }, res);
      });

      const cappedLpBonus = Math.min(totalLpBonus, lpCap);
      const couponCapped = totalLpBonus > lpCap;

      return {
        plan,
        order,
        open,
         nonHolidayOff: plan.id === 'holiday' && !ctx.holiday,
        lines,
        sure: rawSure + cappedLpBonus,
        opt: rawOpt + cappedLpBonus,
        lpBonus: cappedLpBonus,
        couponCapped,
        exactSum,
      };
    });

    // 排序：總點數高 → 可能點數高 → 精確回饋金額高（同點數時 tie-break）→ 目前方案優先（不用切）→ 可用方案優先 → 原始順序
    rows.sort((a, b) =>
      (b.sure - a.sure) ||
      (b.opt - a.opt) ||
      ((a.plan.id === curPlanId ? -1 : 0) - (b.plan.id === curPlanId ? -1 : 0)) ||
      (Math.round(b.exactSum * 100) - Math.round(a.exactSum * 100)) ||
      ((b.open && !b.nonHolidayOff ? 1 : 0) - (a.open && !a.nonHolidayOff ? 1 : 0)) ||
      (a.order - b.order)
    );

    const best = rows[0];
    const cur = rows.find(r => r.plan.id === curPlanId) || rows[0];
    const hasValidAmt = items.some(i => Number(i.amt) > 0);

    let verdict = 'empty'; // 'empty' | 'no_amt' | 'zero' | 'stay' | 'switch'
    if (!items.length) verdict = 'empty';
    else if (!hasValidAmt) verdict = 'no_amt';
    else if (best.sure <= 0) verdict = 'zero';
    else if (cur.sure >= best.sure && cur.open) verdict = 'stay';
    else verdict = 'switch';

    const ties = best && best.sure > 0
      ? rows.filter(r => r.sure === best.sure && r.opt === best.opt && r.open)
      : [];

    return {
      rows,
      best,
      cur,
      ties,
      verdict,
      diffPts: best && cur ? Math.max(0, best.sure - cur.sure) : 0,
      couponCapped: rows.some(r => r.couponCapped),
      lpCap: Number.isFinite(lpCap) ? lpCap : null,
    };
  }

  // ---- 查店家：全支付方式 × 全方案矩陣與智慧雙層推薦（確定拿得到 vs 若現場收台新Pay等）----
  function compareMerchant(reg, merchantOrName, ctx, customMap = {}) {
    const m = typeof merchantOrName === 'string'
      ? getMerchant(reg, merchantOrName, ctx.date, customMap)
      : getMerchant(reg, merchantOrName.name, ctx.date, customMap);

    const curPlanId = ctx.currentPlan || 'pay';
    const isForeign = !!m.overseas || /[(（](日本|韓國)[)）]/.test(m.name);
    const cols = isForeign
      ? ['card', 'tspayplus', 'tspay', 'linepay', 'plus']
      : ['card', 'tspay', 'twqr', 'linepay', 'plus'];

    const extraLp = couponApplies(reg, m, 'linepay', ctx) ? couponOf(reg, ctx.date).rate : 0;

    // 建立 8 方案 × N 付款方式矩陣
    const matrix = reg.plans.map(p => {
      const open = planOpen(reg, p.id, ctx.date);
      const cells = cols.map(pay => {
        const ev = evaluate(reg, m, pay, p.id, ctx);
        const lp = pay === 'linepay' ? extraLp : 0;
        return {
          pay,
          sure: Math.round((ev.sure.rate + lp) * 100) / 100,
          opt: Math.round((ev.opt.rate + lp) * 100) / 100,
          bonus: ev.sure.bonus || lp > 0,
          perk: ev.sure.perk || null,
          why: ev.sure.why,
        };
      });
      return {
        plan: p,
        open,
        nonHolidayOff: p.id === 'holiday' && !ctx.holiday,
        cells,
      };
    });

    // 判斷哪些付款方式在這家店是「確定支援」vs「若該店現場支援」
    // 實體卡/刷卡 (card) 對一般非排除店家皆為確定；若店家明列 defaultPay / except / note 提及台新Pay/TWQR/台新Pay+，也視為確定支援
    const confirmedPays = new Set(['card']);
    if (m.defaultPay) confirmedPays.add(m.defaultPay);
    if (m.except) {
      Object.values(m.except).forEach(obj => Object.keys(obj).forEach(p => confirmedPays.add(p)));
    }
    const noteText = String(m.note || '');
    if (noteText.includes('台新Pay場域') || noteText.includes('限台新Pay')) confirmedPays.add('tspay');
    if (noteText.includes('台新Pay（TWQR）場域')) confirmedPays.add('twqr');
    if (isForeign && /LAWSON|BicCamera|GS25|DAISO/i.test(m.name)) confirmedPays.add('tspayplus');
    if (m.lpDaily) confirmedPays.add('linepay');

    function findTopAmong(payFilterFn) {
      let bestRate = -1;
      let combos = [];
      matrix.forEach(row => {
        if (!row.open) return;
        row.cells.forEach(cell => {
          if (!payFilterFn(cell.pay)) return;
          if (cell.sure > bestRate) {
            bestRate = cell.sure;
            combos = [{ plan: row.plan, cell }];
          } else if (cell.sure === bestRate && cell.sure > 0) {
            combos.push({ plan: row.plan, cell });
          }
        });
      });
      if (bestRate <= 0) return { rate: 0, combos: [], primary: null };
      // 優先挑目前方案（不用切）→ 有額外免手續費優惠 → 信用卡優先
      combos.sort((a, b) =>
        ((b.plan.id === curPlanId) - (a.plan.id === curPlanId)) ||
        (Boolean(b.cell.perk) - Boolean(a.cell.perk)) ||
        (cols.indexOf(a.cell.pay) - cols.indexOf(b.cell.pay))
      );
      return { rate: bestRate, combos, primary: combos[0] };
    }

    const sureBest = findTopAmong(pay => confirmedPays.has(pay));
    const cardOnly = findTopAmong(pay => pay === 'card');
    const allBest = findTopAmong(() => true);

    // 「若該店可用這些行動支付，回饋更高」清單
    const maybeHigher = [];
    if (allBest.rate > sureBest.rate) {
      cols.forEach(pay => {
        if (confirmedPays.has(pay)) return;
        let topForPay = null;
        matrix.forEach(row => {
          if (!row.open) return;
          const c = row.cells[cols.indexOf(pay)];
          if (c.sure > sureBest.rate && (!topForPay || c.sure > topForPay.cell.sure || (c.sure === topForPay.cell.sure && row.plan.id === curPlanId))) {
            topForPay = { plan: row.plan, cell: c };
          }
        });
        if (topForPay) {
          maybeHigher.push({
            pay,
            payShort: PAY_MAP[pay].short,
            plan: topForPay.plan,
            rate: topForPay.cell.sure,
            perk: topForPay.cell.perk,
          });
        }
      });
    }

    // 與目前方案比較（以 sureBest 的支付方式為基準）
    let adviceKind = 'none'; // 'none' | 'base' | 'stay' | 'switch'
    let curRateUnderBestPay = 0;
    if (sureBest.primary) {
      const bestPay = sureBest.primary.cell.pay;
      const curRow = matrix.find(r => r.plan.id === curPlanId);
      curRateUnderBestPay = curRow && curRow.open ? curRow.cells[cols.indexOf(bestPay)].sure : 0;
      if (!sureBest.primary.cell.bonus && sureBest.rate <= reg.R.rates.base) {
        adviceKind = 'base';
      } else if (curRateUnderBestPay >= sureBest.rate) {
        adviceKind = 'stay';
      } else {
        adviceKind = 'switch';
      }
    }

    return {
      merchant: m,
      cols,
      matrix,
      confirmedPays,
      sureBest,
      cardOnly,
      allBest,
      maybeHigher,
      adviceKind,
      curPlan: reg.planById[curPlanId],
      curRateUnderBestPay,
      diffRate: sureBest.primary ? Math.round((sureBest.rate - curRateUnderBestPay) * 100) / 100 : 0,
      extraLp,
    };
  }

  // =========================================================================
  // ---- iPhone 免打字智慧匯入解析器（Apple Pay 捷徑 / LINE 刷卡通知 / Richart 明細截圖 OCR）----
  // =========================================================================

  // 解析各種金額字串（例如 Apple Pay 捷徑傳來的 "NT$1,580.00"、"$120"、"TWD 390 元"、"1,500"）
  function parseAmountString(val) {
    if (typeof val === 'number') return Math.max(0, Math.round(val));
    const s = String(val || '').normalize('NFKC').trim();
    if (!s) return 0;
    const m = s.match(/(?:NT\$|TWD|NTD|\$|臺幣|台幣)?\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?/i);
    if (!m) return 0;
    const n = Math.round(Number(m[1].replace(/,/g, '')));
    return Number.isFinite(n) && n > 0 && n <= 999999 ? n : 0;
  }

  // 從簽單特店名稱或文字識別支付方式（如「連加*50嵐」→ linepay + 50嵐；「台新Pay-全家」→ tspay + 全家）
  function detectPayAndCleanShop(rawShop, hintPay = '') {
    let s = String(rawShop || '').normalize('NFKC').trim();
    let detectedPay = hintPay && PAY_MAP[hintPay] ? hintPay : null;

    const payRules = [
      { re: /^(?:台新\s*Pay\+|TSPay\+)[\s*\-－_：:]*/i, pay: 'tspayplus' },
      { re: /[\s(（]*(?:台新\s*Pay\+|TSPay\+)[\s)）]*$/i, pay: 'tspayplus' },
      { re: /^(?:TWQR|台灣\s*Pay|臺灣\s*Pay)[\s*\-－_：:]*/i, pay: 'twqr' },
      { re: /[\s(（]*(?:TWQR|台灣\s*Pay|臺灣\s*Pay)[\s)）]*$/i, pay: 'twqr' },
      { re: /^(?:台新\s*Pay|TSPay)[\s*\-－_：:]*/i, pay: 'tspay' },
      { re: /[\s(（]*(?:台新\s*Pay|TSPay)[\s)）]*$/i, pay: 'tspay' },
      { re: /^(?:連加網路|連加|LINE\s*Pay)[\s*\-－_：:]*/i, pay: 'linepay' },
      { re: /[\s(（]*(?:LINE\s*Pay)[\s)）]*$/i, pay: 'linepay' },
      { re: /^(?:全盈\+?Pay|全盈支付|全盈|PLUS\s*PAY)[\s*\-－_：:]*/i, pay: 'plus' },
      { re: /[\s(（]*(?:全盈\+?Pay|全盈)[\s)）]*$/i, pay: 'plus' },
      { re: /^(?:街口支付|街口電支|街口|JKOPAY|全支付|PX\s*Pay\s*Plus|悠遊付|OPEN\s*錢包|icash\s*Pay)[\s*\-－_：:]*/i, pay: 'other' },
      { re: /[\s(（]*(?:街口支付|街口|全支付|悠遊付|OPEN\s*錢包)[\s)）]*$/i, pay: 'other' },
      { re: /[\s(（]*(?:Apple\s*Pay|Google\s*Pay|實體卡|刷卡|信用卡)[\s)）]*$/i, pay: 'card' },
    ];

    for (const rule of payRules) {
      if (rule.re.test(s)) {
        if (!detectedPay) detectedPay = rule.pay;
        s = s.replace(rule.re, '').trim();
      }
    }

    // 清理常見公司尾綴與分店尾綴（保留原始文字供顯示，但幫搜尋引擎更容易對上官方品牌）
    s = s
      .replace(/^(?:特店名稱|消費商店|商店名稱|特約商店|交易地點|特店|商店)[\s：:]*/i, '')
      .replace(/股份有限公司(?:台灣分公司)?|有限公司/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    return { cleanShop: s, detectedPay };
  }

  // 將解析出的店名對應至規則庫中的最佳商家
  function resolveImportedMerchant(reg, rawShop, detectedPay, { dateStr, customMap = {} } = {}) {
    const { cleanShop, detectedPay: payFromShop } = detectPayAndCleanShop(rawShop, detectedPay);
    const shopText = cleanShop || (payFromShop ? '其他一般店家' : '');
    if (!shopText) return null;

    // 1. 完全符合或單一別名符合
    let m = findMerchantExact(reg, shopText, dateStr, customMap);

    // 2. 去掉「-信義店」「台北忠孝門市」等分店後綴再找一次，或走 searchMerchants 高分比對
    if (!m) {
      const strippedBranch = shopText.replace(/[\s\-－_]*(?:台北|新北|桃園|台中|台南|高雄|新竹|嘉義|基隆|宜蘭|花蓮|台東|屏東|彰化|南投|雲林|苗栗)?[^\s\-－_]{0,6}(?:門市|分店|旗艦店|概念店|專櫃|餐廳|店)$/u, '').trim();
      if (strippedBranch && strippedBranch.length >= 2) {
        m = findMerchantExact(reg, strippedBranch, dateStr, customMap);
      }
    }

    if (!m) {
      const hits = searchMerchants(reg, shopText, { dateStr, customMap, limit: 1 });
      // 分數 >= 90 代表店名完全包含已知品牌（如「海底撈火鍋信義店」包含「海底撈」，分數約 93；或別名命中 295）
      if (hits.length && hits[0].score >= 90) {
        m = hits[0].merchant;
      }
    }

    const finalPay = payFromShop || (m && m.defaultPay) || 'card';
    return {
      rawShop: String(rawShop || '').trim(),
      cleanShop: shopText,
      merchant: m || null,
      matchedName: m ? m.name : shopText,
      isKnown: !!m,
      pay: finalPay,
    };
  }

  // 從多行刷卡通知（台新 LINE 官方帳號 / Richart 推播 / Email / 明細截圖原況文字 OCR / 隨手輸入）批次解析多筆消費
  function parseTransactionsText(reg, rawText, { dateStr, customMap = {} } = {}) {
    const d = dateStr || todayTaipei();
    const normText = String(rawText || '')
      .normalize('NFKC')
      .replace(/\r\n?/g, '\n');

    if (!normText.trim()) return [];

    const results = [];
    const pushTx = (rawShop, amt, payHint = '') => {
      const amount = parseAmountString(amt);
      if (!(amount > 0)) return false;
      const resolved = resolveImportedMerchant(reg, rawShop, payHint, { dateStr: d, customMap });
      if (!resolved || !resolved.matchedName) return false;
      results.push({
        rawShop: resolved.rawShop || resolved.cleanShop,
        name: resolved.matchedName,
        merchant: resolved.merchant,
        isKnown: resolved.isKnown,
        amt: amount,
        pay: resolved.pay,
      });
      return true;
    };

    // 過濾干擾詞（卡號末四碼、日期時間、系統狀態列與總計列；特別保護 7-11 不被誤判為日期）
    const stripMeta = line => line
      .replace(/(?:卡號)?末四碼[\s:：]*\d{4}/g, ' ')
      .replace(/尾號[\s:：]*\d{4}/g, ' ')
      .replace(/[(（]\*{0,4}\d{4}[)）]/g, ' ')
      .replace(/\*{2,}\d{4}/g, ' ')
      .replace(/\b(?:202\d|11[5-9])[\/\-年]\d{1,2}[\/\-月]\d{1,2}日?/g, ' ')
      .replace(/\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\b/g, ' ')
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
      .trim();

    const IGNORE_LINE_RE = /^(?:刷卡消費通知|消費通知|即時消費|未出帳明細|已出帳明細|帳單明細|消費明細|本期帳單|應繳總額|最低應繳|可用額度|信用額度|累積消費|小計|合計|總計|總金額|交易成功|授權成功|檢視詳情|查看明細|Richart\s*卡|太陽卡|玫瑰卡|@GoGo|FlyGo|\d{1,2}:\d{2}|\d{1,3}%|5G|4G|LTE|[<>＜＞返回關閉]+)$/i;

    // ---- 模式 1：台新單行推播／簡訊句子 ----
    // 例：「您尾號1234信用卡於12/25 12:30消費NT$120，特店：全家便利商店」
    // 例：「您的台新信用卡於 海底撈火鍋 消費 NT$1,500」
    // 例：「台新卡(1234)於2026/12/25消費TWD 65元(連加*50嵐)」
    const consumedLines = new Set();
    const rawLines = normText.split('\n').map(l => l.trim()).filter(Boolean);

    rawLines.forEach((line, idx) => {
      if (/退貨|取消交易|沖正|退款/.test(line)) {
        consumedLines.add(idx);
        return;
      }
      // 句型 1A：消費 NT$120 ... 特店：XXX 或 (XXX)
      let m = line.match(/消費(?:金額)?[\s:：]*(?:NT\$|TWD|NTD|\$|臺幣|台幣)\s*([0-9,]+(?:\.\d{1,2})?)\s*元?.*?(?:(?:特店名稱|特店|消費商店|商店)[:：\s]+([^，,。；;\n]+)|[(（]([^)）]{2,40})[)）])/i);
      if (m) {
        if (pushTx(m[2] || m[3], m[1])) consumedLines.add(idx);
        return;
      }
      // 句型 1B：於 [店名] (刷卡)?消費 NT$1,500
      m = line.match(/於\s*([^\s，,。]{2,35}(?:\s+[^\s，,。]{1,20})?)\s*(?:刷卡)?消費[\s:：]*(?:NT\$|TWD|NTD|\$|臺幣|台幣)\s*([0-9,]+(?:\.\d{1,2})?)/i);
      if (m && !/^\d/.test(m[1])) {
        if (pushTx(m[1], m[2])) consumedLines.add(idx);
      }
    });

    // ---- 模式 2：台新 LINE 官方帳號／Email 欄位式區塊（特店名稱 + 消費金額 分屬不同行）----
    let pendingShop = null;
    let pendingAmt = null;
    const flushPendingKV = () => {
      if (pendingShop && pendingAmt) {
        pushTx(pendingShop, pendingAmt);
        pendingShop = null;
        pendingAmt = null;
      }
    };

    rawLines.forEach((line, idx) => {
      if (consumedLines.has(idx)) return;
      const shopKV = line.match(/^(?:特店名稱|消費商店|商店名稱|特約商店|交易商店|交易說明|商家名稱|商家)[\s:：]+(.+)$/i);
      if (shopKV) {
        if (pendingShop && !pendingAmt) pendingShop = shopKV[1].trim();
        else {
          pendingShop = shopKV[1].trim();
          flushPendingKV();
        }
        consumedLines.add(idx);
        return;
      }
      const amtKV = line.match(/^(?:消費金額|交易金額|刷卡金額|台幣金額|臺幣金額|請款金額|金額)[\s:：]*(?:NT\$|TWD|NTD|\$|臺幣|台幣)?\s*([0-9,]+(?:\.\d{1,2})?)\s*元?$/i);
      if (amtKV) {
        pendingAmt = amtKV[1];
        flushPendingKV();
        consumedLines.add(idx);
      }
    });

    // ---- 模式 3 & 4：明細截圖單行／多行（Richart 未出帳明細 OCR）與隨手快打（如「全家 120 台新pay」）----
    let lastCandidateShop = null;
    let lastCandidateDistance = 0;

    rawLines.forEach((origLine, idx) => {
      if (consumedLines.has(idx)) return;
      if (IGNORE_LINE_RE.test(origLine)) return;
      if (/^(?:卡別|卡號|消費時間|交易時間|消費日期|交易日期|消費地區|消費國別|授權碼|狀態)[\s:：]/i.test(origLine)) return;

      const cleaned = stripMeta(origLine);
      if (!cleaned || IGNORE_LINE_RE.test(cleaned)) return;

      // 情況 3A：整行只有純金額（常見於手機明細截圖右欄金額被 OCR 換到下一行，如 "NT$ 1,500"、"$120"、"TWD 390"、"1,500 元"）
      const pureAmtMatch = cleaned.match(/^(?:(?:NT\$|TWD|NTD|\$|臺幣|台幣)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.\d{1,2})?\s*元?|([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*元)$/i);
      if (pureAmtMatch) {
        const amtStr = pureAmtMatch[1] || pureAmtMatch[2];
        if (lastCandidateShop && lastCandidateDistance <= 2) {
          pushTx(lastCandidateShop, amtStr);
          lastCandidateShop = null;
        }
        return;
      }

      // 情況 3B：同一行同時有「店名」與「金額」（例如 "全家便利商店 NT$120"、"NT$390 NETFLIX.COM"、"全家 120 台新pay"）
      // 先嘗試帶有幣別符號的金額（允許店名與 NT$/$ 之間沒有空白，例如捷徑「[商家][數量] apple pay」產生的 "全家NT$120 apple pay"）
      let inlineMatch = cleaned.match(/^(.+?)\s*(?:NT\$|TWD|NTD|\$|臺幣|台幣)\s*([0-9,]+(?:\.\d{1,2})?)\s*元?(?:\s+(.+))?$/i);
      if (inlineMatch) {
        const shopPart = `${inlineMatch[1]} ${inlineMatch[3] || ''}`.trim();
        if (pushTx(shopPart, inlineMatch[2])) {
          lastCandidateShop = null;
          return;
        }
      }
      // 金額在左、店名在右（例如 "NT$390 NETFLIX.COM"）
      inlineMatch = cleaned.match(/^(?:NT\$|TWD|NTD|\$)\s*([0-9,]+(?:\.\d{1,2})?)\s*元?\s+(.+)$/i);
      if (inlineMatch) {
        if (pushTx(inlineMatch[2], inlineMatch[1])) {
          lastCandidateShop = null;
          return;
        }
      }
      // 隨手快打無幣別符號（例如 "全家 120 台新pay"、"7-11 85 台新pay"、"50嵐 65 linepay"）
      inlineMatch = cleaned.match(/^(\S.*?)\s+([1-9][0-9]{0,5}|[1-9][0-9]{0,2}(?:,[0-9]{3})+)\s*元?(?:\s+(台新\s*Pay\+?|TSPay\+?|TWQR|台灣\s*Pay|LINE\s*Pay|linepay|全盈\+?Pay|街口|全支付|Apple\s*Pay|刷卡|信用卡))?$/i);
      if (inlineMatch) {
        const shopPart = `${inlineMatch[1]} ${inlineMatch[3] || ''}`.trim();
        if (pushTx(shopPart, inlineMatch[2])) {
          lastCandidateShop = null;
          return;
        }
      }

      // 否則若這行像是一個店家名稱（至少 2 字、不全是數字與符號），暫存起來配對下一行的金額
      if (cleaned.length >= 2 && cleaned.length <= 45 && !/^[\d\s.,+\-*/%$]+$/.test(cleaned)) {
        lastCandidateShop = cleaned;
        lastCandidateDistance = 0;
      } else if (lastCandidateShop) {
        lastCandidateDistance++;
      }
    });

    return results;
  }

  // =========================================================================
  // ---- 與「自動記帳本 (expense-app)」Google Sheet 雲端交易彙整與篩選 ----
  // =========================================================================

  const TAISHIN_CARD_NAME_RE = /台新|richart|玫瑰|太陽|gogo|flygo|切換刷/i;
  const NON_CARD_LEDGER_PAYMENTS = new Set(['cash', 'easycard', 'ipas', 'company_points', 'bank_transfer']);
  const LEDGER_SOURCE_NAMES = {
    notification: '手機捷徑',
    shortcut: '手機捷徑',
    sms: '簡訊',
    gmail: 'Gmail',
    einvoice: '電子發票',
    invos: '發票存摺',
    manual: '手動記帳',
  };

  function toTaipeiDateStr(val) {
    const raw = String(val || '').trim();
    if (!raw) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const m = raw.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (m && !raw.includes('T')) {
      return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    }
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
    return new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
  }

  // 將記帳本 (expense-app) 的交易清單篩選出指定日期與指定成員屬於台新 Richart 卡的消費
  function filterAndMapLedgerTransactions(reg, ledgerTxs, {
    dateStr,
    ledgerCards = [],
    ledgerMembers = [],
    defaultMemberId = '',
    last4Filter = '',
    memberFilter = '',
    customMap = {},
    payOverrides = {},
  } = {}) {
    if (!Array.isArray(ledgerTxs) || !dateStr) return [];

    // 建立成員名稱 / ID 對照表（expense-app 的 tx.member 可能是 member.id 或舊資料的 member.name）
    const memberIdByToken = new Map();
    (ledgerMembers || []).forEach(m => {
      if (!m || !m.id) return;
      memberIdByToken.set(String(m.id).trim().toLowerCase(), String(m.id));
      if (m.name) memberIdByToken.set(String(m.name).trim().toLowerCase(), String(m.id));
    });
    const resolveMemberId = raw => {
      const k = String(raw || '').trim().toLowerCase();
      if (!k) return '';
      return memberIdByToken.get(k) || String(raw).trim();
    };
    const targetMemberId = resolveMemberId(memberFilter);
    const fallbackDefaultId = resolveMemberId(defaultMemberId)
      || (ledgerMembers && ledgerMembers[0] && String(ledgerMembers[0].id)) || '';

    // 找出記帳本卡片庫中：
    // 1. 屬於「目前成員」的台新卡 ID 與末四碼
    // 2. 屬於「其他家人」的卡片 ID 與末四碼（即便同為台新卡，不同人的正卡也要嚴格分開！）
    // 3. 屬於「他行（如玉山、國泰）」的卡片 ID 與末四碼
    const myTaishinCardIds = new Set();
    const myTaishinLast4s = new Set();
    const excludedCardIds = new Set();
    const excludedLast4s = new Set();
    const cardOwnerById = new Map();
    const cardOwnerByLast4 = new Map();

    const userLast4s = String(last4Filter || '')
      .split(/[,，\s/]+/)
      .map(s => s.trim())
      .filter(s => /^\d{4}$/.test(s));
    userLast4s.forEach(l4 => myTaishinLast4s.add(l4));

    (ledgerCards || []).forEach(c => {
      if (!c || !c.id) return;
      const cid = String(c.id);
      const cOwner = (c.member && c.member !== 'shared') ? resolveMemberId(c.member) : '';
      if (cOwner) {
        cardOwnerById.set(cid, cOwner);
        if (c.last4 && !cardOwnerByLast4.has(String(c.last4))) {
          cardOwnerByLast4.set(String(c.last4), cOwner);
        }
      }
      const belongsToOtherMember = Boolean(targetMemberId && cOwner && cOwner !== targetMemberId);
      const isTaishin = TAISHIN_CARD_NAME_RE.test(String(c.name || ''))
        || (c.last4 && myTaishinLast4s.has(String(c.last4)));

      if (belongsToOtherMember || !isTaishin) {
        excludedCardIds.add(cid);
        if (c.last4 && !myTaishinLast4s.has(String(c.last4))) {
          excludedLast4s.add(String(c.last4));
        }
      } else {
        myTaishinCardIds.add(cid);
        if (c.last4) myTaishinLast4s.add(String(c.last4));
      }
    });

    const mapped = [];
    for (const tx of ledgerTxs) {
      if (!tx) continue;
      // 1. 只取指定日期且屬於實際消費支出（排除轉帳、繳卡費、ATM提款、收入、退款）
      const txDay = toTaipeiDateStr(tx.occurredAt || tx.date);
      if (txDay !== dateStr) continue;
      if (tx.countsAsExpense === false) continue;
      const kind = tx.txType || tx.type || tx.kind || 'expense';
      if (kind !== 'expense') continue;
      const amt = Math.round(Number(tx.amount) || 0);
      if (!(amt > 0)) continue;

      const txCardId = tx.cardId ? String(tx.cardId) : '';
      const txLast4 = tx.cardLast4 ? String(tx.cardLast4).trim() : '';

      // 2. 嚴格家庭成員分流（不同人的台新卡各自獨立切換方案，絕不混算！）
      if (targetMemberId) {
        let txOwner = resolveMemberId(tx.member);
        // 若交易未填 member 或標為 shared，優先從綁定卡片／卡號末四碼反推持卡人，否則歸給預設主成員
        if (!txOwner || txOwner === 'shared') {
          txOwner = (txCardId && cardOwnerById.get(txCardId))
            || (txLast4 && cardOwnerByLast4.get(txLast4))
            || (myTaishinLast4s.size > 0 && txLast4 && myTaishinLast4s.has(txLast4) ? targetMemberId : '')
            || fallbackDefaultId;
        }
        if (txOwner && txOwner !== targetMemberId) continue;
      }

      // 3. 排除現金、悠遊卡、一卡通、公司點數、銀行轉帳
      const pm = String(tx.paymentMethod || 'unknown').toLowerCase();
      if (NON_CARD_LEDGER_PAYMENTS.has(pm)) continue;

      // 4. 排除他行卡或其他家人的卡；若該位成員已設定專屬台新末四碼，則卡號不符者一律排除
      if (txCardId && excludedCardIds.has(txCardId) && !myTaishinCardIds.has(txCardId)) continue;
      if (myTaishinLast4s.size > 0 && txLast4 && !myTaishinLast4s.has(txLast4)) continue;
      if (myTaishinLast4s.size === 0 && txLast4 && excludedLast4s.has(txLast4)) continue;

      // 5. 決定付款方式（支援從商家字串如「連加*」「台新Pay」自動細分，並保留使用者在本工具手動調整過的 payOverrides）
      const combinedHint = [tx.merchant, tx.note, (tx.items || []).join(' ')].filter(Boolean).join(' ');
      let payHint = '';
      if (pm === 'line_pay') payHint = 'linepay';
      else if (pm === 'jkopay' || pm === 'pxpay_plus') payHint = 'other';
      else {
        const det = detectPayAndCleanShop(combinedHint, '');
        if (det.detectedPay) payHint = det.detectedPay;
        else if (pm === 'credit_card') payHint = 'card';
      }

      // 外幣交易且無特定台灣錢包 → 視為海外消費或對應商家
      const isFx = tx.currency && String(tx.currency).toUpperCase() !== 'TWD';
      const rawMerchant = String(tx.merchant || tx.title || '').trim() || (isFx ? '海外消費（外幣或海外商家）' : '其他一般店家');
      const resolved = resolveImportedMerchant(reg, rawMerchant, payHint, { dateStr, customMap });
      let finalName = resolved ? resolved.matchedName : rawMerchant;
      if (isFx && !resolved?.isKnown) {
        finalName = '海外消費（外幣或海外商家）';
      }

      const ledgerId = String(tx.id || `${txDay}-${amt}-${rawMerchant}`);
      const finalPay = (payOverrides && payOverrides[ledgerId])
        || (resolved && payHint ? resolved.pay : (payHint || (resolved && resolved.pay) || 'card'));

      const rawSources = Array.isArray(tx.sources) && tx.sources.length
        ? tx.sources
        : (tx.source ? [tx.source] : ['manual']);
      const sourceLabels = [...new Set(rawSources.map(s => LEDGER_SOURCE_NAMES[s] || s))];

      mapped.push({
        ledgerId,
        rawMerchant,
        name: finalName,
        isKnown: !!(resolved && resolved.isKnown) || isFx,
        amt,
        pay: PAY_MAP[finalPay] ? finalPay : 'card',
        cardLast4: txLast4,
        invoiceNo: tx.invoiceNo || '',
        sources: rawSources,
        sourceText: sourceLabels.join('＋'),
        crossChecked: rawSources.length >= 2,
        needsReview: !!tx.needsReview,
      });
    }

    return mapped;
  }

  return {
    PAYS,
    PAY_MAP,
    GROUPS,
    CATS,
    CAT_BY_ID,
    GENERIC_NAMES,
    WEEKDAY,
    stripNote,
    normalize,
    fmtRate,
    fmtRateNum,
    permille,
    points,
    minAmountForOnePoint,
    todayTaipei,
    weekday,
    holidayInfo,
    createRegistry,
    planOpen,
    couponOf,
    seasonOf,
    getMerchant,
    allMerchants,
    sourceLabel,
    kindLabel,
    tagLabel,
    searchMerchants,
    findMerchantExact,
    prepareNccc,
    ncccHits,
    ncccBranchCount,
    ncccWarn,
    evaluate,
    couponApplies,
    couponBonusPoints,
    itemPoints,
    betterPayTip,
    calcDay,
    compareMerchant,
    parseAmountString,
    detectPayAndCleanShop,
    resolveImportedMerchant,
    parseTransactionsText,
    toTaipeiDateStr,
    filterAndMapLedgerTransactions,
  };
});
