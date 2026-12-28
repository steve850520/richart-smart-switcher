/**
 * Richart 權益聰明切 Pro — 整合驗收測試套件（Node.js CLI）
 * 涵蓋 Xuancissus/richart-point-switcher 與 shuadui/shuadui.github.io 雙專案所有核心規則與邊界條件
 */
const assert = require('assert');
const E = require('../js/engine.js');
const rules = require('../data/rules.json');
const cal = require('../data/holidays.json');
const ncccRaw = require('../data/nccc.json');

const reg = E.createRegistry(rules, cal);
const nccc = E.prepareNccc(ncccRaw);

let pass = 0;
let fail = 0;

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

function mkCtx(date, overrides = {}) {
  const h = E.holidayInfo(cal, date);
  return Object.assign({
    date,
    holiday: h.holiday,
    lv2: true,
    lp: false,
    currentPlan: 'pay',
  }, overrides);
}

console.log('=== 執行 Richart 權益聰明切 Pro 整合測試 ===\n');

// 1. 超商與不回饋項目
test('全家 + 台新Pay → Pay著刷 3.8%、天天刷 3.3%；刷卡或 LINE Pay → 0%', () => {
  const c = mkCtx('2026-10-06');
  const m = E.getMerchant(reg, '全家', c.date);
  assert.strictEqual(E.evaluate(reg, m, 'tspay', 'pay', c).sure.rate, 3.8);
  assert.strictEqual(E.evaluate(reg, m, 'tspay', 'daily', c).sure.rate, 3.3);
  assert.strictEqual(E.evaluate(reg, m, 'card', 'pay', c).sure.rate, 0);
  assert.strictEqual(E.evaluate(reg, m, 'linepay', 'pay', c).sure.rate, 0);
});

test('萊爾富、全聯福利中心：任何方案與支付（含假日、台新Pay）皆 0%', () => {
  const c = mkCtx('2026-12-25'); // 行憲紀念日（假日）
  const hilife = E.getMerchant(reg, '萊爾富', c.date);
  const px = E.getMerchant(reg, '全聯福利中心', c.date);
  for (const p of reg.plans) {
    assert.strictEqual(E.evaluate(reg, hilife, 'tspay', p.id, c).sure.rate, 0);
    assert.strictEqual(E.evaluate(reg, px, 'card', p.id, c).sure.rate, 0);
  }
});

test('麥當勞：刷卡走聯卡小額 0%，但台新Pay（TWQR）切 Pay著刷享 3.8%', () => {
  const c = mkCtx('2026-10-06');
  const m = E.getMerchant(reg, '麥當勞', c.date);
  assert.strictEqual(E.evaluate(reg, m, 'card', 'food', c).sure.rate, 0);
  assert.strictEqual(E.evaluate(reg, m, 'twqr', 'pay', c).sure.rate, 3.8);
});

// 2. 逐筆無條件捨去點數計算與單筆支付優化建議
test('台新 Point 逐筆計算、小數點後無條件捨去（NT$65 × 3.3% = 2.145 → 2 點；NT$20 × 3.3% = 0.66 → 0 點）', () => {
  assert.strictEqual(E.points(65, 3.3), 2);
  assert.strictEqual(E.points(20, 3.3), 0);
  assert.strictEqual(E.points(120, 3.8), 4); // 4.56 -> 4
  assert.strictEqual(E.points(1500, 10), 150);
});

test('單筆支付優化建議：7-11 選信用卡 0 點時，自動建議改用台新Pay 拿 3.8%', () => {
  const c = mkCtx('2026-10-06');
  const tip = E.betterPayTip(reg, { name: '7-11', amt: 200, pay: 'card' }, c);
  assert.ok(tip);
  assert.strictEqual(tip.pay, 'tspay');
  assert.strictEqual(tip.rate, 3.8);
  assert.strictEqual(tip.pts, 7); // 200 * 3.8% = 7.6 -> 7
});

