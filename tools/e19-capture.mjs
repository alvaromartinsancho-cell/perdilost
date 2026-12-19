// Headless regression artifact of the E19 UI using synthetic local API responses.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const target = new URL(process.argv[2] || '');
if(target.hostname!=='127.0.0.1'||target.pathname!=='/admin/') throw new Error('Only local E19 demo is allowed');
const output=resolve(import.meta.dirname,'..','..','auditoria','capturas');
await mkdir(output,{recursive:true});
const browserPath=['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(existsSync);
if(!browserPath) throw new Error('No local Chromium browser');
const profile=resolve(import.meta.dirname,'..','local-artifacts','e19-capture-'+Date.now());
const child=spawn(browserPath,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try {
  for(let i=0;i<100&&!existsSync(resolve(profile,'DevToolsActivePort'));i++) await delay(100);
  const port=Number((await readFile(resolve(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  const pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page=pages.find(x=>x.type==='page'); if(!page) throw new Error('No browser page');
  const socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise((ok,fail)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',fail,{once:true});});
  let next=1;const pending=new Map();socket.addEventListener('message',event=>{const message=JSON.parse(event.data);if(!message.id)return;const p=pending.get(message.id);if(p){pending.delete(message.id);message.error?p.reject(Error(message.error.message)):p.resolve(message.result);}});
  socket.addEventListener('close',()=>{for(const p of pending.values())p.reject(Error('Browser connection closed'));pending.clear();});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=next++;const timer=setTimeout(()=>{pending.delete(id);reject(Error(`CDP timeout: ${method}`));},10000);pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});socket.send(JSON.stringify({id,method,params}));});
  await send('Page.enable');await send('Runtime.enable');
  for(const [label,width,height] of [['ORDENADOR',1366,850],['MOVIL',390,844]]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:label==='MOVIL'});
    await send('Page.navigate',{url:target.href});
    for(let i=0;i<100;i++){const result=await send('Runtime.evaluate',{expression:'document.readyState === "complete" && document.querySelectorAll(".metric").length === 14',returnByValue:true});if(result.result.value)break;await delay(100);}
    await delay(250);
    const result=await send('Page.captureScreenshot',{format:'jpeg',quality:90,fromSurface:true,captureBeyondViewport:false});
    const path=resolve(output,`PERDILOST_E19_PANEL_${label}_2026-12-18.jpg`);
    await writeFile(path,Buffer.from(result.data,'base64'));
    process.stdout.write(`${label}: ${path}\n`);
  }
  socket.close();
} finally {child.kill();}
