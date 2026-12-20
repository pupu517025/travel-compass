import { createServer } from 'node:http';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const eventsPath = resolve(root, 'data/tourism-events.json');
const previewPath = resolve(root, 'data/tourism-events-preview.js');
const adminDataPath = resolve(root, 'data/admin-events.js');
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml' };
const sendJson = (response, status, value) => { response.writeHead(status, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' }); response.end(JSON.stringify(value)); };
async function saveJson(path, value) {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await rename(temporary, path);
}
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname === '/api/events' && request.method === 'GET') {
      response.writeHead(200, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' });
      response.end(await readFile(eventsPath));
      return;
    }
    if (pathname === '/api/events/status' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 16384) { sendJson(response, 413, { error:'Request too large' }); return; }
      }
      let update;
      try { update = JSON.parse(body); } catch { sendJson(response, 400, { error:'Invalid JSON' }); return; }
      if (!update?.id || !['NeedsInfo','Approved','Pending','Rejected'].includes(update.status)) { sendJson(response, 400, { error:'Invalid activity status update' }); return; }
      const data = JSON.parse(await readFile(eventsPath, 'utf8'));
      const event = data.events.find(item => item.id === update.id);
      if (!event) { sendJson(response, 404, { error:'Activity not found' }); return; }
      event.status = update.status;
      event.moderated_at = new Date().toISOString();
      data.updated_at = event.moderated_at;
      data.count = data.events.length;
      await saveJson(eventsPath, data);
      const approved = data.events.filter(item => item.status === 'Approved');
      await writeFile(previewPath, `window.LOCAL_APPROVED_EVENTS = ${JSON.stringify(approved)};\n`, 'utf8');
      await writeFile(adminDataPath, `window.ADMIN_EVENTS = ${JSON.stringify(data.events)};\n`, 'utf8');
      sendJson(response, 200, { ok:true, event, approved_count:approved.length, pending_count:data.events.filter(item => item.status === 'Pending').length, needs_info_count:data.events.filter(item=>item.status==='NeedsInfo').length });
      return;
    }
    if (pathname === '/api/events/update' && request.method === 'POST') {
      let body='';for await(const chunk of request){body+=chunk;if(body.length>32768){sendJson(response,413,{error:'Request too large'});return;}}
      let update;try{update=JSON.parse(body)}catch{sendJson(response,400,{error:'Invalid JSON'});return;}
      if(!update?.id||!update.fields||typeof update.fields!=='object'){sendJson(response,400,{error:'Invalid event update'});return;}
      const data=JSON.parse(await readFile(eventsPath,'utf8'));
      const event=data.events.find(item=>item.id===update.id);if(!event){sendJson(response,404,{error:'Activity not found'});return;}
      const allowed=['title','start_date','end_date','location_name','location_address','location_precision','detail_description','summary','kid_friendly_assessment','indoor_assessment','source_url'];
      for(const field of allowed)if(Object.hasOwn(update.fields,field))event[field]=update.fields[field];
      event.activity_time=null;
      event.kid_friendly=event.kid_friendly_assessment==='yes';
      if(!['indoor','mixed'].includes(event.indoor_assessment))event.indoor_assessment='outdoor';
      event.category=event.indoor_assessment==='indoor'?'室內':event.indoor_assessment==='outdoor'?'大自然':'市區';
      if(event.location_address)event.location_precision='address';
      const missing=[];
      if(!event.start_date||!event.end_date)missing.push('活動日期');
      if((!event.location_name&&!event.location_address)||['unknown','county'].includes(event.location_precision))missing.push('活動地點');
      const hasDescription=[event.detail_description,event.summary].some(value=>{const text=String(value||'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();return text.length>=25&&!/^(?:活動內容請參考官方公告|相關細節可電洽|活動相關細節可電洽)/.test(text)});
      if(!hasDescription)missing.push('活動簡介');
      if(!['yes','no'].includes(event.kid_friendly_assessment))missing.push('親子友善判斷');
      if(!['indoor','outdoor','mixed'].includes(event.indoor_assessment))missing.push('室內／戶外判斷');
      event.missing_fields=missing;event.status=missing.length?'NeedsInfo':'Pending';event.updated_at=new Date().toISOString();
      data.updated_at=event.updated_at;await saveJson(eventsPath,data);
      const approved=data.events.filter(item=>item.status==='Approved');
      await writeFile(previewPath,`window.LOCAL_APPROVED_EVENTS = ${JSON.stringify(approved)};\n`,'utf8');
      await writeFile(adminDataPath,`window.ADMIN_EVENTS = ${JSON.stringify(data.events)};\n`,'utf8');
      sendJson(response,200,{ok:true,event});return;
    }
    const target = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (target !== root && !target.startsWith(root + sep)) throw new Error('Forbidden');
    if (!(await stat(target)).isFile()) throw new Error('Not found');
    response.writeHead(200, { 'content-type':types[extname(target)] || 'application/octet-stream', 'cache-control':'no-cache' });
    response.end(await readFile(target));
  } catch {
    response.writeHead(404, { 'content-type':'text/plain; charset=utf-8' });
    response.end('Not found');
  }
});
const port = Number(process.env.PORT || 8000);
function listen(candidate) {
  const onError = error => {
    server.off('error', onError);
    if (error.code === 'EADDRINUSE' && !process.env.PORT && candidate < port + 10) return listen(candidate + 1);
    throw error;
  };
  server.once('error', onError);
  server.listen(candidate, '127.0.0.1', () => console.log(`旅遊不卡卡預覽：http://127.0.0.1:${candidate}`));
}
listen(port);