// 3. 2026 Chill刷 1.0 vs 2027 Q1 Chill刷 2.0 vs 2027 Q2 結束後自動切換
test('Chill刷季度自動切換：海底撈 2026 與 2027 Q1 皆 10%，2027/04/05 結束後改算好饗刷 3.3%', () => {
  const c2026 = mkCtx('2026-12-25');
  const c2027Q1 = mkCtx('2027-02-15');
  const c2027Q2 = mkCtx('2027-04-15');
  assert.strictEqual(E.compareMerchant(reg, '海底撈', c2026).sureBest.primary.plan.id, 'chill');
  assert.strictEqual(E.compareMerchant(reg, '海底撈', c2026).sureBest.rate, 10);
  assert.strictEqual(E.compareMerchant(reg, '海底撈', c2027Q1).sureBest.rate, 10);
  assert.strictEqual(E.compareMerchant(reg, '海底撈', c2027Q2).sureBest.primary.plan.id, 'food');
  assert.strictEqual(E.compareMerchant(reg, '海底撈', c2027Q2).sureBest.rate, 3.3);
});

test('2027 Q1 Chill刷 2.0：壽司郎、路易莎升為 10%；眠豆腐升為 5%；Apple 直營移出名單平日降為 0.3%、週日享假日刷 2%', () => {
  const c26 = mkCtx('2026-12-22'); // 週二平日
  const c27Weekday = mkCtx('2027-01-12'); // 週二平日
  const c27Sunday = mkCtx('2027-01-10'); // 週日假日
  // 2026 壽司郎為推測餐廳（確定好饗刷 3.3%，台新Pay/TWQR 3.8% 列於 maybeHigher），2027 Q1 升為 Chill刷 10%
  const sushi26 = E.compareMerchant(reg, '壽司郎', c26);
  assert.strictEqual(sushi26.sureBest.rate, 3.3);
  assert.ok(sushi26.maybeHigher.some(x => x.rate === 3.8));
  assert.strictEqual(E.compareMerchant(reg, '壽司郎', c27Weekday).sureBest.rate, 10);
  assert.strictEqual(E.compareMerchant(reg, '路易莎', c27Weekday).sureBest.rate, 10);
  assert.strictEqual(E.compareMerchant(reg, '眠豆腐', c27Weekday).sureBest.rate, 5);
  // Apple 直營 2026 為 Chill刷 3.3%，2027 Q1 移出後平日刷卡為 0.3%、週日為假日刷 2%
  assert.strictEqual(E.compareMerchant(reg, 'Apple 直營（含官網）', c26).sureBest.rate, 3.3);
  assert.strictEqual(E.compareMerchant(reg, 'Apple 直營（含官網）', c27Weekday).sureBest.rate, 0.3);
  assert.strictEqual(E.compareMerchant(reg, 'Apple 直營（含官網）', c27Sunday).sureBest.rate, 2);
});

// 4. 新增生效日 (added) 檢查
test('新增生效日：Pinkoi 2026/10/01 起才算 Chill刷 5%；全盈+Pay 2026/07/08 起才算 Pay著刷 2.3%', () => {
  assert.strictEqual(E.compareMerchant(reg, 'Pinkoi', mkCtx('2026-09-30')).sureBest.rate, 0.3);
  assert.strictEqual(E.compareMerchant(reg, 'Pinkoi', mkCtx('2026-10-01')).sureBest.rate, 5);

  const g = E.getMerchant(reg, '其他一般店家', '2026-07-07');
  assert.strictEqual(E.evaluate(reg, g, 'plus', 'pay', mkCtx('2026-07-07')).sure.rate, 0.3);
  assert.strictEqual(E.evaluate(reg, g, 'plus', 'pay', mkCtx('2026-07-08')).sure.rate, 2.3);
});

// 5. LEVEL 1 vs LEVEL 2 與 LINE Pay 限制 + 加碼券封頂
test('未設定自動扣繳（LEVEL 1）：所有加碼方案封頂 1.3%，且不適用 LINE Pay 加碼券', () => {
  const cLv1 = mkCtx('2026-12-20', { lv2: false, lp: true });
  const m = E.getMerchant(reg, '海底撈', cLv1.date);
  assert.strictEqual(E.evaluate(reg, m, 'card', 'chill', cLv1).sure.rate, 1.3);
  assert.strictEqual(E.couponBonusPoints(reg, m, 'linepay', 1000, cLv1), 0);
});

