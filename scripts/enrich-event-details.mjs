#!/usr/bin/env node
// Enrich approved event cards from their official page and event-specific pages linked from it.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainText, cleanSummary } from './event-enrichment.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS_PATH = resolve(ROOT, 'data/tourism-events.json');
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone:'Asia/Taipei' });
const USER_AGENT = 'TravelCompassEventResearch/1.0 (+event detail and transport citation)';
const SOCIAL_HOST = /(^|\.)(facebook\.com|instagram\.com|youtube\.com|youtu\.be|line\.me|line\.voom|x\.com|twitter\.com|tiktok\.com)$/i;
const TRANSPORT = /交通資訊|交通方式|大眾運輸|如何前往|接駁|交通管制|停車資訊|停車場|公車|捷運|台鐵|火車|高鐵|客運|步行約|搭乘|shuttle|public transport|railway|\bMRT\b|\bbus\b|parking/i;
const OFFICIAL_LINK = /官方網站|活動官網|活動網站|活動頁面|活動資訊|交通資訊|交通方式|大眾運輸|接駁|交通管制|停車資訊/i;
const SIGNATURE = /節慶|年度盛事|年度活動|季節限定|地方節|祭典|豐年祭|燈會|燈節|嘉年華|跨年|耶誕城|聖誕城|花季|花火|音樂祭|藝術季|文化季|美食節|農產節|茶博|博覽會|馬拉松|路跑|煙火|民俗|熱氣球|國際|全國|大賞|慶典/;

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
function bodyHtml(html) {
  return html.match(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)\s*>/i)?.[1]
    || html.match(/<div\b[^>]*class=["'][^"']*(?:article-content|event-content|news-content|detail-content)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]
    || '';
}
function descriptionFrom(html, title) {
  const titlePattern=title?new RegExp(String(title).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'ig'):null;
  const body=clean(bodyHtml(html)).split(/交通資訊|交通方式|大眾運輸|接駁資訊|停車資訊|如何前往/i)[0];
  const candidates=[structuredEvent(html),body,meta(html,'description'),meta(html,'og:description')]
    .map(raw=>raw&&raw.replace(titlePattern||/$^/,' ').replace(/(?:上一則|下一則|回列表|分享至|加入行事曆)[\s\S]*$/i,' ').replace(/\s+/g,' ').trim())
    .filter(result=>result&&result.length>=30&&!/(?:cookie|javascript|網站導覽|隱私權政策|class=|href=|index-activty)/i.test(result));
  const result=candidates.sort((a,b)=>b.length-a.length)[0]||'';
  return Array.from(result).slice(0,1600).join('');
}
function transportFrom(html) {
  const structural = html.replace(/<(?:br|\/p|\/li|\/div|\/h[1-6]|\/tr|\/td)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,' ');
  const lines = structural.split(/[\r\n]+/).map(clean).map(line=>line.replace(/\s+/g,' ').trim()).filter(line=>line.length>=8);
  const selected=[];
  for(let i=0;i<lines.length;i++) {
    if(!TRANSPORT.test(lines[i])) continue;
    selected.push(lines[i]);
    for(let j=i+1;j<Math.min(lines.length,i+3);j++) {
      if(/^(?:注意事項|活動時間|活動地點|主辦單位|聯絡資訊|相關連結)/.test(lines[j])) break;
      if(TRANSPORT.test(lines[j])||/[0-9０-９]|站|線|路|接駁|方向|分鐘|發車|班次/.test(lines[j])) selected.push(lines[j]);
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
function pageRef(page,event) {
  const description=descriptionFrom(page.html,event.title);
  const transport=transportFrom(page.html);
  if(!description&&!transport) return null;
  return {name:meta(page.html,'og:site_name')||event.source_name||'活動資訊來源',url:page.url,detail_description:description,detail_summary:description?cleanSummary(description,event.title,180):'',transport_info:transport,transport_url:transport?page.url:''};
}
async function enrich(event) {
  const urls=[event.source_url,...(event.source_refs||[]).map(ref=>ref?.url)].filter((url,index,all)=>/^https?:\/\//i.test(url||'')&&all.indexOf(url)===index);
  const existing=event.source_refs||[];
  const researched=existing.find(ref=>ref?.detail_researched_at);
  if(researched&&Date.now()-Date.parse(researched.detail_researched_at)<14*86400000) return false;
  const pages=[];
  for(const url of urls.slice(0,2)) { const page=await fetchPage(url); if(page) pages.push({page,url}); }
  const eventPage=pages[0];
  if(eventPage) for(const link of relatedLinks(eventPage.page.html,eventPage.page.url).slice(0,2)) { const page=await fetchPage(link.url); if(page) pages.push({page,url:link.url}); }
  const refs=[...existing];
  let changed=false;
  for(const {page} of pages) {
    const detail=pageRef(page,event);
    if(!detail) continue;
    const index=refs.findIndex(ref=>ref?.url===detail.url);
    if(index>=0) refs[index]={...refs[index],...detail,detail_researched_at:new Date().toISOString()};
    else refs.push({...detail,detail_researched_at:new Date().toISOString()});
    changed=true;
  }
  if(!changed) {
    const url=urls[0];
    if(url) {
      const index=refs.findIndex(ref=>ref?.url===url);
      const marker={...(index>=0?refs[index]:{url,name:event.source_name||'活動資訊來源'}),detail_researched_at:new Date().toISOString()};
      if(index>=0) refs[index]=marker; else refs.push(marker);
      changed=true;
    }
  }
  if(changed) event.source_refs=refs;
  return changed;
}
async function pool(items,limit,fn) {
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];await fn(item);}}));
}

const catalog=JSON.parse(await readFile(EVENTS_PATH,'utf8'));
const events=(catalog.events||[]).filter(event=>event.status==='Approved'&&event.end_date>=TODAY&&SIGNATURE.test(`${event.title||''} ${event.summary||''}`));
let enriched=0;
await pool(events,6,async event=>{if(await enrich(event))enriched++;});
await writeFile(EVENTS_PATH,JSON.stringify(catalog,null,2)+'\n','utf8');
console.log(`Researched ${events.length} current events; ${enriched} records gained or refreshed cited descriptions/transport details.`);
