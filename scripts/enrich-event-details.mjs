#!/usr/bin/env node
// Enrich approved event cards from their official page and event-specific pages linked from it.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainText, cleanSummary, assessKidFriendly, assessIndoor, assessUnpublishedActivity, isSignatureActivity } from './event-enrichment.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS_PATH = resolve(ROOT, 'data/tourism-events.json');
const LINKS_PATH = resolve(ROOT, 'data/event-detail-links.json');
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone:'Asia/Taipei' });
const USER_AGENT = 'TravelCompassEventResearch/1.0 (+event detail and transport citation)';
const SOCIAL_HOST = /(^|\.)(facebook\.com|instagram\.com|youtube\.com|youtu\.be|line\.me|line\.voom|x\.com|twitter\.com|tiktok\.com)$/i;
const TRANSPORT = /接駁車|接駁資訊|大眾運輸|搭乘(?:捷運|公車|台鐵|火車|高鐵|客運)|(?:捷運|公車|台鐵|火車|高鐵|客運)(?:站|線|轉乘|路線)|停車(?:資訊|場)|步行約|機捷|發車時間|班次|免費接駁|shuttle|public transport|railway|\bMRT\b|\bbus\b|parking/i;
const OFFICIAL_LINK = /官方網站|活動官網|活動網站|活動頁面|活動資訊|交通資訊|交通方式|交通指南|大眾運輸|接駁|交通管制|停車資訊/i;
const RESEARCH_VERSION=12;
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
const venueRules=[
  ['集合／報到點',/集合地點|報到地點|集合車站|報到場地/],
  ['主會場',/主會場|主要會場|主場地|活動主場/],
  ['入口／起點',/活動入口|入場入口|遊行起點|踩街起點|路線起點/],
  ['指定停車場',/官方指定停車場|活動指定停車場|指定停車場/],
  ['代表地標',/代表地標|活動地標|賞燈起點|任務地點/]
];
function labeledPlace(text){
  for(const [venue_role,label] of venueRules){
    const pattern=new RegExp('(?:'+label.source+')\\s*(?:為|：|:|設於|位於)\\s*(?:【[^】]{1,25}】)?([^。；;，、：:\\n]{1,32}?(?:車站|遊客中心|服務中心|廣場|公園|文化中心|大門|入口|停車場|路口|國小|國中|戲院|農場|鹽山|鹽田|宮|寺|堂|館|碼頭|園區|號))(?:[一二三四五1-5]樓)?(?=[。；;\\s]|$)','g');
    const names=[...new Set([...text.matchAll(pattern)].map(m=>m[1].trim()))];
    if(names.length>1)return null;
    if(names.length&&Review.destination({location_precision:'place',location_name:names[0]}))
      return {name:names[0],address:'',venue_role};
  }
  return null;
}
function structuredPlace(html) {
  const text=clean(bodyHtml(html)||html);
  const labeled=labeledPlace(text);
  if(labeled)return labeled;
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
  const match=text.match(/(?:活動地點|活動場地|舉辦地點|會場|展演地點)[：:\s]*([^。；;\n]{3,100})/);
  return match?{name:match[1].trim(),address:'',lat:null,lng:null}:null;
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
function normalizedMatchText(value) { return plainText(value).normalize('NFKC').toLocaleLowerCase().replace(/20\d{2}/g,'').replace(/[\s\p{P}\p{S}]+/gu,''); }
function resultRelevance(event,result) {
  const title=normalizedMatchText(event.title), target=normalizedMatchText(`${result.title} ${result.snippet}`);
  if(!title||!target)return 0;
  const year=String(event.title||'').match(/20\d{2}/)?.[0]||String(event.start_date||'').slice(0,4);
  const resultTitleYears=[...String(result.title||'').matchAll(/20\d{2}/g)].map(match=>match[0]);
  if(year&&resultTitleYears.length&&!resultTitleYears.includes(year))return 0;
  if(target.includes(title))return 1;
  const shorter=title.replace(/(?:活動|系列|主題)/g,'');
  if(shorter.length>=5&&target.includes(shorter))return .9;
  const grams=value=>new Set(Array.from(value).slice(0,-1).map((char,index)=>char+Array.from(value)[index+1]));
  const expected=grams(shorter),actual=grams(target);let matches=0;for(const gram of expected)if(actual.has(gram))matches++;
  return expected.size?matches/expected.size:0;
}
function searchResults(html) {
  const starts=[...html.matchAll(/<div\b[^>]*class=["'][^"']*\bresult\s+results_links\b[^"']*["'][^>]*>/gi)].map(match=>match.index);
  const found=[];
  for(let i=0;i<starts.length;i++){
    const block=html.slice(starts[i],starts[i+1]??html.length);
    const anchor=[...block.matchAll(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>[\s\S]*?<\/a\s*>/gi)][0]?.[0];
    if(!anchor)continue;
    const rawUrl=decode(attr(anchor,'href'));
    const title=clean(anchor.match(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/i)?.[1]||'');
    const snippetHtml=block.match(/<a\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/a\s*>/i)?.[1]||'';
    const snippet=clean(snippetHtml);
    try{
      let url=new URL(rawUrl,'https://html.duckduckgo.com');
      if(/(^|\.)duckduckgo\.com$/i.test(url.hostname)&&url.pathname==='/l/'){
        const target=url.searchParams.get('uddg');if(!target)continue;url=new URL(target);
      }
      if(!/^https?:$/.test(url.protocol)||SOCIAL_HOST.test(url.hostname))continue;
      found.push({url:url.href,title,snippet});
    }catch{}
  }
  return [...new Map(found.map(item=>[item.url,item])).values()];
}
async function searchWeb(query) {
  try{
    const url=new URL('https://html.duckduckgo.com/html/');url.searchParams.set('q',query);
    const response=await fetch(url,{headers:{'user-agent':USER_AGENT,accept:'text/html,application/xhtml+xml','accept-language':'zh-TW,zh;q=0.9,en;q=0.7'},signal:AbortSignal.timeout(12000)});
    if(!response.ok)return [];
    return searchResults(await response.text());
  }catch{return [];}
}
async function searchEventDescription(event,refs) {

  const needs=Review.missing(event);
  const focus=needs.map(x=>({'可導航場址':'主會場 地址','活動簡介':'由來 特色 介紹','來源網址':'官網'}[x]||x)).join(' ');
  const base=event.title+' '+event.city;
  const queries=[base+' '+(focus||'歷史 由來'),base+' 活動介紹 地點 '+['主辦單位','旅遊','新聞','觀光局','文化局','官網','地方特色'][new Date(TODAY).getUTCDay()]];
  let candidates=[];
  const needPlace=needs.includes('可導航場址');
  if(needPlace)queries.unshift(base+' 集合地點 報到地點 交通資訊');
  for(const query of queries){
    const results=await searchWeb(query);
    for(const result of results){
      const relevance=resultRelevance(event,result);
      if(relevance>=.8&&!candidates.some(c=>c.url===result.url))candidates.push({...result,relevance});
    }
    if(candidates.length&&!needPlace)break;
  }
  const originalHost=(()=>{try{return new URL(event.source_url).hostname}catch{return ''}})();
  const officialScore=url=>{try{const host=new URL(url).hostname.toLowerCase();return /(?:^|\.)gov\.tw$/.test(host)||/\.gov$/.test(host)?100:originalHost&&host===originalHost?60:0}catch{return 0}};
  candidates.sort((a,b)=>(b.relevance*100+officialScore(b.url))-(a.relevance*100+officialScore(a.url)));
  let fallback;
  for(const candidate of candidates.slice(0,needPlace?5:3)){
    const page=await fetchPage(candidate.url);
    const pageDescription=page?descriptionFrom(page.html,event.title):'';
    const pageSummary=cleanSummary(pageDescription,event.title,180);
    const snippetSummary=cleanSummary(candidate.snippet,event.title,180);
    const description=Array.from(pageSummary).length>=25?pageDescription:Array.from(snippetSummary).length>=25?snippetSummary:'';
    const matches=page&&normalizedMatchText(clean(page.html)).includes(normalizedMatchText(event.title));
    if(!matches) continue;
    const place=officialScore(page.url)&&clean(page.html).includes(event.start_date.slice(0,4))?structuredPlace(page.html):null;
    if(!description&&!place?.name&&!place?.address)continue;
    const finalUrl=page?.url||candidate.url;
    const finalName=page?meta(page.html,'og:site_name')||candidate.title:candidate.title||'網路搜尋結果';
    if(needPlace&&!Review.destination({city:event.city,location_name:place?.name,location_address:place?.address,location_precision:place?.address?'address':'place'})){
      if(!fallback&&Review.usable(description))fallback={url:finalUrl,name:finalName,detail_description:description};
      continue;
    }
    return {url:finalUrl,name:finalName,...(place?.venue_role?{venue_role:place.venue_role}:{}),detail_description:description,detail_summary:cleanSummary(description,event.title,180),location_name:place?.name||'',location_address:place?.address||'',location_precision:place?.address?'address':place?.name?'place':'',lat:Number.isFinite(place?.lat)&&place.lat?place.lat:null,lng:Number.isFinite(place?.lng)&&place.lng?place.lng:null,web_search_source_hash:event.source_hash,web_search_attempted_at:new Date().toISOString(),detail_researched_at:new Date().toISOString(),detail_research_version:RESEARCH_VERSION};
  }
  return fallback;
}
function pageRef(page,event,curated) {
  const description=descriptionFrom(page.html,event.title);
  const transport=transportFrom(page.html);
  const place=structuredPlace(page.html)||{};

  const resolvedDescription=curated?.description||description;
  const resolvedTransport=curated?.transport||transport;
  if(!resolvedDescription&&!resolvedTransport&&!place.name&&!place.address&&!curated?.location_name) return null;
  return {...(place.venue_role?{venue_role:place.venue_role}:{}),name:meta(page.html,'og:site_name')||curated?.name||event.source_name||'活動資訊來源',url:page.url,detail_description:resolvedDescription,detail_summary:resolvedDescription?cleanSummary(resolvedDescription,event.title,180):'',transport_info:resolvedTransport,transport_url:resolvedTransport?(curated?.transport_url||page.url):'',location_name:curated?.location_name||place.name||'',location_address:place.address||'',location_precision:curated?.location_precision||'',lat:Number.isFinite(place.lat)&&place.lat?place.lat:null,lng:Number.isFinite(place.lng)&&place.lng?place.lng:null,indoor_assessment:curated?.indoor_assessment||''};
}
async function enrich(event) {
  const meta=Review.record(event);
  const retry=['NeedsInfo','Pending'].includes(event.status);
  const eventLinks=curatedLinks.filter(link=>link?.title_pattern&&new RegExp(link.title_pattern,'i').test(event.title||''));
  const venue=eventLinks.find(link=>link.location_name&&['place','address'].includes(link.location_precision));
  if(retry&&eventLinks.length){
    const locked=meta.edited||[];
    if(venue&&!locked.some(key=>key.startsWith('location_'))){
      event.location_name=venue.location_name;
      event.location_precision=venue.location_precision;
      event.location_address=venue.location_address||'';
      event.lat=event.lng=null;
    }
    event.source_refs=event.source_refs||[];
    for(const link of eventLinks){
      let ref=event.source_refs.find(r=>r.url===link.url);
      if(!ref){ref={url:link.url,name:link.name};event.source_refs.push(ref);}
      if(link.venue_role&&event.location_name===link.location_name)Object.assign(ref,{venue_role:link.venue_role,location_name:link.location_name,location_precision:link.location_precision});
    }
    if(!locked.includes('start_date')&&!locked.includes('end_date')){
      if(venue?.remaining_date)event.start_date=event.end_date=venue.remaining_date;
      if(eventLinks.some(link=>link.unconfirmed_dates))Review.setRecord(event,{...meta,datesPending:true});
    }
  }
  if(retry&&!meta.edited?.includes('detail_description')){
    const curated=eventLinks.find(link=>Review.usable(link.description));
    const intro=[curated?.description,event.detail_description,event.summary,...(event.source_refs||[]).map(r=>r?.detail_description)].find(Review.usable);
    if(intro)event.detail_description=Review.cleanIntro(intro);
    if(curated){
      event.source_refs=event.source_refs||[];
      const ref=event.source_refs.find(r=>r.url===curated.url);
      if(ref)ref.detail_description=curated.description;
      else event.source_refs.push({url:curated.url,name:curated.name,detail_description:curated.description});
    }
  }
  if(retry&&meta.last===TODAY&&Review.missing(event).length){event.status='NeedsInfo';event.missing_fields=Review.missing(event);return false;}
  if(retry&&!meta.returned&&!Review.missing(event).length&&event.source_refs?.some(r=>r.detail_researched_at)){event.status='Pending';event.missing_fields=[];Review.setRecord(event,{edited:meta.edited||[]});return false;}
  const before=structuredClone(event);
  const extraUrls=eventLinks.flatMap(link=>[link.url,link.transport_url].filter(Boolean));
  const urls=[event.source_url,...(event.source_refs||[]).map(ref=>ref?.url),...extraUrls].filter((url,index,all)=>/^https?:\/\//i.test(url||'')&&!url.includes("duckduckgo.com/")&&all.indexOf(url)===index);
  const existing=event.source_refs||[];
  const researched=existing.find(ref=>ref?.detail_research_version===RESEARCH_VERSION&&ref?.detail_researched_at);
  const researchIsFresh=!event.publishedAudit&&!retry&&researched&&Date.now()-Date.parse(researched.detail_researched_at)<14*86400000;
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
  let attempted=false;
  const sourceDescriptionExists=refs.some(ref=>Array.from(cleanSummary(ref?.detail_description,event.title,180)).length>=25);
  const currentDescription=cleanSummary(event.detail_description,event.title,180);
  const currentSummary=cleanSummary(event.summary,event.title,180);
  const hasNavigablePlace=Boolean(event.location_url||event.location_precision==='address'&&event.location_address||event.location_precision==='place'&&event.location_name||event.location_precision==='event'&&event.lat&&event.lng||refs.some(ref=>ref?.location_url||ref?.location_address||ref?.location_name));
  const needsWebSearch=retry||event.publishedAudit&&Review.missing(event).length||(!sourceDescriptionExists&&(!currentDescription||currentDescription===currentSummary))||!hasNavigablePlace;
  if(needsWebSearch&&(!retry||Review.missing(event).length||meta.returned)){
    webSearchAttempts++;
    attempted=true;
    const result=await searchEventDescription(event,refs);
    if(result&&result.name!=='網路搜尋紀錄'){
      const index=refs.findIndex(ref=>ref?.url===result.url);
      if(index>=0)refs[index]={...refs[index],...result};else refs.push(result);
      changed=true;
      if(result.detail_description)webSearchFound++;
      if(!event.source_url)event.source_url=result.url;
    }
  }
  if(changed) event.source_refs=refs;
  if((retry||event.publishedAudit)&&attempted)Review.progress(event,TODAY);
  const researchedRefs=refs.filter(ref=>ref?.detail_description||ref?.location_name||ref?.location_address||ref?.transport_info);
  const detailed=researchedRefs.map(ref=>ref.detail_description).filter(Review.usable).sort((a,b)=>b.length-a.length)[0]|| (Review.usable(event.summary)?event.summary:'');
  if(detailed&&Review.missing(before).includes('活動簡介'))event.detail_description=Review.cleanIntro(detailed);


  const choices=[];
  for(const ref of [...researchedRefs,{url:event.source_url,detail_description:[event.detail_description,event.summary].join(' ')}]){
    if(!ref.url)continue;
    const point=labeledPlace(ref.detail_description||'');
    if(point)choices.push({url:ref.url,location_name:point.name,location_precision:'place',venue_role:point.venue_role});
    if(ref.location_name||ref.location_address)choices.push(ref);
  }
  const priority=ref=>venueRules.findIndex(([role])=>role===ref.venue_role)+1||6;
  const curatedLocation=choices.sort((a,b)=>priority(a)-priority(b)).find(ref=>Review.destination({...ref,city:event.city,location_precision:ref.location_precision||(ref.location_address?'address':'place')}));
  if(curatedLocation&&!Review.destination(before)&&!meta.edited?.some(k=>k.startsWith('location_'))){
    if(curatedLocation.venue_role){
      event.source_refs=event.source_refs||[];
      const ref=event.source_refs.find(r=>r.url===curatedLocation.url);
      if(ref)Object.assign(ref,curatedLocation);
      else event.source_refs.push(curatedLocation);
      event.location_address='';
    }
    event.location_name=curatedLocation.location_name||event.location_name||'';
    event.location_address=curatedLocation.location_address||event.location_address||'';
    if(curatedLocation.lat&&curatedLocation.lng){event.lat=curatedLocation.lat;event.lng=curatedLocation.lng;event.location_precision='event';}
    else if(curatedLocation.location_address){event.location_precision='address';}
    else if(curatedLocation.location_name){event.location_precision=curatedLocation.location_precision|| (event.location_precision==='event'?'event':'place');}
  }
  for(const ref of researchedRefs){
    const line=String(ref.detail_description||'').split(/(?<=[。！？])/).find(t=>/起源於|源自|始於|相傳|創辦於|歷經.{0,5}年|傳承.{0,5}年/.test(t)&&t.length>=15&&t.length<=120);
    if(line)ref.history_text=line.trim();
  }
  const evidence=[event.title,event.summary,event.detail_description,...researchedRefs.map(ref=>ref.detail_description)].filter(Boolean).join(' ');
  const family=assessKidFriendly(evidence);
  if(family!=='unknown'){event.kid_friendly_assessment=family;event.kid_friendly=family==='yes';}
  const indoor=researchedRefs.map(ref=>ref.indoor_assessment).find(value=>['indoor','outdoor','mixed'].includes(value))||assessIndoor(evidence);
  event.indoor_assessment=indoor!=='unknown'?indoor:'outdoor';
  if(indoor!=='unknown')event.category=indoor==='indoor'?'室內':indoor==='outdoor'?'大自然':'市區';

  const assessment=assessUnpublishedActivity(event);
  if(!['yes','no'].includes(event.kid_friendly_assessment))event.kid_friendly_assessment=assessment.kid_friendly_assessment;
  for(const key of ['kid_friendly_assessment','indoor_assessment','category']){
    if(before[key]&&before[key]!=='unknown'&&(key!=='category'||before.indoor_assessment!=='unknown'))event[key]=before[key];
  }
  for(const key of meta.edited||[])event[key]=before[key];
  event.kid_friendly=event.kid_friendly_assessment==='yes';
  const missing=Review.missing(event);
  if(meta.returned&&!missing.length)missing.push('退回後請人工確認');
  event.missing_fields=missing;
  if(event.publishedAudit&&event.status==='Approved'&&!missing.length)Review.setRecord(event,{edited:meta.edited||[]});
  if(retry){
    event.status=missing.length?'NeedsInfo':'Pending';
    if(!missing.length)Review.setRecord(event,{edited:meta.edited||[]});
  }
  return changed;
}
async function pool(items,limit,fn) {
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];await fn(item);}}));
}

const catalog=JSON.parse(await readFile(EVENTS_PATH,'utf8'));
const events=(catalog.events||[]).filter(event=>['Approved','Pending','NeedsInfo'].includes(event.status)&&event.end_date>=TODAY&&isSignatureActivity(event));
let enriched=0;
let webSearchAttempts=0;
let webSearchFound=0;
await pool(events,6,async event=>{if(await enrich(event))enriched++;});
await writeFile(EVENTS_PATH,JSON.stringify(catalog,null,2)+'\n','utf8');
const withDescriptions=events.filter(event=>event.detail_description||event.source_refs?.some(ref=>ref?.detail_description)).length;
const withTransport=events.filter(event=>event.source_refs?.some(ref=>ref?.transport_info)).length;
const needsInfo=events.filter(event=>event.status==='NeedsInfo').length;
console.log(`Researched ${events.length} current events; ${enriched} records refreshed; web search ran for ${webSearchAttempts} events and found descriptions for ${webSearchFound}; ${withDescriptions} have descriptions, ${withTransport} have sourced transport details, and ${needsInfo} require staff supplementation.`);