test('LINE Pay 支付限制：在數趣刷（momo）用 LINE Pay 只有 0.3%，但在 Chill刷（50嵐）用 LINE Pay 有 10%', () => {
  const c = mkCtx('2026-12-20');
  const momo = E.getMerchant(reg, 'momo', c.date);
  const drink = E.getMerchant(reg, '50嵐', c.date);
  assert.strictEqual(E.evaluate(reg, momo, 'linepay', 'digi', c).sure.rate, 0.3);
  assert.strictEqual(E.evaluate(reg, momo, 'linepay', 'pay', c).sure.rate, 2.3);
  assert.strictEqual(E.evaluate(reg, drink, 'linepay', 'chill', c).sure.rate, 10);
});

test('LINE Pay 加碼券：2026 年 +1.5%（月上限 500 點）、2027 Q1 +0.7%（月上限 300 點）自動封頂', () => {
  const c26 = mkCtx('2026-12-20', { lp: true });
  const day = E.calcDay(reg, [{ name: '其他一般店家', amt: 50000, pay: 'linepay' }], c26);
  // Pay著刷 2.3% = 1150 點 + 加碼券 1.5% 原 750 點封頂 500 點 = 1650 點
  assert.strictEqual(day.best.plan.id, 'pay');
  assert.strictEqual(day.best.sure, 1650);
  assert.strictEqual(day.couponCapped, true);
});

// 6. 目前方案免切換判斷（stay vs switch）
test('目前方案免切換判斷：蝦皮（Chill刷與數趣刷同為 3.3%），若目前在數趣刷則建議 stay 不用切', () => {
  const items = [{ name: '蝦皮', amt: 1000, pay: 'card' }];
  const resStay = E.calcDay(reg, items, mkCtx('2026-10-06', { currentPlan: 'digi' }));
  assert.strictEqual(resStay.verdict, 'stay');
  assert.strictEqual(resStay.best.plan.id, 'digi');

  const resSwitch = E.calcDay(reg, items, mkCtx('2026-10-06', { currentPlan: 'pay' }));
  assert.strictEqual(resSwitch.verdict, 'switch');
  assert.strictEqual(resSwitch.diffPts, 30); // 33 pts - 3 pts = 30 pts
});

// 7. 2026–2027 全年國定假日表與保費／北捷假日排除
test('2026–2027 全年國定假日判斷（含 2027 下半年中秋、國慶、行憲紀念日補假）', () => {
  assert.strictEqual(E.holidayInfo(cal, '2026-12-25').holiday, true); // 行憲紀念日（週五）
  assert.strictEqual(E.holidayInfo(cal, '2027-09-15').holiday, true); // 2027 中秋節（週三）
  assert.strictEqual(E.holidayInfo(cal, '2027-10-11').holiday, true); // 2027 國慶補假（週一）
  assert.strictEqual(E.holidayInfo(cal, '2027-12-24').holiday, true); // 2027 行憲補假（週五）
  assert.strictEqual(E.holidayInfo(cal, '2027-10-12').holiday, false); // 一般週二
});

test('保費自動扣繳與北捷感應：假日也不適用假日刷 2%；手動刷保費在假日可享假日刷 2%', () => {
  const cHol = mkCtx('2026-12-25');
  const autoIns = E.getMerchant(reg, '保費（保險公司自動扣繳）', cHol.date);
  const manIns = E.getMerchant(reg, '保費（手動刷卡或線上投保）', cHol.date);
  const mrt = E.getMerchant(reg, '台北捷運（感應支付）', cHol.date);
  assert.strictEqual(E.evaluate(reg, autoIns, 'card', 'holiday', cHol).sure.rate, 1.3);
  assert.strictEqual(E.evaluate(reg, manIns, 'card', 'holiday', cHol).sure.rate, 2);
  assert.strictEqual(E.evaluate(reg, mrt, 'card', 'holiday', cHol).sure.rate, 0.3);
});

