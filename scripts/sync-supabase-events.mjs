#!/usr/bin/env node
// Upsert the locally synchronized event catalogue and preserve cloud moderation decisions.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSignatureActivity } from './event-enrichment.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS_PATH = resolve(ROOT, 'data/tourism-events.json');
const PREVIEW_PATH = resolve(ROOT, 'data/tourism-events-preview.js');
const ADMIN_PATH = resolve(ROOT, 'data/admin-events.js');
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone:'Asia/Taipei' });
const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const key = process.env.SUPABASE_SECRET_KEY || '';

if (!baseUrl || !key) {
  console.log('Supabase credentials not configured; cloud upload skipped.');
  process.exit(0);
}

const headers = { apikey:key, 'content-type':'application/json' };
const columns = ['id','source_id','source_hash','status','title','city','district','start_date','end_date','kid_friendly','kid_friendly_assessment','indoor_assessment','category','summary','detail_description','activity_time','location_name','location_address','missing_fields','lat','lng','source_url','source_name','source_refs','location_precision','moderated_at','updated_at'];
const remote = [];
for (let offset = 0; ; offset += 1000) {
  const response = await fetch(`${baseUrl}/rest/v1/events?select=${columns.join(',')}&order=id&limit=1000&offset=${offset}`, { headers, signal:AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Could not read existing cloud statuses: HTTP ${response.status} ${await response.text()}`);
  const page = await response.json();
  remote.push(...page);
  if (page.length < 1000) break;
}
const remoteById = new Map(remote.map(event => [event.id, event]));
const catalog = JSON.parse(await readFile(EVENTS_PATH, 'utf8'));
catalog.events = (catalog.events || []).filter(event => event?.end_date >= TODAY);
const now = new Date().toISOString();


function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}


const known=new Map(catalog.events.filter(isSignatureActivity).map(e=>[e.id,e]));
for(const old of remote){
  if(old.end_date<TODAY)continue;
  const fresh=known.get(old.id);
  if(old.status==='Rejected'||!isSignatureActivity(old)){
    known.delete(old.id);
    continue;
  }
  if(!fresh||fresh.source_hash===old.source_hash){
    known.set(old.id,old);
    continue;
  }
  const refs=new Map();
  for(const ref of [...old.source_refs,...fresh.source_refs]){
    if(ref.url)refs.set(ref.url,{...refs.get(ref.url),...ref});
  }
  fresh.source_refs=[...refs.values()];
  const meta=Review.record(old);
  for(const field of meta.edited||[])if(columns.includes(field))fresh[field]=old[field];
  Review.setRecord(fresh,meta);
  if(!fresh.source_url)fresh.source_url=old.source_url;
  const sameDates=fresh.start_date===old.start_date&&fresh.end_date===old.end_date;
  if(sameDates){
    if(!Review.missing(old).includes('活動簡介'))fresh.detail_description=old.detail_description||old.summary;
    if(Review.destination(old))for(const key of ['location_precision','location_name','location_address','lat','lng'])fresh[key]=old[key];
    for(const key of ['kid_friendly_assessment','indoor_assessment','category','kid_friendly'])fresh[key]=old[key];
  }
  fresh.status=sameDates?old.status:'NeedsInfo';
  fresh.moderated_at=old.moderated_at;
}
for(const old of remote.filter(e=>e.status==='Rejected'&&e.end_date>=TODAY)){
  for(const e of known.values())if(e.city===old.city&&e.start_date<=old.end_date&&e.end_date>=old.start_date&&e.title.replace(/\s/g,'')===old.title.replace(/\s/g,''))known.delete(e.id);
}
catalog.events=[...known.values()].map(e=>structuredClone(e));
const batch=JSON.parse(await readFile(resolve(ROOT,'scripts/published-review.json'),'utf8'));
const audit=new Set(batch.filter(id=>{
  const old=remoteById.get(id);
  return TODAY==='2026-12-23'&&old?.status==='Approved'&&!Review.record(old).publishedReview;
}));
const corrections={
  county_254bb912ac4fe2ec07:['竹南運動公園','苗栗縣竹南鎮竹南運動公園','https://www.miaoli.gov.tw/News_Content2.aspx?n=285&s=1017849','苗栗耶誕城串聯竹南運動公園與苗北藝文中心，沿途能欣賞冬季燈飾。部分週末另有在地美食、文創市集與親子手作，導航以竹南運動公園為起點。'],
  Event_376430000A_006686:['大溪觀光借問站（達文西瓜藝文館）','桃園市大溪區和平路29號','https://daxi-tofu-festival-2026.web.app/passport.html','大溪豆干旅遊節串聯老街豆干店、木藝職人與地方選物。導航指向護照服務據點大溪觀光借問站，活動分散於多家店舖。線上抽獎已於 12 月 15 日截止，護照與贈品供應依現場公告。'],
  Event_A15010000H_081713:['新北市市民廣場','新北市板橋區中山路一段161號','https://newtaipei.travel/zh-tw/calendar/detail/4068','新北歡樂耶誕城以旅行為主題，從市民廣場的熱氣球燈飾走到站前廣場的海洋世界，還能沿途探索萬坪公園與南廣場。導航指向市民廣場，市集與演唱會另有指定日期。'],
  Event_395000000A_007632:['河樂廣場','台南市中西區河樂廣場','https://www.twtainan.net/zh-tw/event/activitydetail/7632/','台南聖誕燈節在中西區運河河樂展區及新營文化中心、綠川廊帶等地布置燈飾。導航以河樂廣場為起點，可沿運河散步賞燈。點燈晚會和園遊市集僅限指定日期。']
};
for(const e of catalog.events){
  if(!audit.has(e.id))continue;
  e.publishedAudit=true;
  if(e.id==='Event_382000000A_004068'&&known.has('Event_A15010000H_081713')){
    e.status='Rejected';
    Review.setRecord(e,{...Review.record(e),publishedReview:TODAY,duplicateOf:'Event_A15010000H_081713'});
    continue;
  }
  const fix=corrections[e.id];
  if(fix){
    const [location_name,location_address,url,detail_description]=fix;
    const edited=Review.record(e).edited||[];
    for(const [field,value] of Object.entries({location_name,location_address,location_precision:'address',detail_description}))
      if(!edited.includes(field))e[field]=value;
    if(!e.source_refs.some(r=>r.url===url))e.source_refs.push({url,name:'官方場址與活動說明'});
  }
}
await writeFile(EVENTS_PATH,JSON.stringify(catalog));
await import('./enrich-event-details.mjs');
catalog.events=JSON.parse(await readFile(EVENTS_PATH,'utf8')).events.filter(e=>e.end_date>=TODAY);
for(const event of catalog.events){
  if(event.publishedAudit){
    delete event.publishedAudit;
    if(event.status==='Approved'&&Review.missing(event).length)event.status='NeedsInfo';
    Review.setRecord(event,{...Review.record(event),publishedReview:TODAY});
  }
  event.activity_time=null;
  event.missing_fields=Review.missing(event);
  if(Review.record(event).returned)event.missing_fields.push('退回後請人工確認');
  if(['NeedsInfo','Pending'].includes(event.status)){
    event.status=event.missing_fields.length?'NeedsInfo':'Pending';
    if(event.status==='Pending'){
      const {last,days,...meta}=Review.record(event);
      Review.setRecord(event,meta);
    }
  }
  event.updated_at=remoteById.get(event.id)?.updated_at||now;
}

const rows = (catalog.events || []).map(event => {
  const row = Object.fromEntries(columns.map(column => [column, event[column] ?? null]));
  row.source_refs = event.source_refs || [];
  row.kid_friendly = event.kid_friendly === true;
  row.missing_fields = event.missing_fields || [];
  return row;
});
const changedRows = [];
let newlyAssessedKid = 0;
let newlyAssessedVenue = 0;
for (const row of rows) {
  const previous = remoteById.get(row.id);
  if (['Pending','NeedsInfo'].includes(row.status)) {
    if (row.kid_friendly_assessment !== 'unknown' && previous?.kid_friendly_assessment !== row.kid_friendly_assessment) newlyAssessedKid++;
    if (['indoor','outdoor','mixed'].includes(row.indoor_assessment) && previous?.indoor_assessment !== row.indoor_assessment) newlyAssessedVenue++;
  }
  if (previous && columns.filter(column => column !== 'updated_at').every(column => stable(row[column]) === stable(previous[column]))) {
    row.updated_at = previous.updated_at;
  } else {
    row.updated_at = now;
    const event = catalog.events.find(item => item.id === row.id);
    event.updated_at = now;
    changedRows.push(row);
  }
}

const endpoint=baseUrl+'/rest/v1/events';
const added=changedRows.filter(row=>!remoteById.has(row.id));
for(let i=0;i<added.length;i+=100){
  const res=await fetch(endpoint+'?on_conflict=id',{method:'POST',headers:{...headers,Prefer:'resolution=ignore-duplicates'},body:JSON.stringify(added.slice(i,i+100)),signal:AbortSignal.timeout(30000)});
  if(!res.ok)throw Error('Insert failed '+res.status+' '+await res.text());
}
// Don't overwrite a decision made while the crawler was working.
const updates=changedRows.filter(row=>remoteById.has(row.id));
await Promise.all(Array.from({length:5},async()=>{
  while(updates.length){
    const row=updates.pop(),old=remoteById.get(row.id);
    const url=new URL(endpoint);
    url.searchParams.set('id','eq.'+row.id);
    for(const key of ['updated_at','moderated_at','status'])url.searchParams.set(key,old[key]==null?'is.null':'eq.'+old[key]);
    const res=await fetch(url,{method:'PATCH',headers:{...headers,Prefer:'return=representation'},body:JSON.stringify(row),signal:AbortSignal.timeout(30000)});
    if(!res.ok)throw Error('Update failed '+res.status+' '+await res.text());
    if(!(await res.json()).length)catalog.events=catalog.events.filter(e=>e.id!==row.id);
  }
}));
const expiredBeforeSync = remote.filter(event => event.end_date < TODAY).length;
const moved=catalog.events.filter(e=>e.status==='Pending'&&remoteById.get(e.id)?.status==='NeedsInfo');
const reportFile=resolve(ROOT,'data/county-source-status.json');
const stats=JSON.parse(await readFile(reportFile,'utf8'));
stats.returned_to_review=moved.length;
const venueUpdates=catalog.events.filter(e=>{
  const old=remoteById.get(e.id);
  return old?.status==='NeedsInfo'&&!Review.destination(old)&&Review.destination(e);
});
stats.venues_completed=venueUpdates.length;
stats.venues_ready=venueUpdates.filter(e=>e.status==='Pending').length;
if(process.env.GITHUB_OUTPUT){
  const response=await fetch(endpoint+'?id=in.(Event_A15010000H_081887,Event_A15010000H_082081)&select=*',{headers,signal:AbortSignal.timeout(30000)});
  if(response.ok){
    const trains=await response.json();
    if(trains.length===2&&trains.every(e=>Review.destination(e))&&trains.some(e=>e.status==='Pending'&&e.start_date==='2026-12-29'&&e.end_date===e.start_date)&&trains.some(e=>e.status==='NeedsInfo'&&Review.record(e).datesPending)){
      await writeFile(process.env.GITHUB_OUTPUT,'train_review=true\n',{flag:'a'});
    }
  }
}
stats.family_only_completed=moved.filter(e=>remoteById.get(e.id).missing_fields?.length===1&&remoteById.get(e.id).missing_fields[0]==='親子友善判斷').length;
await writeFile(reportFile,JSON.stringify(stats,null,2)+'\n');
if(moved.length){
  const ids=new Set(moved.map(e=>e.id));
  const response=await fetch(endpoint+'?status=eq.Pending&select=id,missing_fields,detail_description,summary&limit=1000',{headers,signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error('Could not confirm review queue');
  const confirmed=(await response.json()).filter(e=>ids.has(e.id)&&!e.missing_fields.length&&[e.detail_description,e.summary].some(Review.usable));
  if(confirmed.length!==ids.size)throw Error('Review queue changed during sync');
  if(process.env.GITHUB_OUTPUT){
    await writeFile(process.env.GITHUB_OUTPUT,'confirmed='+confirmed.length+'\n',{flag:'a'});
    if(confirmed.some(e=>e.id==='Event_376420000A_000385'))await writeFile(process.env.GITHUB_OUTPUT,'yilan_ready=true\n',{flag:'a'});
  }
}
if(audit.size){
  const reportPath=resolve(ROOT,'data/county-source-status.json');
  const report=JSON.parse(await readFile(reportPath,'utf8'));
  const counts={date:TODAY,total:audit.size,Approved:0,Rejected:0,NeedsInfo:0,Pending:0,skipped:0};
  for(const id of audit){
    const row=catalog.events.find(e=>e.id===id);
    counts[row?.status||'skipped']++;
  }
  report.publishedReview=counts;
  await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
}
const expiredUrl = new URL(`${baseUrl}/rest/v1/events`);
expiredUrl.searchParams.set('end_date', `lt.${TODAY}`);
const expiredResult = await fetch(expiredUrl, {
  method:'DELETE',
  headers:{...headers, Prefer:'return=representation'},
  signal:AbortSignal.timeout(30000)
});
if (!expiredResult.ok) throw new Error(`Could not remove expired cloud events: HTTP ${expiredResult.status} ${await expiredResult.text()}`);
const removedExpired = (await expiredResult.json()).length;

await writeFile(EVENTS_PATH, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
const approved = catalog.events.filter(event => event.status === 'Approved');
await writeFile(PREVIEW_PATH, `window.LOCAL_APPROVED_EVENTS = ${JSON.stringify(approved)};\n`, 'utf8');
await writeFile(ADMIN_PATH, `window.ADMIN_EVENTS = ${JSON.stringify(catalog.events)};\n`, 'utf8');
console.log(`Synchronized ${rows.length} current events to Supabase (${changedRows.length} changed); assessed ${newlyAssessedKid} unpublished family labels and ${newlyAssessedVenue} indoor/outdoor labels; removed ${removedExpired} expired events (previously ${expiredBeforeSync}); ${approved.length} approved, ${catalog.events.filter(event=>event.status==='Pending').length} awaiting review, and ${catalog.events.filter(event=>event.status==='NeedsInfo').length} needing staff information.`);
