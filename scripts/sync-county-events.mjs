#!/usr/bin/env node
// Collect event candidates from curated official county and city calendars.
// New candidates stay Pending; matching records gain provenance without being duplicated.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { plainText, cleanSummary, classifyActivity, isSignatureActivity } from './event-enrichment.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS_PATH = resolve(ROOT, 'data/tourism-events.json');
const SOURCES_PATH = resolve(ROOT, 'data/county-event-sources.json');
const REPORT_PATH = resolve(ROOT, 'data/county-source-status.json');
const PREVIEW_PATH = resolve(ROOT, 'data/tourism-events-preview.js');
const ADMIN_DATA_PATH = resolve(ROOT, 'data/admin-events.js');
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone:'Asia/Taipei' });
const USER_AGENT = 'TravelCompassEventCollector/1.0 (+official public calendar aggregation)';

const taiwanContext = { window:{} };
vm.runInNewContext(await readFile(resolve(ROOT, 'data/taiwan.js'), 'utf8'), taiwanContext);
const TAIWAN = taiwanContext.window.TaiwanData;
const COUNTY_CENTERS = TAIWAN.countyCenter;
const DISTRICTS = Object.fromEntries(Object.entries(TAIWAN.countyData).map(([city, names]) => [city, names.split(' ')]));
const stripTags = plainText;
const decodeHtml = value => String(value || '').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
const normalTitle = value => stripTags(value).normalize('NFKC').replace(/20\d{2}/g,'').replace(/民國\s*\d{2,3}\s*年/g,'').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const hash = value => createHash('sha1').update(value).digest('hex').slice(0,18);
const absoluteUrl = (href, base) => { try { const url = new URL(decodeHtml(href), base); return /^https?:$/.test(url.protocol) ? url.href : ''; } catch { return ''; } };