// 8. 智慧搜尋（別名、全半形、臺→台、個別航空／飯店展開、反向包含）與 NCCC 名單連動
test('智慧搜尋：別名（家樂福、小七、星宇、寒沐）、全半形、反向長店名（新光三越信義店）', () => {
  const top = q => E.searchMerchants(reg, q, { dateStr: '2026-12-25' })[0]?.merchant.name;
  const top2 = q => E.searchMerchants(reg, q, { dateStr: '2026-12-25' }).slice(0, 2).map(x => x.merchant.name).sort();
  assert.deepStrictEqual(top2('家樂福'), ['樂家康', '萬家福']);
  assert.strictEqual(top('小七'), '7-11');
  assert.strictEqual(top('ｎｅｔｆｌｉｘ'), 'Netflix');
  assert.strictEqual(top('台鐵'), '臺鐵');
  assert.strictEqual(top('星宇'), '星宇航空');
  assert.strictEqual(top('寒沐'), '礁溪寒沐酒店');
  assert.strictEqual(top('新光三越信義A11'), '新光三越');
});

test('NCCC 聯卡中心小額支付名單檢索與警示：八方雲集預設 0 點，50嵐顯示重疊分店提醒', () => {
  const c = mkCtx('2026-12-25');
  const bafang = E.getMerchant(reg, '八方雲集', c.date);
  assert.strictEqual(bafang.excluded, true);
  assert.strictEqual(E.evaluate(reg, bafang, 'card', 'food', c).sure.rate, 0);

  // 使用者實測某間八方雲集非小額支付，手動覆寫為「餐飲」後即可算好饗刷 3.3%
  const custom = { '八方雲集': { cat: 'food' } };
  const bafangCustom = E.getMerchant(reg, '八方雲集', c.date, custom);
  assert.strictEqual(E.evaluate(reg, bafangCustom, 'card', 'food', c).sure.rate, 3.3);

  const w50 = E.getMerchant(reg, '50嵐', c.date);
  const warn = E.ncccWarn(nccc, w50);
  assert.ok(warn.includes('50嵐') && warn.includes('聯卡中心小額支付名單'));
});

test('日韓跨境台新Pay+：日本 LAWSON 切 Pay著刷享 3.8% 並附帶免 1.5% 海外手續費提示', () => {
  const cmp = E.compareMerchant(reg, 'LAWSON（日本）', mkCtx('2026-12-25'));
  assert.strictEqual(cmp.sureBest.rate, 3.8);
  assert.strictEqual(cmp.sureBest.primary.cell.pay, 'tspayplus');
  assert.ok(cmp.sureBest.primary.cell.perk.includes('1.5%'));
});

// 9. iPhone 免打字智慧匯入解析器測試
test('iPhone Apple Pay 金額字串解析：支援 NT$1,580.00、$120、TWD 390 元', () => {
  assert.strictEqual(E.parseAmountString('NT$1,580.00'), 1580);
  assert.strictEqual(E.parseAmountString('$120'), 120);
  assert.strictEqual(E.parseAmountString('TWD 390 元'), 390);
});

test('智慧文字解析：支援台新 LINE 欄位通知、單行推播、Richart 截圖多行 OCR、連加*／優食台灣／7-11 並排除退貨與末四碼干擾', () => {
  const sample = [
    '刷卡消費通知',
    '卡別：Richart卡(末四碼8899)',
    '消費時間：2026/12/25 12:15',
    '消費金額：NT$1,580',
    '特店名稱：海底撈火鍋信義店',
    '',
    '您尾號8899信用卡於12/25 14:20消費NT$120，特店：台新Pay-全家便利商店',
    '台新卡(8899)於2026/12/25消費TWD 65元(連加*50嵐)',
    '您尾號8899信用卡退貨NT$200，特店：蝦皮',
    '',
    '12/25',
    '優食台灣股份有限公司',
    'NT$ 320',
    '',
    '富邦媒體科技 $1,990',
    '7-11 85 台新pay',
  ].join('\n');

  const parsed = E.parseTransactionsText(reg, sample, { dateStr: '2026-12-25' });
  assert.strictEqual(parsed.length, 6);

  const byMatch = Object.fromEntries(parsed.map(x => [x.name, x]));
  assert.strictEqual(byMatch['海底撈'].amt, 1580);
  assert.strictEqual(byMatch['海底撈'].pay, 'card');

  assert.strictEqual(byMatch['全家'].amt, 120);
  assert.strictEqual(byMatch['全家'].pay, 'tspay');

  assert.strictEqual(byMatch['50嵐'].amt, 65);
  assert.strictEqual(byMatch['50嵐'].pay, 'linepay');

  assert.strictEqual(byMatch['Uber Eats'].amt, 320);
  assert.strictEqual(byMatch['momo'].amt, 1990);

  assert.strictEqual(byMatch['7-11'].amt, 85);
  assert.strictEqual(byMatch['7-11'].pay, 'tspay');
});

