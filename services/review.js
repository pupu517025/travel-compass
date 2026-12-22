(function(){
const SIGNATURE_POSITIVE = /節慶|年度盛事|年度活動|季節限定|地方節|祭典|豐年祭|燈會|燈節|嘉年華|跨年|耶誕城|聖誕城|花季|花火|煙火|音樂祭|藝術季|文化季|美食節|農產節|茶博|茶業博覽會|博覽會|民俗|熱氣球|慶典|豆干|豆腐|食農|地方美食|農村旅遊節|遶境|蜂炮|迎王|花海|桐花祭|文化節|豐年節|觀光季|螢火季|櫻花祭|天燈|龍舟節/;
const SIGNATURE_EXCLUDE = /路跑|馬拉松|自行車|單車|騎乘賽|鐵人三項|泳渡|越野賽|登山賽|運動競賽/;

function isSignatureActivity(event = {}) {
  const text = `${event.title || ''} ${event.summary || ''}`.normalize('NFKC');
  return !SIGNATURE_EXCLUDE.test(text) && SIGNATURE_POSITIVE.test(text);
}


function record(e){return e.source_refs?.find(r=>r?.review)?.review||{}}
function setRecord(e,review){
  e.source_refs=[...(e.source_refs||[]).filter(r=>!r?.review),{review}];
}
function destination(e){
  const place=(e.location_precision==='address'?e.location_address:e.location_precision==='place'?e.location_name:'')?.trim();
  if(place&&/(?:\d+|[一二三四五六七八九十百兩多]+)\s*[間處座個所家](?:百年|特色|在地)?(?:宮廟|寺廟|場館|景點|展區|會場|教會|店家|學校)|各(?:鄉鎮|宮廟|展區|場館)|多點活動|地區$|全市|全縣/.test(place.normalize('NFKC')))return '';
  if(place && place.length>=3 && !/待定|待確認|尚未|全境|各地|多處|周邊|沿線|及周遭|、|；|，|https?:|活動時間|主辦單位|粉絲團|交通資訊|歡迎|查詢|公路里程|路.{0,5}至|K[-~]|境內|鎮公所$|遊樂區內$/.test(place) && (!/[縣市鄉鎮區村里]$/.test(place)||/(森林遊樂區|親水遊憩區|風景特定區)$/.test(place)) && place.length<=65)
    return place.includes(e.city)?place:[e.city,e.district,place].filter(Boolean).join(' ');
  if(e.location_precision==='event'&&e.lat>21&&e.lat<27&&e.lng>118&&e.lng<123)return e.lat+','+e.lng;
  return '';
}
function routeUrl(e,mode){
  const point=destination(e);
  if(!point)return '';
  const params=new URLSearchParams({api:'1',destination:point});
  if(mode)params.set('travelmode',mode);
  return 'https://www.google.com/maps/dir/?'+params;
}
function mapActions(e,mode){
  const point=destination(e);
  if(!point)return '';
  const search='https://www.google.com/maps/search/?'+new URLSearchParams({api:'1',query:point});
  const link=(url,label)=>`<a target="_blank" rel="noopener noreferrer" href="${url.replace(/&/g,'&amp;')}">${label}</a>`;
  return link(search,'📍 查看地圖')+link(routeUrl(e,mode),'🚗 開始導航');
}
function venueRole(e){
  return e.source_refs?.find(r=>r?.venue_role&&r.location_name===e.location_name)?.venue_role||'';
}
function cleanIntro(value){
  let text=String(value||'').trim();
  if(/^(?:發[布佈]日期|更新日期|閱讀人數|人氣)/.test(text)){
    text=text.replace(/^[\s\S]{0,350}?加入\s*(?:Google|iOS)\s*行事曆\s*/i,'')
      .replace(/^(?:(?:(?:發[布佈]日期|更新日期)\s*[:：]?\s*\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?:閱讀人數|人氣)\s*[:：]?\s*[\d,]+)\s*)+/,'');
  }
  return text.trim();
}
function usable(text){
  text=cleanIntro(text);
  if(/^(?:活動日期|活動地點|更新日期|人氣|發布日期)/.test(text))return false;
  return typeof text==='string'&&text.trim().length>=25&&!/活動內容請參考|相關細節可電洽|<[^>]+>|跳到中央|搜尋分類|網站導覽|關於本局|各館室開放|登入以|Log into|Welcome back to Instagram|followers|位粉絲|:::|加入iOS行事曆|最新活動消息、節目表|^發佈日期|^閱讀人數|^開放時間|^準備好被|^」|^為提升旅客上山/i.test(text.trim());
}
function missing(e){
  const m=[];
  if(!e.start_date||!e.end_date||e.end_date<e.start_date)m.push('活動日期');
  else if(record(e).datesPending)m.push('活動日期待確認');
  if(!destination(e))m.push('可導航場址');
  if(![e.detail_description,e.summary].some(usable))m.push('活動簡介');
  if(!/^https?:\/\/[^\s/]+/i.test(e.source_url||''))m.push('來源網址');
  if(!['indoor','outdoor','mixed'].includes(e.indoor_assessment))m.push('室內／戶外判斷');
  return m;
}
function score(e){
  const t=[e.title,e.summary,e.detail_description].join(' ');
  return 1+[/民俗|傳統|百年|地方|在地|原住民|客家|文化|遶境|祭典|特產/,/一年一度|限定|年度|花季|燈會|跨年|豐年|花火/,/體驗|品嚐|手作|展演|市集|遊行|踩街|導覽/,/燈光|煙火|燈會|花海|花火|熱氣球|表演|巡遊|遶境|蜂炮/].filter(p=>p.test(t)).length;
}
function progress(e,today){
  const old=record(e);
  if(old.last===today)return;
  if(old.days>=7){setRecord(e,{...old,last:today});return;}
  const consecutive=Date.parse(today)-Date.parse(old.last)===86400000;
  setRecord(e,{...old,last:today,days:consecutive?(old.days||0)+1:1});
}
globalThis.Review={signature:isSignatureActivity,record,setRecord,destination,routeUrl,mapActions,missing,score,progress,usable,cleanIntro,venueRole};
})();
