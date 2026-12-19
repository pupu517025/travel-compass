#!/usr/bin/env node
// Enrich approved event cards from their official page and event-specific pages linked from it.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainText, cleanSummary, assessKidFriendly, assessIndoor } from './event-enrichment.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS_PATH = resolve(ROOT, 'data/tourism-events.json');
const LINKS_PATH = resolve(ROOT, 'data/event-detail-links.json');
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone:'Asia/Taipei' });
const USER_AGENT = 'TravelCompassEventResearch/1.0 (+event detail and transport citation)';
const SOCIAL_HOST = /(^|\.)(facebook\.com|instagram\.com|youtube\.com|youtu\.be|line\.me|line\.voom|x\.com|twitter\.com|tiktok\.com)$/i;
const TRANSPORT = /接駁車|接駁資訊|大眾運輸|搭乘(?:捷運|公車|台鐵|火車|高鐵|客運)|(?:捷運|公車|台鐵|火車|高鐵|客運)(?:站|線|轉乘|路線)|停車(?:資訊|場)|步行約|機捷|發車時間|班次|免費接駁|shuttle|public transport|railway|\bMRT\b|\bbus\b|parking/i;
const OFFICIAL_LINK = /官方網站|活動官網|活動網站|活動頁面|活動資訊|交通資訊|交通方式|交通指南|大眾運輸|接駁|交通管制|停車資訊/i;
const SIGNATURE = /節慶|年度盛事|年度活動|季節限定|地方節|祭典|豐年祭|燈會|燈節|嘉年華|跨年|耶誕城|聖誕城|花季|花火|音樂祭|藝術季|文化季|美食|食農|料理|餐飲|咖啡|豆干|豆腐|甜點|農產節|茶博|博覽會|馬拉松|路跑|煙火|民俗|熱氣球|國際|全國|大賞|慶典/;
const RESEARCH_VERSION=10;
let curatedLinks=[];
try { curatedLinks=JSON.parse(await readFile(LINKS_PATH,'utf8')); } catch {}