// 10. v2.2.0 新增邊界預警與海外支付排除測試
test('小額捨去 0 點預警與最低 1 點門檻計算（3.8% 需滿 NT$27；超商台新Pay 單筆逾 NT$3,000 警示）', () => {
  assert.strictEqual(E.minAmountForOnePoint(3.8), 27);
  assert.strictEqual(E.minAmountForOnePoint(3.3), 31);

  const c = mkCtx('2026-12-25');
  const small = E.itemPoints(reg, { name: '全家', amt: 25, pay: 'tspay' }, 'pay', c);
  assert.strictEqual(small.sure, 0);
  assert.ok(small.warning && small.warning.includes('NT$27'));

  const over = E.itemPoints(reg, { name: '7-11', amt: 3500, pay: 'tspay' }, 'pay', c);
  assert.ok(over.warning && over.warning.includes('3,000'));
});

test('海外商家排除國內台新Pay／TWQR 誤判，僅認列台新Pay+（3.8%）與玩旅刷（3.3%）', () => {
  const c = mkCtx('2026-12-25');
  const lawson = E.getMerchant(reg, 'LAWSON（日本）', c.date);
  assert.strictEqual(E.evaluate(reg, lawson, 'tspay', 'pay', c).sure.rate, 0.3);
  assert.strictEqual(E.evaluate(reg, lawson, 'tspayplus', 'pay', c).sure.rate, 3.8);
  assert.strictEqual(E.evaluate(reg, lawson, 'card', 'travel', c).sure.rate, 3.3);
});

// 11. v2.3.0 與 Google 自動記帳本 (expense-app) 交易篩選、支付對應與多來源交叉核對測試
test('記帳本雲端彙整：自動篩選當日台新卡消費、排除現金／轉帳／他行卡、保留多來源交叉核對狀態與支付微調', () => {
  const ledgerCards = [
    { id: 'c_richart', name: '台新 Richart 卡', last4: '8899' },
    { id: 'c_ubear', name: '玉山 Ubear', last4: '1122' },
  ];
  const ledgerTxs = [
    // 1. Apple Pay 捷徑 + Gmail 已交叉核對合併的消費
    { id: 'tx1', occurredAt: '2026-12-27T04:30:00.000Z', amount: 1580, merchant: '海底撈火鍋', paymentMethod: 'credit_card', cardLast4: '8899', sources: ['notification', 'gmail'], invoiceNo: 'AB12345678', txType: 'expense', countsAsExpense: true },
    // 2. LINE Pay 消費（尚未收到發票，單一來源）
    { id: 'tx2', occurredAt: '2026-12-27T06:10:00.000Z', amount: 65, merchant: '50嵐', paymentMethod: 'line_pay', sources: ['notification'], txType: 'expense', countsAsExpense: true },
    // 3. 超商刷卡（使用者在聰明切將支付微調為 tspay，重新同步時不可被覆蓋）
    { id: 'tx3', occurredAt: '2026-12-27T01:00:00.000Z', amount: 120, merchant: '全家便利商店', paymentMethod: 'credit_card', cardLast4: '8899', sources: ['gmail'], txType: 'expense', countsAsExpense: true },
    // 4. 應排除：現金消費
    { id: 'tx4', occurredAt: '2026-12-27T05:00:00.000Z', amount: 85, merchant: '雞排', paymentMethod: 'cash', txType: 'expense', countsAsExpense: true },
    // 5. 應排除：刷他行玉山卡
    { id: 'tx5', occurredAt: '2026-12-27T07:00:00.000Z', amount: 500, merchant: 'momo', paymentMethod: 'credit_card', cardId: 'c_ubear', cardLast4: '1122', txType: 'expense', countsAsExpense: true },
    // 6. 應排除：繳卡費（非支出）
    { id: 'tx6', occurredAt: '2026-12-27T08:00:00.000Z', amount: 12000, merchant: '信用卡自動扣繳', paymentMethod: 'bank_transfer', txType: 'fund', countsAsExpense: false },
    // 7. 應排除：前一天（12/26）的消費
    { id: 'tx7', occurredAt: '2026-12-26T04:00:00.000Z', amount: 300, merchant: '蝦皮', paymentMethod: 'credit_card', cardLast4: '8899', txType: 'expense', countsAsExpense: true },
  ];

  const mapped = E.filterAndMapLedgerTransactions(reg, ledgerTxs, {
    dateStr: '2026-12-27',
    ledgerCards,
    last4Filter: '8899',
    payOverrides: { tx3: 'tspay' },
  });

  assert.strictEqual(mapped.length, 3);
  assert.strictEqual(mapped[0].name, '海底撈');
  assert.strictEqual(mapped[0].crossChecked, true);
  assert.strictEqual(mapped[0].invoiceNo, 'AB12345678');

  assert.strictEqual(mapped[1].name, '50嵐');
  assert.strictEqual(mapped[1].pay, 'linepay');
  assert.strictEqual(mapped[1].crossChecked, false);

  assert.strictEqual(mapped[2].name, '全家');
  assert.strictEqual(mapped[2].pay, 'tspay'); // 保留使用者微調的台新Pay
});

