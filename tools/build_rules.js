/**
 * 整合建置腳本：將 Xuancissus/richart-point-switcher 的 rules.json
 * 與 shuadui/shuadui.github.io 的 richart_plans.json + extras.json
 * 合併為統一、完整且結構化的 data/rules.json。
 */
const fs = require('fs');
const path = require('path');

const srcX = 'C:/Users/User/.gemini/antigravity/brain/f2b7a624-183f-4e08-9434-67cd9ca61953/scratch/repos/xuancissus';
const srcS = 'C:/Users/User/.gemini/antigravity/brain/f2b7a624-183f-4e08-9434-67cd9ca61953/scratch/repos/shuadui';
const outPath = path.join(__dirname, '..', 'data', 'rules.json');

const xRules = JSON.parse(fs.readFileSync(path.join(srcX, 'rules.json'), 'utf8'));
const sPlans = JSON.parse(fs.readFileSync(path.join(srcS, 'data', 'richart_plans.json'), 'utf8'));
const sExtras = JSON.parse(fs.readFileSync(path.join(srcS, 'data', 'extras.json'), 'utf8'));

// 展開個別航空公司、旅行社、飯店與日韓台新Pay+通路（原本 xuancissus 合併成單一項目，這裡同時保留總稱並展開個別品牌供精準搜尋）
const extraOfficialBlocks = [
  {
    names: [
      '中華航空', '長榮航空', '星宇航空', '台灣虎航', '國泰航空',
      '華信航空', '立榮航空', '樂桃航空', '阿聯酋航空', '亞洲航空',
      '酷航', '捷星航空', '新加坡航空', '日本航空', '越捷航空'
    ],
    group: 'travel',
    plans: { travel: 3.3 },
    kw: '航空 機票 airline flight',
    note: '限航空公司官網、官方 App 或臨櫃購票；透過第三方平台或旅行社代訂依該平台規則計算。'
  },
  {
    names: [
      '雄獅旅遊', '易遊網', '東南旅遊', '可樂旅遊', '長汎假期',
      '五福旅遊', '喜鴻假期', '易飛旅遊', '燦星旅遊', '加利利旅行社',
      '鳳凰國際旅行社', '山富旅遊', '行健旅遊'
    ],
    group: 'travel',
    plans: { travel: 3.3 },
    kw: '旅行社 跟團 機加酒 旅遊 eztravel lion colatour',
    note: '限直營通路與官網消費，加盟店不算。'
  },
  {
    names: [
      '晶華國際酒店集團', '雲朗觀光', '台灣萬豪國際集團旗下飯店', '煙波國際觀光集團',
      '老爺酒店集團', '福華集團', '漢來飯店事業群', '台北君悅酒店',
      '高雄洲際酒店', '臺中勤美洲際酒店', '礁溪寒沐酒店'
    ],
    group: 'hotel',
    plans: { food: 3.3 },
    kw: '飯店 酒店 住宿 hotel resort',
    note: '屬好饗刷「指定飯店」3.3%；不含餐券、住宿券等票券或第三方訂房網代訂（訂房網如 Agoda/Booking 請切玩旅刷）。'
  },
  {
    names: ['LAWSON（日本）', 'BicCamera（日本）', 'GS25（韓國）', 'DAISO（韓國）'],
    group: 'travel',
    plans: { travel: 3.3 },
    overseas: true,
    defaultPay: 'tspayplus',
    kw: '日本 韓國 海外 超商 電器 大創 lawson biccamera gs25 daiso',
    note: '海外實體消費切玩旅刷 3.3%；若使用「台新Pay+」綁定支付並切「Pay著刷」可享 3.8% 且日韓交易免 1.5% 國外交易手續費！'
  }
];

// 強化區塊：為 Chill刷 的手搖飲／咖啡與 CAFE ACME 補上好饗刷 3.3% 次選（依餐飲簽單認定，酒吧除外），並補上新增生效日 added
const blocks = JSON.parse(JSON.stringify(xRules.blocks));
const storeBlock = blocks.find(b => b.type === 'stores');