const decode = value => String(value || '').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
const clean = value => plainText(decode(value));
function attr(tag, name) { return tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'))?.[2] || ''; }
function meta(html, key) {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const name = attr(tag[0], 'name') || attr(tag[0], 'property');
    if (name.toLowerCase() === key.toLowerCase()) return clean(attr(tag[0], 'content'));
  }
  return '';
}
function structuredEvent(html) {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root = JSON.parse(match[1].replace(/^\uFEFF/,''));
      const visit = value => {
        if (!value || typeof value !== 'object') return null;
        const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
        if (types.some(type => /event/i.test(String(type)))) return clean(value.description || '');
        for (const child of Array.isArray(value) ? value : Object.values(value)) { const found = visit(child); if (found) return found; }
        return '';
      };
      const found = visit(root); if (found) return found;
    } catch {}
  }
  return '';
}
function structuredPlace(html) {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root=JSON.parse(match[1].replace(/^\uFEFF/,''));
      const visit=value=>{
        if(!value||typeof value!=='object')return null;
        const types=Array.isArray(value['@type'])?value['@type']:[value['@type']];
        if(types.some(type=>/event/i.test(String(type)))){
          const location=value.location||{};
          const address=location.address||{};
          const addressText=typeof address==='string'?address:[address.addressRegion,address.addressLocality,address.streetAddress].filter(Boolean).join('');
          return {name:typeof location.name==='string'?location.name:'',address:addressText,lat:Number(location.geo?.latitude),lng:Number(location.geo?.longitude)};
        }
        for(const child of Array.isArray(value)?value:Object.values(value)){const found=visit(child);if(found)return found;}
        return null;
      };
      const found=visit(root);if(found)return found;
    } catch {}
  }
  const text=clean(bodyHtml(html)||html);
  const match=text.match(/(?:活動地點|活動場地|舉辦地點|會場|展演地點)[：:\s]*([^。；;\n]{3,100})/);
  return match?{name:match[1].trim(),address:'',lat:null,lng:null}:null;
}
function timeFrom(html) {
  const found=[];
  const text=clean(bodyHtml(html)||html);
  const labeled=/(?:活動時間|開放時間|展演時間|演出時間|亮燈時間|活動時段|入場時間)[：:\s]*([^。；;\n]{2,100})/g;
  for(const match of text.matchAll(labeled)){
    const value=match[1].trim();
    if(/\d{1,2}[:：]\d{2}|全天|全日|不分時段|每日/.test(value))found.push(value.slice(0,100));
  }
  for(const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{
      const visit=value=>{
        if(!value||typeof value!=='object')return;
        const types=Array.isArray(value['@type'])?value['@type']:[value['@type']];
        if(types.some(type=>/event/i.test(String(type)))){
          const start=String(value.startDate||'').match(/T(\d{2}:\d{2})/),end=String(value.endDate||'').match(/T(\d{2}:\d{2})/);
          if(start)found.push(end?`${start[1]}–${end[1]}`:start[1]);
        }
        for(const child of Array.isArray(value)?value:Object.values(value))visit(child);
      };
      visit(JSON.parse(match[1].replace(/^\uFEFF/,'')));
    }catch{}
  }
  return [...new Set(found)].join('；');
}
function bodyHtml(html) {
  return html.match(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)\s*>/i)?.[1]
    || html.match(/<div\b[^>]*class=["'][^"']*(?:article-content|event-content|news-content|detail-content)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]
    || '';
}
function descriptionFrom(html, title) {
  const titlePattern=title?new RegExp(String(title).trim().split('').map(char=>char.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s*'),'ig'):null;
  const body=clean(bodyHtml(html)).split(/交通資訊|交通方式|大眾運輸|接駁資訊|停車資訊|如何前往|下載檔案|資料摘要/i)[0];
  const candidates=[structuredEvent(html),meta(html,'description'),meta(html,'og:description'),body]
    .map(raw=>{
      if(!raw)return '';
      let result=raw;
        const titleMatches=titlePattern?[...result.matchAll(titlePattern)]:[];
        const lastTitle=titleMatches.at(-1);
        const titleAt=lastTitle?.index??-1;
        if(titleAt>=0) result=result.slice(titleAt+lastTitle[0].length);
      else if(/跳到中央內容區塊|網站導覽|首頁/.test(result)) {
        const contentAt=result.search(/活動簡介|活動介紹|活動內容|活動資訊|發布日期/);
        if(contentAt>=0) result=result.slice(contentAt);
      }
        result=result.replace(titlePattern||/$^/,' ').replace(/^(?:(?:活動介紹|藝人卡司|活動資訊|活動簡介|首頁|活動列表)\s*[→>｜|]\s*)+/i,' ').replace(/^[\s→>｜|]*(?:活動介紹|藝人卡司|活動資訊|活動簡介|首頁|活動列表)[\s→>｜|]*/i,' ').replace(/(?:上一則|下一則|回列表|分享至|加入行事曆|下載檔案|資料摘要)[\s\S]*$/i,' ').replace(/\s+/g,' ').trim();
      return result;
    })
    .filter(result=>result&&result.length>=30&&!/(?:cookie|javascript|網站導覽|隱私權政策|class=|href=|index-activty)/i.test(result));
  const result=candidates.sort((a,b)=>b.length-a.length)[0]||'';
  return Array.from(result).slice(0,1600).join('');
}
function transportFrom(html) {
  const sectionHtml=html.replace(/<(script|style|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
  const headings=[...sectionHtml.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
  const transportHeadings=headings.filter(item=>/交通資訊|交通方式|大眾運輸|接駁資訊|停車資訊|交通管制|如何前往/i.test(clean(item[2])));
  const sections=transportHeadings.map(heading=>{
    const next=headings.find(item=>item.index>heading.index&&Number(item[1])<=Number(heading[1]));
    return sectionHtml.slice(heading.index,next?.index??heading.index+9000);
  });
  const sources=sections.length?sections:[bodyHtml(sectionHtml)||sectionHtml];
  const selected=[];
  const scopedTransport=sections.length>0;
  for(const source of sources) {
    const structural=source.replace(/<(?:br|\/p|\/li|\/div|\/h[1-6]|\/tr|\/td)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,' ');
    const sentences=structural.split(/[\r\n]+/).flatMap(line=>line.split(/(?<=[。！？!?])\s*/)).map(clean).map(line=>line.replace(/\s+/g,' ').trim()).filter(line=>line.length>=8&&line.length<=360);
    for(const sentence of sentences) {
      const relevant=scopedTransport?TRANSPORT.test(sentence)||/[0-9０-９]|分鐘|發車|班次|一班|票價|轉乘|步行|站|路線|停車|道路|營運/.test(sentence):TRANSPORT.test(sentence);
      const routeDetail=/接駁|搭乘|轉乘|步行|下車|上車|乘坐至|抵達目標|發車|班次|班距/i.test(sentence);
      const transportMode=/捷運|機捷|公車|客運|火車|台鐵|高鐵|接駁車|轉運站|shuttle|\bMRT\b|\bbus\b/i.test(sentence);
      if(!relevant||!routeDetail||!transportMode||/交通部|旅遊服務|交通安全|交通資訊網|首頁|網站導覽|相關連結|合作單位|主辦單位|場地位置圖|交通管制規劃|路線圖|交通圖卡|免費接駁車[：:]?/i.test(sentence)) continue;
      selected.push(sentence);
    }
  }
  const text=[...new Set(selected)].join('；').replace(/\s+/g,' ').trim();
  return Array.from(text).slice(0,700).join('');
}
function relatedLinks(html, baseUrl) {
  const found=[];
  for(const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href=decode(attr(match[0],'href'));
    const label=clean(match[2]);
    if(!href||!OFFICIAL_LINK.test(`${label} ${href}`)) continue;
    try {
      const url=new URL(href,baseUrl);
      if(!/^https?:$/.test(url.protocol)||SOCIAL_HOST.test(url.hostname)) continue;
      const score=(/接駁|交通|transit|shuttle|parking/i.test(`${label} ${url.href}`)?4:0)+(/官方網站|活動官網|活動網站/i.test(label)?3:0);
      found.push({url:url.href,label:label||'活動延伸資訊',score});
    } catch {}
  }
  return [...new Map(found.sort((a,b)=>b.score-a.score).map(item=>[item.url,item])).values()].slice(0,3);
}
async function fetchPage(url) {
  try {
    const response=await fetch(url,{headers:{'user-agent':USER_AGENT,accept:'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(9000),redirect:'follow'});
    if(!response.ok||!/^(?:text\/html|application\/xhtml\+xml)/i.test(response.headers.get('content-type')||'')) return null;
    return {url:response.url,html:await response.text()};
  } catch { return null; }
}
function pageRef(page,event,curated) {
  const description=descriptionFrom(page.html,event.title);
  const transport=transportFrom(page.html);
  const place=structuredPlace(page.html)||{};
  const time=timeFrom(page.html);
  const resolvedDescription=curated?.description||description;
  const resolvedTransport=curated?.transport||transport;
  if(!resolvedDescription&&!resolvedTransport&&!time&&!place.name&&!place.address&&!curated?.location_name) return null;
  return {name:meta(page.html,'og:site_name')||curated?.name||event.source_name||'活動資訊來源',url:page.url,detail_description:resolvedDescription,detail_summary:resolvedDescription?cleanSummary(resolvedDescription,event.title,180):'',transport_info:resolvedTransport,transport_url:resolvedTransport?(curated?.transport_url||page.url):'',activity_time:time,location_name:curated?.location_name||place.name||'',location_address:place.address||'',location_precision:curated?.location_precision||'',lat:Number.isFinite(place.lat)&&place.lat?place.lat:null,lng:Number.isFinite(place.lng)&&place.lng?place.lng:null,indoor_assessment:curated?.indoor_assessment||''};
}
async function enrich(event) {
  const eventLinks=curatedLinks.filter(link=>link?.title_pattern&&new RegExp(link.title_pattern,'i').test(event.title||''));
  const extraUrls=eventLinks.flatMap(link=>[link.url,link.transport_url].filter(Boolean));
  const urls=[event.source_url,...(event.source_refs||[]).map(ref=>ref?.url),...extraUrls].filter((url,index,all)=>/^https?:\/\//i.test(url||'')&&all.indexOf(url)===index);
  const existing=event.source_refs||[];
  const researched=existing.find(ref=>ref?.detail_research_version===RESEARCH_VERSION&&ref?.detail_researched_at);
  const researchIsFresh=researched&&Date.now()-Date.parse(researched.detail_researched_at)<14*86400000;
  const pages=[];
  if(!researchIsFresh){
    for(const url of urls.slice(0,2)) { const page=await fetchPage(url); if(page) pages.push({page,url}); }
    for(const parent of pages.slice(0,2)) for(const link of relatedLinks(parent.page.html,parent.page.url).slice(0,1)) {
      if(pages.some(item=>item.page.url===link.url)) continue;
      const page=await fetchPage(link.url); if(page) pages.push({page,url:link.url});
    }
    for(const link of eventLinks) if(link.transport_url&&!pages.some(item=>item.page.url===link.transport_url)) {
      const page=await fetchPage(link.transport_url); if(page) pages.push({page,url:link.transport_url});
    }
  }
  const refs=[...existing];
  let changed=false;
    for(const {page} of pages) {
      const curated=eventLinks.find(link=>link.url===page.url||link.transport_url===page.url);
      const detail=pageRef(page,event,curated);
    if(!detail) continue;
    const index=refs.findIndex(ref=>ref?.url===detail.url);
    if(index>=0) refs[index]={...refs[index],...detail,detail_researched_at:new Date().toISOString(),detail_research_version:RESEARCH_VERSION};
    else refs.push({...detail,detail_researched_at:new Date().toISOString(),detail_research_version:RESEARCH_VERSION});
    changed=true;
  }
  if(!changed&&!researchIsFresh) {
    const url=urls[0];
    if(url) {
      const index=refs.findIndex(ref=>ref?.url===url);
      const marker={...(index>=0?refs[index]:{url,name:event.source_name||'活動資訊來源'}),detail_researched_at:new Date().toISOString(),detail_research_version:RESEARCH_VERSION};
      if(index>=0) refs[index]=marker; else refs.push(marker);
      changed=true;
    }
  }
  if(changed) event.source_refs=refs;
  const researchedRefs=refs.filter(ref=>ref?.detail_description||ref?.activity_time||ref?.location_name||ref?.location_address||ref?.transport_info);
  const detailed=researchedRefs.map(ref=>ref.detail_description).filter(Boolean).sort((a,b)=>b.length-a.length)[0]||'';
  if(detailed)event.detail_description=detailed;
  const time=researchedRefs.map(ref=>ref.activity_time).find(Boolean);
  if(time)event.activity_time=time;
  const curatedLocation=researchedRefs.find(ref=>ref.location_name||ref.location_address)||refs.find(ref=>ref?.location_name||ref?.location_address);
  if(curatedLocation){
    event.location_name=curatedLocation.location_name||event.location_name||'';
    event.location_address=curatedLocation.location_address||event.location_address||'';
    if(curatedLocation.lat&&curatedLocation.lng){event.lat=curatedLocation.lat;event.lng=curatedLocation.lng;event.location_precision='event';}
    else if(curatedLocation.location_address){event.location_precision='address';}
    else if(curatedLocation.location_name){event.location_precision=curatedLocation.location_precision|| (event.location_precision==='event'?'event':'place');}
  }
  const evidence=[event.title,event.summary,event.detail_description,...researchedRefs.map(ref=>ref.detail_description)].filter(Boolean).join(' ');
  const family=assessKidFriendly(evidence);
  if(family!=='unknown'){event.kid_friendly_assessment=family;event.kid_friendly=family==='yes';}
  const indoor=researchedRefs.map(ref=>ref.indoor_assessment).find(value=>['indoor','outdoor','mixed'].includes(value))||assessIndoor(evidence);
  if(indoor!=='unknown'){event.indoor_assessment=indoor;event.category=indoor==='indoor'?'室內':indoor==='outdoor'?'大自然':'市區';}
  const missing=[];
  if(!event.start_date||!event.end_date)missing.push('活動日期');
  if(!event.activity_time)missing.push('活動時間');
  if(!event.location_name&&!event.location_address||event.location_precision==='unknown'||event.location_precision==='county')missing.push('活動地點');
  if(!event.detail_description||event.detail_description.length<35)missing.push('活動簡介');
  if(!['yes','no'].includes(event.kid_friendly_assessment))missing.push('親子友善判斷');
  if(!['indoor','outdoor','mixed'].includes(event.indoor_assessment))missing.push('室內／戶外判斷');
  event.missing_fields=missing;
  if(['Pending','NeedsInfo'].includes(event.status))event.status=missing.length?'NeedsInfo':'Pending';
  return changed;
}
async function pool(items,limit,fn) {
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];await fn(item);}}));
}

const catalog=JSON.parse(await readFile(EVENTS_PATH,'utf8'));
const events=(catalog.events||[]).filter(event=>['Approved','Pending','NeedsInfo'].includes(event.status)&&event.end_date>=TODAY&&SIGNATURE.test(`${event.title||''} ${event.summary||''}`));
let enriched=0;
await pool(events,6,async event=>{if(await enrich(event))enriched++;});
await writeFile(EVENTS_PATH,JSON.stringify(catalog,null,2)+'\n','utf8');
const withDescriptions=events.filter(event=>event.detail_description||event.source_refs?.some(ref=>ref?.detail_description)).length;
const withTransport=events.filter(event=>event.source_refs?.some(ref=>ref?.transport_info)).length;
const needsInfo=events.filter(event=>event.status==='NeedsInfo').length;
console.log(`Researched ${events.length} current events; ${enriched} records refreshed; ${withDescriptions} have descriptions, ${withTransport} have sourced transport details, and ${needsInfo} require staff supplementation.`);
