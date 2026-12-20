#!/usr/bin/env node
// Upsert the locally synchronized event catalogue and preserve cloud moderation decisions.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessUnpublishedActivity, cleanSummary } from './event-enrichment.mjs';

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
  const response = await fetch(`${baseUrl}/rest/v1/events?select=${columns.join(',')}&limit=1000&offset=${offset}`, { headers, signal:AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Could not read existing cloud statuses: HTTP ${response.status} ${await response.text()}`);
  const page = await response.json();
  remote.push(...page);
  if (page.length < 1000) break;
}
const remoteById = new Map(remote.map(event => [event.id, event]));
const catalog = JSON.parse(await readFile(EVENTS_PATH, 'utf8'));
catalog.events = (catalog.events || []).filter(event => event?.end_date >= TODAY);
const now = new Date().toISOString();
let summaryFallbacks = 0;

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function missingFields(event) {
  const missing=[];
  if(!event.start_date||!event.end_date)missing.push('活動日期');
  if((!event.location_name&&!event.location_address)||event.location_precision==='unknown'||event.location_precision==='county')missing.push('活動地點');
  const usableDescription=[event.detail_description,event.summary].map(value=>cleanSummary(value,event.title,180)).find(value=>Array.from(value).length>=25);
  if(!usableDescription)missing.push('活動簡介');
  if(!['yes','no'].includes(event.kid_friendly_assessment))missing.push('親子友善判斷');
  if(!['indoor','outdoor','mixed'].includes(event.indoor_assessment))missing.push('室內／戶外判斷');
  return missing;
}
function mergeRefs(local=[],remote=[]) {
  const refs=new Map();
  for(const ref of [...remote,...local])if(ref?.url)refs.set(ref.url,{...(refs.get(ref.url)||{}),...ref});
  return [...refs.values()];
}

for (const event of catalog.events || []) {
  const previous = remoteById.get(event.id);
  if (previous && previous.source_hash === event.source_hash) {
    for(const field of ['kid_friendly','kid_friendly_assessment','indoor_assessment','summary','detail_description','location_name','location_address','missing_fields','lat','lng','location_precision']) {
      if(previous[field]!==null&&previous[field]!==undefined)event[field]=previous[field];
    }
    event.source_refs=mergeRefs(event.source_refs,previous.source_refs);
    event.source_refs=event.source_refs.map(ref=>{const {activity_time,...rest}=ref||{};return rest;});
    const missing=missingFields(event);
    event.missing_fields=missing;
    event.status=['Approved','Rejected'].includes(previous.status)?previous.status:(missing.length?'NeedsInfo':'Pending');
    if (previous.moderated_at) event.moderated_at = previous.moderated_at;
  } else {
    event.missing_fields=missingFields(event);
    if(['Pending','NeedsInfo'].includes(event.status))event.status=event.missing_fields.length?'NeedsInfo':'Pending';
  }
  const detailText=cleanSummary(event.detail_description,event.title,180);
  if(Array.from(detailText).length<25){
    const summaryText=cleanSummary(event.summary,event.title,180);
    if(Array.from(summaryText).length>=25){event.detail_description=summaryText;summaryFallbacks++;}
  }
  const assessment = assessUnpublishedActivity(event);
  if (['Pending','NeedsInfo'].includes(event.status)) {
    if (assessment.kid_friendly_assessment !== 'unknown') event.kid_friendly_assessment = assessment.kid_friendly_assessment;
    event.kid_friendly = event.kid_friendly_assessment === 'yes';
  }
  if (!['indoor','outdoor','mixed'].includes(event.indoor_assessment)) {
    event.indoor_assessment = ['indoor','outdoor','mixed'].includes(assessment.indoor_assessment) ? assessment.indoor_assessment : 'outdoor';
  }
  event.activity_time = null;
  event.source_refs=(event.source_refs||[]).map(ref=>{const {activity_time,...rest}=ref||{};return rest;});
  event.missing_fields = missingFields(event);
  if (['Pending','NeedsInfo'].includes(event.status)) event.status = event.missing_fields.length ? 'NeedsInfo' : 'Pending';
  event.updated_at = previous?.updated_at || now;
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
for (let offset = 0; offset < changedRows.length; offset += 250) {
  const batch = changedRows.slice(offset, offset + 250);
  const url = `${baseUrl}/rest/v1/events?on_conflict=id`;
  const result = await fetch(url, { method:'POST', headers:{...headers, Prefer:'resolution=merge-duplicates,return=minimal'}, body:JSON.stringify(batch), signal:AbortSignal.timeout(30000) });
  if (!result.ok) throw new Error(`Cloud event upload failed: HTTP ${result.status} ${await result.text()}`);
}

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
console.log(`Synchronized ${rows.length} current events to Supabase (${changedRows.length} changed); used ${summaryFallbacks} clean summaries as activity descriptions; assessed ${newlyAssessedKid} unpublished family labels and ${newlyAssessedVenue} indoor/outdoor labels; removed ${removedExpired} expired events (previously ${expiredBeforeSync}); ${approved.length} approved, ${catalog.events.filter(event=>event.status==='Pending').length} awaiting review, and ${catalog.events.filter(event=>event.status==='NeedsInfo').length} needing staff information.`);