function fromDateParts(year, month, day) {
  let y = Number(year); if (y < 1900) y += 1911;
  const m = Number(month), d = Number(day);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const result = `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
  return Number.isNaN(Date.parse(`${result}T00:00:00Z`)) ? '' : result;
}
function parseDates(text, defaultYear) {
  const found = [];
  const full = /((?:20\d{2}|1\d{2})\s*(?:[-/.年])\s*\d{1,2}\s*(?:[-/.月])\s*\d{1,2}\s*日?)/g;
  for (const match of text.matchAll(full)) {
    const nums = match[1].match(/\d+/g) || [];
    const value = fromDateParts(nums[0], nums[1], nums[2]);
    if (value) found.push({ value, index:match.index, end:match.index + match[0].length });
  }
  if (defaultYear) {
    const short = /(?<!\d)(\d{1,2})\s*[/.月]\s*(\d{1,2})\s*日?/g;
    for (const match of text.matchAll(short)) {
      if (found.some(item => match.index >= item.index && match.index < item.end)) continue;
      const value = fromDateParts(defaultYear, match[1], match[2]);
      if (value) found.push({ value, index:match.index, end:match.index + match[0].length });
    }
  }
  return [...new Map(found.sort((a,b)=>a.index-b.index).map(item=>[item.value,item])).values()];
}
function eventDateSpan(text, defaultYear) {
  const dates=parseDates(text,defaultYear);
  if(!dates.length)return null;
  const abbreviated=text.match(/((?:20\d{2}|1\d{2})\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2})\s*(?:~|～|〜|至|到|–|—|-)\s*(\d{1,2})\s*日?/);
  if(abbreviated){
    const first=abbreviated[1].match(/\d+/g)||[];
    const start=fromDateParts(first[0],first[1],first[2]);
    const end=fromDateParts(first[0],first[1],abbreviated[2]);
    if(start&&end&&end>=start)return {start,end};
  }
  for(let i=0;i<dates.length-1;i++){
    const between=text.slice(dates[i].end,dates[i+1].index);
    if(between.length<=18&&/[~～〜至到–—-]/.test(between)&&dates[i+1].value>=dates[i].value)return {start:dates[i].value,end:dates[i+1].value};
  }
  return {start:dates[0].value,end:dates[0].value};
}
function pageYear(url) {
  const match = url.match(/[?&](?:year|y)=(\d{4}|1\d{2})/i);
  return match ? Number(match[1]) : Number(TODAY.slice(0,4));
}
function extractLocation(text, city, markup='', structured={}) {
  let district = '';
  for (const item of DISTRICTS[city] || []) if (text.includes(item)) { district = item; break; }
  const mapTag=[...markup.matchAll(/<[^>]+>/g)].find(tag=>/data-lat\s*=/i.test(tag[0])&&/data-lng\s*=/i.test(tag[0]))?.[0]||'';
  const address=structured.address;
  const street=typeof address==='string'?address:address&&typeof address==='object'?address.streetAddress||'':'';
  const addressParts=typeof address==='object'&&address?[address.addressRegion,address.addressLocality,street].filter(Boolean):[];
  const locationAddress=[...new Set(addressParts)].join('');
  const locationName=typeof structured.name==='string'?structured.name.trim():'';
  const geo=structured.geo||{};
  const rawLat=Number(geo.latitude??mapTag.match(/data-lat\s*=\s*["'](-?\d{1,2}\.\d+)["']/i)?.[1]);
  const rawLng=Number(geo.longitude??mapTag.match(/data-lng\s*=\s*["'](-?\d{2,3}\.\d+)["']/i)?.[1]);
  const lat=rawLat, lng=rawLng;
  const hasPoint=Number.isFinite(lat)&&lat!==0&&Number.isFinite(lng)&&lng!==0;
  return { district, lat:hasPoint?lat:null, lng:hasPoint?lng:null, location_address:locationAddress, location_name:locationName,
    location_precision:hasPoint?'event':locationAddress?'address':locationName?'place':'unknown' };
}
function cleanText(html) { return stripTags(html).trim(); }
function eventCardHtml(html, anchorStart, anchorEnd) {
  const stack = [];
  const tags = /<\/?(div|li|article|section|tr|td)\b[^>]*>/gi;
  let match;
  while ((match = tags.exec(html)) && match.index < anchorEnd) {
    const closing = /^<\//.test(match[0]);
    const tag = match[1].toLowerCase();
    if (closing) {
      const index = stack.map(item => item.tag).lastIndexOf(tag);
      if (index >= 0) stack.splice(index);
    } else if (!/\/\s*>$/.test(match[0])) stack.push({ tag, start:match.index, markup:match[0] });
  }
  for (const item of stack.reverse()) {
    const className = item.markup.match(/\bclass\s*=\s*["']([^"']*)["']/i)?.[1] || '';
    const isCard = /event|activity|calendar|schedule|news|article|card|list-item|item|entry|content/i.test(className);
    if (!isCard && !['li','article','tr'].includes(item.tag)) continue;
    const endTags = new RegExp(`<\\/?${item.tag}\\b[^>]*>`, 'gi');
    endTags.lastIndex = item.start;
    let depth = 0, end = -1, token;
    while ((token = endTags.exec(html))) {
      if (/^<\//.test(token[0])) depth--;
      else if (!/\/\s*>$/.test(token[0])) depth++;
      if (depth === 0 && endTags.lastIndex >= anchorEnd) { end = endTags.lastIndex; break; }
    }
    if (end < 0 || end - item.start > 5000) continue;
    const snippet = html.slice(item.start, end);
    const text = cleanText(snippet);
    const dates = text.match(/(?:20\d{2}|1\d{2})\s*[./年-]\s*\d{1,2}\s*[./月-]\s*\d{1,2}/g) || [];
    if (text.length > 1600 || dates.length > 3) continue;
    return snippet;
  }
  return '';
}
function metaContent(html, property) {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!new RegExp(`(?:name|property)=["']${property}["']`, 'i').test(tag[0])) continue;
    const value=tag[0].match(/content=["']([\s\S]*?)["']/i)?.[1];
    if(value)return cleanText(value);
  }
  return '';
}

function makeEvent({title, description='', start, end=start, url, source, city, raw='', structuredLocation={}}) {
  title = cleanText(title).replace(/\s+/g,' ').trim();
  description = cleanSummary(description, title, 240);
  if (!title || title.length < 3 || title.length > 180 || !start || !end || end < TODAY || !city) return null;
  const place = extractLocation(`${title} ${description} ${cleanText(raw)}`, city, raw, structuredLocation);
  const classification=classifyActivity(title,description);
  if(!isSignatureActivity({title,summary:description})) return null;
  return {
    id:`county_${hash(`${city}|${normalTitle(title)}|${start}|${end}`)}`,
    source_id:`${source.name}:${hash(`${normalTitle(title)}|${start}|${end}`)}`,
    source_hash:hash(`${normalTitle(title)}|${description}|${start}|${end}|${url}`),
    status:'Pending', title:/^20\d{2}/.test(title)?title:`${start.slice(0,4)} ${title}`,
    city, district:place.district, start_date:start, end_date:end,
    kid_friendly:classification.kid_friendly, kid_friendly_assessment:'unknown', indoor_assessment:'unknown',
    category:classification.category, summary:cleanSummary(description,title,50) || '活動內容請參考官方公告。',
    lat:place.lat, lng:place.lng, location_precision:place.location_precision,
    location_name:place.location_name, location_address:place.location_address, detail_description:'', activity_time:'', missing_fields:[],
    source_url:url || source.url, source_name:source.name,
    source_refs:[{name:source.name,url:url || source.url,location_address:place.location_address,location_name:place.location_name}]
  };
}

function eventJsonLd(html, source) {
  const result=[];
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root=JSON.parse(match[1].replace(/^\uFEFF/,''));
      const visit=value=>{
        if (!value || typeof value!=='object') return;
        const type=Array.isArray(value['@type'])?value['@type']:[value['@type']];
        if (type.some(item=>String(item).toLowerCase()==='event')) {
          const start=toIsoDate(value.startDate), end=toIsoDate(value.endDate)||start;
          const location=value.location||{};
          const city=source.city;
          const event=makeEvent({title:value.name,description:value.description,start,end,url:absoluteUrl(value.url||location.url||'',source.url),source,city,raw:JSON.stringify(location),structuredLocation:location});
          if(event) result.push(event);
        }
        if(Array.isArray(value)) value.forEach(visit); else Object.values(value).forEach(visit);
      };
      visit(root);
    } catch {}
  }
  return result;
}
function toIsoDate(value) {
  if (!value) return '';
  const match=String(value).match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
  return match?fromDateParts(match[1],match[2],match[3]):'';
}
function extractHtmlCandidates(html, source) {
  const found=[];
  const defaultYear=pageYear(source.url);
  const genericTitle=/^(?:首頁|更多|more|搜尋|search|查看詳情|看活動與周邊票卡|新聞訊息|教育訓練|主管會報|相關機關連結|施政報告|縣政相片|資訊安全宣告|登革熱防治專區|活動資訊|活動快訊|活動行事曆|活動年曆|好康報報)$/i;
  const nonEvent=/轉知|受理申請|補助作業|延長受理|報名至|截止|道路管制|交通管制|防治專區|政策宣導|招標|徵才|職缺|公告周知|施工|停班停課|消費者保護|防災宣導|申請須知|法規|活動報名系統|舉辦.*基金會|永續獎.*參與/;
  const eventSignal=/活動|節|祭|展|市集|音樂|表演|演出|路跑|馬拉松|競賽|藝術|觀光|體驗|講座|工作坊|嘉年華|燈節|花季|選拔|文化|走讀|健行|自行車|書展|親子|跨年|廟會|祭典|煙火|野餐|生活節|博覽會|音樂會|巡演|賞花|運動會|球賽|運動賽|創作|影展|戲劇|戲曲|手作|市民日|嘉年華|節慶|節日/;
  for (const link of html.matchAll(/<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href=absoluteUrl(link[3],source.url);
    let title=cleanText(link[5]).replace(/(?:20\d{2}\s*)?\d{1,2}[./]\d{1,2}\s*(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat|日|一|二|三|四|五|六)?/gi,' ').replace(/\b20\d{2}[./]\d{1,2}[./]\d{1,2}\s*\d{1,2}:\d{2}\b/g,' ').replace(/\b20\s*\.\s*\d{1,2}\s*\d{1,2}:\d{2}\b/g,' ').replace(/(?:開始報名|我要報名|尚未開放|報名截止)[\s\S]*$/,' ').replace(/\s+/g,' ').trim();
    title=title.slice(0,140);
    const urlHost=(()=>{try{return new URL(href).hostname}catch{return ''}})();
    if (!href || href===source.url || /facebook\.com|twitter\.com|x\.com|line\.me|instagram\.com/.test(urlHost) || title.length<4 || title.length>140 || genericTitle.test(title) || nonEvent.test(title) || !eventSignal.test(title)) continue;
    const otherCity=Object.keys(COUNTY_CENTERS).find(city=>city!==source.city&&title.includes(city));
    if(otherCity) continue;
    const index=link.index, left=Math.max(0,index-520), right=Math.min(html.length,index+link[0].length+520);
    const nearby=cleanText(html.slice(left,right));
    const dateSpan=eventDateSpan(nearby,defaultYear);
    if(!dateSpan) continue;
    const {start,end}=dateSpan;
    if(start<TODAY&&end<TODAY) continue;
    const block=eventCardHtml(html,index,index+link[0].length);
    const description=block?cleanSummary(block,title,160):'';
    const event=makeEvent({title,description,start,end,url:href,source,city:source.city,raw:block});
    if(event) found.push(event);
  }
  return found;
}
function parseEvents(html, source) {
  const structured=eventJsonLd(html,source);
  return structured.length ? structured : extractHtmlCandidates(html,source);
}
const EVENT_SIGNAL=/活動|節|祭|展|市集|音樂|表演|演出|路跑|馬拉松|競賽|藝術|觀光|體驗|講座|工作坊|嘉年華|燈節|燈會|花季|文化|走讀|健行|自行車|親子|跨年|耶誕|聖誕|祭典|煙火|野餐|生活節|博覽會|音樂會|賞花|手作|節慶|節日|舞展|舞台|交換|巡迴|晚會|演奏|放映|閱讀/;
async function fetchArticleListEvents(html, source) {
  const links=[];
  for(const match of html.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi)){
    const url=absoluteUrl(match[2],source.url), title=cleanText(match[3]);
    const articleUrl=/[?&]sNo=04\d+/i.test(url)||/\/News_Content(?:2)?\.aspx\?/i.test(url);
    if(!url||!title||!EVENT_SIGNAL.test(title)||!articleUrl||links.some(item=>item.url===url))continue;
    links.push({url,title});
  }
  const found=[];
  for(const item of links.slice(0,15)){
    try{
      const response=await fetch(item.url,{headers:{'user-agent':USER_AGENT,accept:'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(12000)});
      if(!response.ok)continue;
      const article=await response.text();
      const ogTitleTag=article.match(/<meta\b(?=[^>]*property=["']og:title["'])[^>]*>/i)?.[0]||'';
      const ogTitle=ogTitleTag.match(/content=["']([^"']*)["']/i)?.[1]||'';
      const heading=article.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1]||article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
      const title=cleanText(ogTitle||heading||item.title).replace(/\s+/g,' ').trim();
      if(!EVENT_SIGNAL.test(title))continue;
      const rawText=cleanText(article);
      const titleAt=rawText.lastIndexOf(title);
      const content=(titleAt>=0?rawText.slice(titleAt+title.length):rawText).split(/上一則|下一則|回列表/)[0]
        .replace(/發布日期\s*[：:]?\s*(?:20\d{2}|1\d{2})[-/]\d{1,2}[-/]\d{1,2}/g,' ')
        .replace(/最後更新日期\s*[：:]?\s*(?:20\d{2}|1\d{2})[-/]\d{1,2}[-/]\d{1,2}/g,' ');
      const dateContext=content.match(/(?:活動時間|活動日期|活動期間|舉辦日期|展期|活動將於|活動自)[：:\s，,。]*[^。]{0,240}/g)?.join(' ')||'';
      let dateSpan=eventDateSpan(dateContext,TODAY.slice(0,4));
      if(dateSpan){
        const dates=parseDates(dateContext,TODAY.slice(0,4));
        if(dates.length>1&&/展期|延續|至|期間/.test(dateContext))dateSpan={start:dates[0].value,end:dates.at(-1).value};
      }
      if(!dateSpan)continue;
      const metaDescription=metaContent(article,'description')||metaContent(article,'og:description');
      const mainContent=article.match(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)\s*>/i)?.[1]||'';
      const bodyDescription=mainContent?cleanText(mainContent).replace(title,' ').replace(/(?:上一則|下一則|回列表)[\s\S]*$/,' ').trim():'';
      const description=cleanSummary(metaDescription||bodyDescription,title,240);
      const event=makeEvent({title,description,start:dateSpan.start,end:dateSpan.end,url:item.url,source,city:source.city,raw:article});
      if(event)found.push(event);
    }catch{}
  }
  return found;
}
function similarity(a,b) {
  if(a===b) return 1;
  const grams=value=>{const chars=[...value];const set=new Set();for(let i=0;i<chars.length-1;i++)set.add(chars[i]+chars[i+1]);return set;};
  const aa=grams(a),bb=grams(b); if(!aa.size||!bb.size)return 0;
  let common=0; for(const item of aa)if(bb.has(item))common++;
  return 2*common/(aa.size+bb.size);
}
function dateOverlap(a,b) {
  const aStart=Date.parse(`${a.start_date}T00:00:00Z`),aEnd=Date.parse(`${a.end_date}T00:00:00Z`),bStart=Date.parse(`${b.start_date}T00:00:00Z`),bEnd=Date.parse(`${b.end_date}T00:00:00Z`);
  return aStart<=bEnd+86400000 && bStart<=aEnd+86400000;
}
function mergeSources(target, incoming) {
  const refs=[...(target.source_refs||[]),...(incoming.source_refs||[])];
  const merged=new Map();
  for(const ref of refs.filter(ref=>ref?.url||ref?.location_url||ref?.location_address||ref?.location_name)){
    const key=ref.url||ref.location_url||ref.location_address||ref.location_name;
    merged.set(key,{...(merged.get(key)||{}),...ref});
  }
  target.source_refs=[...merged.values()];
  if(!target.source_url)target.source_url=incoming.source_url;
  if(!target.source_name)target.source_name=incoming.source_name;
  return target;
}
function mergeDuplicate(events, candidate) {
  const title=normalTitle(candidate.title);
  const sourceUrl=candidate.source_url;
  const match=events.find(event=>event.city===candidate.city&&sourceUrl&&((event.source_url===sourceUrl)||(event.source_refs||[]).some(ref=>ref.url===sourceUrl)))
    ||events.find(event=>event.city===candidate.city&&dateOverlap(event,candidate)&&similarity(title,normalTitle(event.title))>=0.84);
  if(match){
    mergeSources(match,candidate);
    if(candidate.summary && candidate.summary !== '活動內容請參考官方公告。') match.summary=candidate.summary;
    else if(!cleanSummary(match.summary,match.title,50)) match.summary='活動內容請參考官方公告。';
    if(sourceUrl && ((match.source_url===sourceUrl)||(match.source_refs||[]).some(ref=>ref.url===sourceUrl)) && candidate.title.length<match.title.length) match.title=candidate.title;
    if(match.start_date!==candidate.start_date||match.end_date!==candidate.end_date){match.status='NeedsInfo';delete match.moderated_at;}
    match.start_date=candidate.start_date;match.end_date=candidate.end_date;
    if(candidate.district) match.district=candidate.district;
    if(candidate.location_precision==='event' && candidate.lat && candidate.lng){match.lat=candidate.lat;match.lng=candidate.lng;match.location_precision='event';}
    match.kid_friendly=candidate.kid_friendly;
    if(candidate.kid_friendly_assessment&&candidate.kid_friendly_assessment!=='unknown')match.kid_friendly_assessment=candidate.kid_friendly_assessment;
    match.category=candidate.category;
    return true;
  }
  events.push(candidate);return false;
}
async function fetchSource(source) {
  const started=Date.now();
  try {
    source={...source,url:source.url.replaceAll('{year}',TODAY.slice(0,4))};
    const response=await fetch(source.url,{headers:{'user-agent':USER_AGENT,accept:'text/html,application/xhtml+xml,application/ld+json,application/json;q=0.9,*/*;q=0.8'},signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const html=await response.text();
    if(/Just a moment\.\.\.|Attention Required!|Cloudflare Ray ID/i.test(html.slice(0,6000)))throw new Error('網站阻擋自動讀取（Cloudflare）');
    const events=source.mode==='article-list'?await fetchArticleListEvents(html,source):parseEvents(html,source);
    for(const event of events){
      if(!/活動內容請參考官方公告/.test(event.summary||'')||!event.source_url||event.source_url===source.url)continue;
      try{
        const detailResponse=await fetch(event.source_url,{headers:{'user-agent':USER_AGENT,accept:'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(12000)});
        if(!detailResponse.ok)continue;
        const detail=await detailResponse.text();
        const heading=detail.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||'';
        const headline=cleanText(heading||metaContent(detail,'og:title')).split(/[｜|]/)[0].trim();
        const detailDescription=metaContent(detail,'description')||metaContent(detail,'og:description');
        const cleanDescription=cleanSummary(detailDescription,headline,50);
        if(headline.length>=3&&headline.length<140){
          const year=event.start_date.slice(0,4);
          event.title=/^20\d{2}/.test(headline)?headline:`${year} ${headline}`;
          event.id=`county_${hash(`${event.city}|${normalTitle(event.title)}|${event.start_date}|${event.end_date}`)}`;
          event.source_id=`${source.name}:${hash(`${normalTitle(event.title)}|${event.start_date}|${event.end_date}`)}`;
        }
        if(cleanDescription)event.summary=cleanDescription;
        const classification=classifyActivity(event.title,detailDescription||event.summary);
        event.kid_friendly=classification.kid_friendly;event.category=classification.category;
        event.source_hash=hash(`${normalTitle(event.title)}|${event.summary}|${event.start_date}|${event.end_date}|${event.source_url}`);
      }catch{}
    }
    return {source:source.name,city:source.city,url:source.url,status:'ok',http_status:response.status,bytes:Buffer.byteLength(html),candidates:events.length,elapsed_ms:Date.now()-started,events};
  } catch(error) {
    return {source:source.name,city:source.city,url:source.url,status:'error',error:error.message,elapsed_ms:Date.now()-started,events:[]};
  }
}
async function runPool(items,limit,worker) {
  const out=new Array(items.length);let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const index=next++;out[index]=await worker(items[index]);}}));
  return out;
}

const existing=JSON.parse(await readFile(EVENTS_PATH,'utf8'));
const sources=JSON.parse(await readFile(SOURCES_PATH,'utf8')).filter(source=>source.enabled);
const reports=await runPool(sources,4,fetchSource);
const events=existing.events||[];
let imported=0, duplicates=0;
for(const report of reports) for(const candidate of report.events) {
  if(mergeDuplicate(events,candidate)) duplicates++; else imported++;
}
for(const event of events) {
  const summary=cleanSummary(event.summary,event.title,50);
  event.summary=summary||'活動內容請參考官方公告。';
}
existing.events=events; existing.count=events.length; existing.county_sources_updated_at=new Date().toISOString();
await writeFile(EVENTS_PATH,JSON.stringify(existing,null,2)+'\n','utf8');
const approved=events.filter(event=>event.status==='Approved');
await writeFile(PREVIEW_PATH,`window.LOCAL_APPROVED_EVENTS = ${JSON.stringify(approved)};\n`,'utf8');
await writeFile(ADMIN_DATA_PATH,`window.ADMIN_EVENTS = ${JSON.stringify(events)};\n`,'utf8');
const summary={fetched_at:new Date().toISOString(),sources:reports.map(({events,...report})=>report),source_count:sources.length,successful:reports.filter(report=>report.status==='ok').length,failed:reports.filter(report=>report.status==='error').length,candidates:reports.reduce((sum,report)=>sum+(report.candidates||0),0),new_pending:imported,merged_duplicates:duplicates,total_events:events.length,approved:approved.length};

let history=[];
try{history=JSON.parse(await readFile(resolve(ROOT,'data/county-source-status.json'),'utf8')).history||[];}catch{}
summary.history=[{day:TODAY,successful:summary.successful,failed:summary.failed,candidates:summary.candidates,imported,duplicates},...history.filter(h=>h.day!==TODAY)].slice(0,30);
await writeFile(REPORT_PATH,JSON.stringify(summary,null,2)+'\n','utf8');
console.log(`County sources: ${summary.successful}/${summary.source_count} reachable; ${summary.candidates} candidates; ${imported} new events, ${duplicates} merged as duplicates.`);
for(const report of reports) console.log(`${report.status==='ok'?'OK':'SKIP'} ${report.city} · ${report.source} · ${report.candidates||0} 筆${report.error?` · ${report.error}`:''}`);