for (const item of storeBlock.items) {
  // 50嵐等手搖飲若未切 Chill刷 或 Chill刷 到期後，若門市簽單屬餐飲亦可歸入好饗刷 3.3%（加註說明）
  if (item.group === 'drink' && item.plans && item.plans.chill === 10 && !item.plans.food) {
    item.maybe = Object.assign({}, item.maybe || {}, { food: 3.3 });
  }
  // 新增生效日（來自 shuadui 精細紀錄）
  if (item.names.includes('Pinkoi')) {
    item.added = Object.assign({}, item.added || {}, { chill: '2026-10-01' });
  }
  if (item.names.includes('台灣代駕')) {
    item.added = Object.assign({}, item.added || {}, { chill: '2026-10-01' });
  }
  if (item.names.includes('智生活')) {
    item.added = Object.assign({}, item.added || {}, { daily: '2026-07-08' });
  }
}

storeBlock.items.push(...extraOfficialBlocks);

// 合併豐富的別名表（來自 shuadui extras.json + 擴充常見台灣搜尋詞）
const mergedAliases = Object.assign({}, sExtras.aliases, {
  '家樂福': ['萬家福', '樂家康'],
  '家樂福超市': ['樂家康'],
  '家樂福量販': ['萬家福'],
  'Carrefour': ['萬家福', '樂家康'],
  '小七': ['7-11'],
  '711': ['7-11'],
  '7-ELEVEN': ['7-11'],
  '統一超商': ['7-11'],
  'FamilyMart': ['全家'],
  '全家便利商店': ['全家'],
  '全聯': ['全聯福利中心', '大全聯'],
  'PX Mart': ['全聯福利中心'],
  '大潤發': ['大全聯'],
  '驚安的殿堂': ['唐吉軻德'],
  'DON DON DONKI': ['唐吉軻德'],
  'DONKI': ['唐吉軻德'],
  'Coupang': ['酷澎'],
  'SKM': ['新光三越'],
  'skm pay': ['新光三越'],
  '台鐵': ['臺鐵'],
  '火車': ['臺鐵'],
  'THSR': ['高鐵'],
  '台灣高鐵': ['高鐵'],
  '三井': ['MITSUI OUTLET PARK', 'LaLaport'],
  '三井Outlet': ['MITSUI OUTLET PARK'],
  '誠品線上': ['誠品生活'],
  'AirAsia': ['亞洲航空'],
  'Jetstar': ['捷星航空'],
  'Peach': ['樂桃航空'],
  'Scoot': ['酷航'],
  'China Airlines': ['中華航空'],
  '華航': ['中華航空'],
  'EVA Air': ['長榮航空'],
  '長榮': ['長榮航空'],
  'STARLUX': ['星宇航空'],
  '星宇': ['星宇航空'],
  '虎航': ['台灣虎航'],
  '日航': ['日本航空'],
  'JAL': ['日本航空'],
  '新航': ['新加坡航空'],
  'Switch': ['Nintendo'],
  '任天堂': ['Nintendo'],
  'PS5': ['PlayStation'],
  'PSN': ['PlayStation'],
  "McDonald's": ['麥當勞'],
  '麥當當': ['麥當勞'],
  'KFC': ['肯德基'],
  'Hi-Life': ['萊爾富'],
  'OK mart': ['OK超商'],
  '車麻吉': ['Autopass（車麻吉）'],
  'Autopass': ['Autopass（車麻吉）'],
  '兩廳院': ['OPENTIX'],
  'OPENTIX兩廳院文化生活': ['OPENTIX'],
  '王品瘋Pay': ['王品集團（王品瘋Pay）'],
  'Apple直營': ['Apple 直營（含官網）'],
  'Apple官網': ['Apple 直營（含官網）'],
  'App Store': ['Apple 媒體服務（App Store、iCloud）'],
  'iCloud': ['Apple 媒體服務（App Store、iCloud）'],
  '可不可': ['可不可熟成茶行'],
  '可不可熟成紅茶': ['可不可熟成茶行'],
  'Uber台灣': ['Uber（台灣）'],
  'Uber海外': ['Uber（海外）'],
  '君悅': ['台北君悅酒店'],
  '寒沐': ['礁溪寒沐酒店'],
  '萬豪': ['台灣萬豪國際集團旗下飯店'],
  '煙波': ['煙波國際觀光集團'],
  '晶華': ['晶華國際酒店集團'],
  '北捷': ['台北捷運（感應支付）'],
  '台北捷運': ['台北捷運（感應支付）'],
  '繳稅': ['水電瓦斯、電信代扣、繳稅、規費'],
  '繳稅費': ['水電瓦斯、電信代扣、繳稅、規費'],
  // 台灣信用卡帳單／刷卡通知常見請款法人登記名稱對照
  '優食台灣': ['Uber Eats'],
  '優食': ['Uber Eats'],
  'UBEREATS': ['Uber Eats'],
  '富胖達': ['Foodpanda'],
  'FOODPANDA': ['Foodpanda'],
  '富邦媒體': ['momo'],
  '富邦momo': ['momo'],
  'MOMOSHOP': ['momo'],
  '網路家庭': ['PChome'],
  'PCHOME': ['PChome'],
  '蝦皮娛樂電商': ['蝦皮'],
  '新加坡商蝦皮': ['蝦皮'],
  'SHOPEE': ['蝦皮'],
  '酷澎股份有限公司': ['酷澎'],
  'COUPANG': ['酷澎'],
  '統一生活': ['康是美'],
  '統一生活事業': ['康是美'],
  '台灣屈臣氏': ['屈臣氏'],
  '寶雅國際': ['寶雅'],
  '悠旅生活': ['星巴克'],
  'STARBUCKS': ['星巴克'],
  '宜家家居': ['IKEA'],
  '台灣優衣庫': ['UNIQLO'],
  '台灣極優': ['GU'],
  '台灣無印良品': ['無印良品'],
  'MUJI': ['無印良品'],
  '台灣麥當勞': ['麥當勞'],
  '和德昌': ['麥當勞'],
  '富利餐飲': ['肯德基'],
  '台灣中油': ['中油直營'],
  '國營臺灣鐵路': ['臺鐵'],
  '臺灣鐵路': ['臺鐵'],
  '台灣高速鐵路': ['高鐵'],
  '新加坡商優步': ['Uber（台灣）'],
  '優步': ['Uber（台灣）'],
  'NETFLIX.COM': ['Netflix'],
  'DISNEYPLUS': ['Disney+'],
  'OPENAI': ['ChatGPT'],
  'CHATGPT': ['ChatGPT'],
  'ANTHROPIC': ['Claude'],
  'CLAUDE.AI': ['Claude'],
  'NOTION.SO': ['Notion'],
  'CANVA': ['Canva'],
  'APPLE.COM/BILL': ['Apple 媒體服務（App Store、iCloud）'],
  'GOOGLE*YOUTUBE': ['YouTube Premium'],
  'SPOTIFY': ['Spotify']
});

const unified = {
  _about: '台新 Richart 卡整合優化版規則資料庫（融合 Xuancissus/richart-point-switcher 與 shuadui/shuadui.github.io）',
  version: '2026.12.25-unified',
  checked: '2026/12/24',
  period: xRules.period,
  commonRules: sPlans.common_rules,
  rates: xRules.rates,
  coupon: xRules.coupon,
  payAdded: { plus: '2026-07-08' },
  channelPay: xRules.channelPay,
  texts: xRules.texts,
  nccc: xRules.nccc,
  renamed: xRules.renamed,
  plans: xRules.plans,
  chillSeasons: xRules.chillSeasons,
  aliases: mergedAliases,
  planCatalog: sPlans.plans,
  blocks
};

fs.writeFileSync(outPath, JSON.stringify(unified, null, 2), 'utf8');
console.log('Successfully generated unified data/rules.json! Size:', fs.statSync(outPath).size, 'bytes');
