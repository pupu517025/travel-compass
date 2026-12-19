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

function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
