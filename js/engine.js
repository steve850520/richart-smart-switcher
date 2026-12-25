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

    // 4. Pay著刷（依綁定支付工具認列）
    if (activePlan === 'pay') {
      const payAddedSince = reg.R.payAdded && reg.R.payAdded[pay];
      const payReady = !payAddedSince || ctx.date >= payAddedSince;
      if (payReady) {
        if (pay === 'tspay' || pay === 'twqr') {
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
    return {
      merchant: m,
      ev,
      baseSurePts,
      lpBonus,
      sure: baseSurePts + lpBonus,
      opt: baseOptPts + lpBonus,
      exactCashback: (Math.max(0, Number(item.amt) || 0) * ev.sure.rate) / 100,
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
  };
});
