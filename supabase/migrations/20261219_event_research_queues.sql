-- Separate researched events from records that still need staff research.
alter table public.events drop constraint if exists events_status_check;
alter table public.events add constraint events_status_check
  check (status in ('NeedsInfo', 'Pending', 'Approved', 'Rejected'));

alter table public.events add column if not exists kid_friendly_assessment text not null default 'unknown';
alter table public.events add column if not exists indoor_assessment text not null default 'unknown';
alter table public.events add column if not exists detail_description text;
alter table public.events add column if not exists activity_time text;
alter table public.events add column if not exists location_name text;
alter table public.events add column if not exists location_address text;
alter table public.events add column if not exists missing_fields text[] not null default '{}';

update public.events
set kid_friendly_assessment='yes'
where kid_friendly=true and kid_friendly_assessment='unknown';

update public.events
set indoor_assessment=case
  when category='室內' then 'indoor'
  when category='大自然' then 'outdoor'
  else indoor_assessment
end
where indoor_assessment='unknown';

update public.events e
set detail_description=coalesce(
  (select ref->>'detail_description' from jsonb_array_elements(e.source_refs) ref
   where coalesce(ref->>'detail_description','')<>''
   order by length(ref->>'detail_description') desc limit 1),
  e.detail_description
),
location_name=coalesce(e.location_name,(select ref->>'location_name' from jsonb_array_elements(e.source_refs) ref where coalesce(ref->>'location_name','')<>'' limit 1)),
location_address=coalesce(e.location_address,(select ref->>'location_address' from jsonb_array_elements(e.source_refs) ref where coalesce(ref->>'location_address','')<>'' limit 1)),
activity_time=coalesce(e.activity_time,(select ref->>'activity_time' from jsonb_array_elements(e.source_refs) ref where coalesce(ref->>'activity_time','')<>'' limit 1));

alter table public.events drop constraint if exists events_kid_friendly_assessment_check;
alter table public.events add constraint events_kid_friendly_assessment_check
  check (kid_friendly_assessment in ('yes','no','unknown'));
alter table public.events drop constraint if exists events_indoor_assessment_check;
alter table public.events add constraint events_indoor_assessment_check
  check (indoor_assessment in ('indoor','outdoor','mixed','unknown'));

update public.events e
set missing_fields=array_remove(array[
  case when coalesce(e.activity_time,'')='' then '活動時間' end,
  case when (coalesce(e.location_name,'')='' and coalesce(e.location_address,'')='') or e.location_precision in ('unknown','county') then '活動地點' end,
  case when length(coalesce(e.detail_description,''))<35 then '活動簡介' end,
  case when e.kid_friendly_assessment='unknown' then '親子友善判斷' end,
  case when e.indoor_assessment='unknown' then '室內／戶外判斷' end
],null);

update public.events
set status='NeedsInfo'
where status='Pending' and cardinality(missing_fields)>0;

grant update (status, moderated_at, updated_at, title, city, district, start_date, end_date, kid_friendly, kid_friendly_assessment, indoor_assessment, category, summary, detail_description, activity_time, location_name, location_address, missing_fields, lat, lng, source_url, source_name, source_refs, location_precision) on public.events to authenticated;