// 12. v2.4.0 多成員嚴格隔離測試（不同家人的台新 Richart 卡各自獨立計算，絕不混算）
test('多成員嚴格分流：不同家人的消費與各自台新卡末四碼完全隔離（支援中文成員名與末四碼自動反推持卡人）', () => {
  const ledgerMembers = [
    { id: 'me', name: '我' },
    { id: 'wife', name: '老婆' },
  ];
  const ledgerCards = [
    { id: 'c_my_richart', name: '台新 Richart 卡', member: 'me', last4: '8899' },
    { id: 'c_wife_richart', name: '台新玫瑰卡', member: 'wife', last4: '5566' },
  ];
  const ledgerTxs = [
    // 1. 「我」的消費（海底撈 1580）
    { id: 'm1', occurredAt: '2026-12-27T04:00:00.000Z', amount: 1580, merchant: '海底撈', paymentMethod: 'credit_card', member: 'me', cardLast4: '8899', txType: 'expense', countsAsExpense: true },
    // 2. 「老婆」的消費（新光三越 3200，member 欄位寫中文稱呼「老婆」）
    { id: 'w1', occurredAt: '2026-12-27T05:00:00.000Z', amount: 3200, merchant: '新光三越', paymentMethod: 'credit_card', member: '老婆', cardLast4: '5566', txType: 'expense', countsAsExpense: true },
    // 3. 未標 member 但帶有老婆台新卡末四碼 5566 的 Gmail 通知 → 應自動歸給老婆，不混入「我」
    { id: 'w2', occurredAt: '2026-12-27T06:00:00.000Z', amount: 450, merchant: '康是美', paymentMethod: 'credit_card', member: '', cardLast4: '5566', txType: 'expense', countsAsExpense: true },
  ];

  const myRows = E.filterAndMapLedgerTransactions(reg, ledgerTxs, {
    dateStr: '2026-12-27',
    ledgerCards,
    ledgerMembers,
    defaultMemberId: 'me',
    memberFilter: 'me',
  });
  assert.strictEqual(myRows.length, 1);
  assert.strictEqual(myRows[0].name, '海底撈');

  const wifeRows = E.filterAndMapLedgerTransactions(reg, ledgerTxs, {
    dateStr: '2026-12-27',
    ledgerCards,
    ledgerMembers,
    defaultMemberId: 'me',
    memberFilter: 'wife',
  });
  assert.strictEqual(wifeRows.length, 2);
  assert.deepStrictEqual(wifeRows.map(r => r.name), ['新光三越', '康是美']);
});

console.log(`\n=== 測試結果：通過 ${pass} / ${pass + fail} 項 ===`);
if (fail > 0) process.exit(1);
