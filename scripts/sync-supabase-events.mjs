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
await writeFile(EVENTS_PATH,JSON.stringify(catalog));
await import('./enrich-event-details.mjs');
catalog.events=JSON.parse(await readFile(EVENTS_PATH,'utf8')).events.filter(e=>e.end_date>=TODAY);
for(const event of catalog.events){
  event.activity_time=null;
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
