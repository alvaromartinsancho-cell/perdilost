// Local browser preview of the identical E19 UI with synthetic responses.
// It binds to 127.0.0.1 only and never reads credentials or Supabase.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root=resolve(import.meta.dirname,'..');
const counts={codes:35,available:15,registered:14,deactivated:3,items:14,reports:12,recovered:2,pendingRecovery:12,openCycles:12,closedCycles:4,pendingMail:4,sentMail:4,failedMail:2,incidents:1};
const months=Array.from({length:6},(_,i)=>{const d=new Date();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-5+i);return {month:d.toISOString().slice(0,10),codes:i===5?35:0,items:i===5?14:0,reports:i===5?12:0,recoveries:i===5?2:0};});
const types={'/admin/':'index.html','/admin/index.html':'index.html','/admin/panel.css':'panel.css','/admin/panel.js':'panel.js'};
const mime={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8'};
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Robots-Tag','noindex');
  const url=new URL(req.url,'http://127.0.0.1');
  if(types[url.pathname]) {const name=types[url.pathname];res.setHeader('Content-Type',mime[name.split('.').pop()]);res.end(await readFile(resolve(root,'admin',name)));return;}
  res.setHeader('Content-Type','application/json; charset=utf-8');
  if(url.pathname==='/admin/api/session') {res.end(JSON.stringify({role:'owner',csrf:'local-demo-only'}));return;}
  if(url.pathname==='/admin/api/summary') {res.end(JSON.stringify({counts,monthly:months,recent:[]}));return;}
  if(url.pathname==='/admin/api/list') {
    const kind=url.searchParams.get('kind');const rows=[];
    if(kind==='codes') for(let i=1;i<=20;i++) rows.push({id:i,code:'9'+String(i).padStart(13,'0'),status:i<=14?'registered':'available',batch_id:'E19-DEMO',created_at:new Date().toISOString()});
    if(kind==='items') for(let i=1;i<=14;i++) rows.push({id:`demo-item-${i}`,code:'9'+String(i).padStart(13,'0'),description:'Objeto ficticio '+i,is_recovered:i<=2,created_at:new Date().toISOString()});
    if(kind==='reports') for(let i=1;i<=12;i++) rows.push({id:`demo-report-${i}`,code:'9'+String(i).padStart(13,'0'),review_state:i<=2?'pending':'associated',email_sent:false,created_at:new Date().toISOString()});
    res.end(JSON.stringify({rows,page:1,hasMore:kind==='codes'}));return;
  }
  if(url.pathname==='/admin/api/search') {res.end(JSON.stringify({groups:{}}));return;}
  res.writeHead(404);res.end('{}');
});
server.listen(0,'127.0.0.1',()=>process.stdout.write(`http://127.0.0.1:${server.address().port}/admin/\n`));
