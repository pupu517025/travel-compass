const decodeHtml = value => String(value || '')
  .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

export function plainText(value) {
  return decodeHtml(String(value || '')
    .replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(?:p|div|li|br|h[1-6]|tr|td|section|article)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' '))
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim();
}

const SIGNATURE_POSITIVE = /節慶|年度盛事|年度活動|季節限定|地方節|祭典|豐年祭|燈會|燈節|嘉年華|跨年|耶誕城|聖誕城|花季|花火|煙火|音樂祭|藝術季|文化季|美食節|農產節|茶博|茶業博覽會|博覽會|民俗|熱氣球|慶典|豆干|豆腐|食農|地方美食|農村旅遊節/;
const SIGNATURE_EXCLUDE = /路跑|馬拉松|自行車|單車|騎乘賽|鐵人三項|泳渡|越野賽|登山賽|運動競賽/;

export function isSignatureActivity(event = {}) {
  const text = `${event.title || ''} ${event.summary || ''} ${event.source_category || ''}`.normalize('NFKC');
  return !SIGNATURE_EXCLUDE.test(text) && SIGNATURE_POSITIVE.test(text);
}

export function cleanSummary(value, title = '', limit = 100) {
  let result = plainText(value);
  if (/^(?:活動內容)?請參考官方公告[。.!！]?\s*$/.test(result)) return '';
  if (title) result = result.replace(new RegExp(escapeRegExp(plainText(title)), 'ig'), ' ');
  result = result.replace(/^(?:活動簡介|活動介紹|活動內容|簡介|摘要|詳細資訊|活動資訊)\s*[:：]?\s*/i, '')
    .replace(/(?:查看詳情|點我報名|立即報名|我要報名|活動詳情|官方活動資訊|詳情請見)[\s\S]*$/i, '')
    .replace(/(?:活動時間|活動日期|活動期間|活動地點|展覽地點|地址|主辦單位|承辦單位|聯絡電話|聯絡方式|報名時間|報名網址|發布日期|最後更新日期)\s*[:：｜|]?[^。！？!?\n]*/g, ' ')
    .replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
  if (result.length < 8 || /^[」』】》〕）),，。；：:!?！？]+/.test(result) || /(?:class|id|href|src|style|data-[\w-]+)\s*=|<\/?[a-z][^>]*>|(?:^|\s)[\w-]+=["']|(?:activty|activity)[-_][\w-]*["']>|開始報名|報名截止|上一則|下一則|回列表/i.test(result)) return '';
  const titleCore = plainText(title).replace(/20\d{2}/g, '').replace(/[\s\p{P}\p{S}]/gu, '');
  const summaryCore = result.replace(/[\s\p{P}\p{S}]/gu, '');
  if (summaryCore.length >= 5 && titleCore.includes(summaryCore)) return '';

  const sentences = result.split(/(?<=[。！？!?])\s*/).map(item => item.trim()).filter(Boolean);
  const useful = sentences.find(item => item.length >= 8 && !/^(?:活動內容請參考|詳情請見|相關細節可電洽|相關內容請洽|更多資訊請|相關.*(?:電話|電洽|請洽)|聯絡電話)/.test(item)) || (sentences.length ? '' : result);
  if (!useful) return '';
  if (useful.length <= limit) {
    if (useful.length >= Math.min(32, limit - 5) && !/[。！？!?…]$/.test(useful)) return `${useful}…`;
    return useful;
  }

  const clauses = useful.split(/[，,；;：:、]/).map(item => item.trim()).filter(item => item.length >= 8);
  const clause = clauses.find(item => Array.from(item).length <= limit);
  if (clause) return `${clause}…`;
  const chars = Array.from(useful);
  return `${chars.slice(0, Math.max(1, limit - 1)).join('').trimEnd()}…`;
}

export function classifyActivity(title, summary, sourceCategory = '') {
  const text = `${title || ''} ${summary || ''} ${sourceCategory || ''}`.normalize('NFKC');
  const familyPositive = /親子|兒童|孩童|小朋友|幼兒|家庭日|闔家|全家(?:同樂|參與|出遊)|親子友善|親子體驗|兒童友善|兒童劇|兒童節|親子手作|適合帶小孩|適合兒童|兒童可入場|全齡|全年齡|不限年齡|parent[ -]?child|family friendly|for families|children welcome|all ages|family|children|kids/i;
  const familyNegative = /成人限定|限18歲|18歲以上|未滿18歲不得|單身聯誼|品酒|酒吧|夜店|成人展|不適合兒童|不適合親子|禁止兒童|兒童不宜|親子不宜|adult only|18\+|singles|wine tasting|night ?club/i;
  const kidFriendly = familyPositive.test(text) && !familyNegative.test(text);

  const indoor = /室內|室內場地|展覽|博物館|美術館|劇場|演藝廳|音樂廳|圖書館|展演中心|會議室|室內展|電影院|戲院|indoor|museum|exhibition|gallery|theatre|theater|concert hall/i;
  const outdoor = /戶外|露天|步道|森林|海岸|海邊|草地|公園|河濱|山區|登山|健行|路跑|馬拉松|騎乘|自行車|賞花|野餐|親水|沙灘|outdoor|trail|forest|coast|hiking|marathon|cycling|beach|park|nature/i;
  const hasIndoor = indoor.test(text);
  const hasOutdoor = outdoor.test(text);
  const category = hasIndoor && !hasOutdoor ? '室內'
    : hasOutdoor || /自然|生態|森林|山海|步道|戶外|賞花|健行|親水|阿里山|日出|賞櫻|賞楓|山林|nature|ecolog/i.test(text) ? '大自然'
    : '市區';
  return { kid_friendly:kidFriendly, category };
}

export function assessKidFriendly(value) {
  const text = plainText(value).normalize('NFKC');
  if (/成人限定|限18歲|18歲以上|未滿18歲不得|單身聯誼|品酒|夜店|成人展|不適合兒童|不適合親子|禁止兒童|兒童不宜|親子不宜|adult only|18\+|singles|wine tasting|night ?club/i.test(text)) return 'no';
  if (/親子友善|適合親子|親子活動|親子體驗|兒童友善|適合兒童|適合帶小孩|全家同樂|闔家|家庭日|兒童節|兒童劇|兒童可入場|全齡|全年齡|不限年齡|family friendly|children welcome|all ages|kids welcome/i.test(text)) return 'yes';
  return 'unknown';
}

export function assessIndoor(value) {
  const text = plainText(value).normalize('NFKC');
  const indoor = /室內|室內場地|室內展|館內|展覽|博物館|美術館|劇場|演藝廳|音樂廳|圖書館|展演中心|會議室|電影院|戲院|indoor|museum|exhibition|gallery|theatre|theater|concert hall/i.test(text);
  const outdoor = /戶外|露天|戶外場地|步道|森林|海岸|海邊|草地|公園|河濱|山區|登山|健行|路跑|馬拉松|騎乘|自行車|賞花|野餐|親水|沙灘|outdoor|trail|forest|coast|hiking|marathon|cycling|beach|park|nature/i.test(text);
  if (indoor && outdoor) return 'mixed';
  if (indoor) return 'indoor';
  if (outdoor) return 'outdoor';
  return 'unknown';
}

// Conservative first pass for activities that have not been published yet.
// The explicit-source rules above remain authoritative; these rules use clear
// event formats when the official page omits an explicit family/venue label.
export function assessUnpublishedActivity(event) {
  const evidence = plainText([
    event?.title, event?.summary, event?.detail_description,
    event?.location_name, event?.location_address,
    ...(event?.source_refs || []).flatMap(ref => [ref?.detail_description, ref?.detail_summary, ref?.location_name, ref?.location_address])
  ].filter(Boolean).join(' ')).normalize('NFKC');
  const explicitKid = assessKidFriendly(evidence);
  const kidNegative = /成人限定|限18歲|18歲以上|未滿18歲不得|單身聯誼|品酒|成人展|不適合兒童|不適合親子|禁止兒童|兒童不宜|親子不宜|adult only|18\+/i.test(evidence);
  const kidPositiveFormat = /親子|兒童|孩童|小朋友|幼兒|家庭日|闔家|全家同樂|全齡|全年齡|兒童劇|兒童節|親子手作|耶誕|聖誕|燈會|燈節|花季|花海|花卉|市集|嘉年華|祭典|廟會|民俗|藝術季|文化季|地方節|農產節|美食節|豆干|豆腐|農村派對|光影展|光影節|花燈|花毯|設計展|木雕藝術節|科學節|展覽|美展|博覽會|音樂節|音樂祭|生活節|旅遊節|夏日節|仲夏節|觀光節|豐年節|媽祖|星空季|螢火季|賞櫻|賞楓|花火節|文化觀光季|婚禮/i.test(evidence);
  const challengingParticipation = /馬拉松|自行車賽|單車賽|自行車旅遊節|泳渡|登山賽|越野賽|挑戰賽|鐵人三項|環花東365|花蓮200\s*[&及與]\s*100/i.test(evidence);
  let kid = explicitKid;
  if (kid === 'unknown') {
    if (kidNegative || challengingParticipation) kid = 'no';
    else if (kidPositiveFormat) kid = 'yes';
  }

  let indoor = assessIndoor(evidence);
  if (indoor === 'unknown') {
    const indoorFormat = /展覽|美術展|美展|博物館|美術館|劇場|戲劇|音樂廳|演藝廳|講座|論壇|研討會|讀書會|書店|電影|影展|工作坊|手作體驗|室內展|文化館|文化中心|展演中心|圖書館|館慶|商場|百貨|宴會|豆宴|會員展|書法展|藝術博覽會|美食展|國際書展|時裝週|時裝展|文化創意博覽會|茶業博覽會|茶博覽會|農業博覽會|展售會|商展|旅展|書展/i.test(evidence);
    const outdoorFormat = /戶外|露天|街頭|老街|街區|公園|河濱|海岸|海邊|山區|古道|步道|花田|花海|田中|田野|廣場|煙火|跨年晚會|跨年演唱會|路跑|馬拉松|自行車賽|泳渡|野餐|農村|夜巡|巡禮|踩舞|海島開唱|花燈|燈會|燈節|光影節|花季|花毯|祭典|廟會|嘉年華|市集|農村派對|戶外表演|公路賽|高空煙火|跨河煙火|耶誕城|聖誕城|耶誕樹|聖誕樹|星空|螢火|花火|火旁龍|賞鷹|賞櫻|賞楓|森林|濕地|農場|水岸|宮廟|繞境|豐年節|跑水節|湖畔|海上|山谷|戶外音樂會/i.test(evidence);
    if (indoorFormat && outdoorFormat) indoor = 'mixed';
    else if (indoorFormat) indoor = 'indoor';
    else if (outdoorFormat) indoor = 'outdoor';
  }
  return { kid_friendly_assessment:kid, indoor_assessment:indoor, evidence_text:evidence };
}

function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
