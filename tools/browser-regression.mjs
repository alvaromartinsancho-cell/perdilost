// Dependency-free Chrome DevTools browser regression against the local fake app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createLocalApp } from './local-server.mjs';

const root = path.resolve(import.meta.dirname, '..');
const profiles = path.join(root, 'local-artifacts', 'browser-profiles');
const browserPaths = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const browserPath = browserPaths.find(existsSync);
if (!browserPath) throw new Error('Chrome or Edge is required for local browser regression');

function request(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, res => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw }));
    });
    req.once('error', reject);
    req.end();
  });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(callback, description, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await callback()) return; } catch { /* still loading */ }
    await wait(60);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

class CDP {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    socket.addEventListener('close', event => {
      if (process.env.DEBUG_CDP) process.stderr.write(`CDP closed: ${event.code} ${event.reason}\n`);
    });
    socket.addEventListener('message', event => {
      if (process.env.DEBUG_CDP) process.stderr.write(`CDP message: ${String(event.data).slice(0, 300)}\n`);
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails.text);
      }
      if (!message.id) return;
      const callback = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (callback) callback(message);
    });
  }
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return new CDP(socket);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    if (process.env.DEBUG_CDP) process.stderr.write(`CDP send: ${method} ${id}\n`);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 10000);
      this.pending.set(id, message => {
        clearTimeout(timeout);
        if (message.error) reject(new Error(`${method}: ${message.error.message}`));
        else resolve(message.result);
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true
    });
    if (result.exceptionDetails) throw new Error(
      result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function launchBrowser() {
  await mkdir(profiles, { recursive: true });
  const profile = path.join(profiles, `run-${Date.now()}`);
  const child = spawn(browserPath, [
    '--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-sync', '--disable-gpu', '--disable-extensions', 'about:blank'
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', chunk => {
    if (process.env.DEBUG_CDP) process.stderr.write(`Chrome: ${String(chunk).slice(0, 1000)}`);
  });
  child.once('exit', code => {
    if (process.env.DEBUG_CDP) process.stderr.write(`Chrome exited: ${code}\n`);
  });
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => existsSync(portFile), 'browser DevTools port', 20000);
  const port = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
  const targetList = JSON.parse((await request(`http://127.0.0.1:${port}/json/list`)).body);
  const target = targetList.find(item => item.type === 'page');
  if (!target) throw new Error('No browser page target');
  if (process.env.DEBUG_CDP) process.stderr.write(`CDP target: ${target.webSocketDebuggerUrl}\n`);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { child, cdp };
}

async function visit(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await until(() => cdp.evaluate('document.readyState === "complete"'), `page ${url}`);
}

async function click(cdp, selector, index = 0) {
  // The page starts a delayed smooth scroll when switching forms. A click
  // aimed during that animation can land on the previous position instead.
  let previous;
  let stableFrames = 0;
  let point;
  try { await until(async () => {
    const current = await cdp.evaluate(`(() => {
    const e = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!e) return null;
    if (!e.getBoundingClientRect().width) return null;
    let r=e.getBoundingClientRect();
    let centerX=r.left+r.width/2,centerY=r.top+r.height/2;
    if (centerY < 0 || centerY > innerHeight ||
        !e.contains(document.elementFromPoint(centerX,centerY))) {
      e.scrollIntoView({behavior:'instant',block:'center'});
      r=e.getBoundingClientRect();
    }
    if (!r.width || !r.height) return null;
    const x=r.left+r.width/2,y=r.top+r.height/2;
    return {x,y,scrollY:window.scrollY,hit:e.contains(document.elementFromPoint(x,y))};
  })()`);
    if (!current?.hit) { stableFrames = 0; previous = current; return false; }
    stableFrames = previous && Math.abs(current.x - previous.x) < 1 &&
      Math.abs(current.y - previous.y) < 1 &&
      Math.abs(current.scrollY - previous.scrollY) < 1 ? stableFrames + 1 : 0;
    previous = current;
    point = { x: current.x, y: current.y };
    return stableFrames >= 3;
  }, `stable clickable ${selector}`, 4000); }
  catch (error) { process.stderr.write(`Click target ${selector}: ${JSON.stringify(previous)}\n`); throw error; }
  assert.ok(point, `Clickable element missing: ${selector}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
}

async function fill(cdp, id, value) {
  await cdp.evaluate(`(() => {const e=document.getElementById(${JSON.stringify(id)});
    if (!e) throw Error('Missing field'); e.value=${JSON.stringify(value)};
    e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}

async function check(cdp, id) {
  await cdp.evaluate(`(() => {const e=document.getElementById(${JSON.stringify(id)});
    if (!e) throw Error('Missing checkbox'); e.checked=true;
    e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
}

async function textIncludes(cdp, selector, phrase) {
  return cdp.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(phrase)}) === true`);
}

async function key(cdp, value, shift = false) {
  const params = { key: value, code: value, windowsVirtualKeyCode: value === 'Tab' ? 9 : 27,
    modifiers: shift ? 8 : 0 };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}

let checks = 0;
let browser;
let app;
try {
  browser = await launchBrowser();
  const { cdp } = browser;
  app = createLocalApp({ mode: 'open' });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  let base = `http://127.0.0.1:${app.server.address().port}`;

  for (const [width, height, mobile] of [
    [320, 640, true], [390, 844, true], [768, 1024, true], [1366, 768, false]
  ]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile
    });
    await visit(cdp, `${base}/`);
    await until(() => cdp.evaluate('!!document.querySelector("#btn-propietario")'), 'home buttons');
    const metrics = await cdp.evaluate(`({width:innerWidth,scroll:document.documentElement.scrollWidth,
      buttons:[...document.querySelectorAll('.botones-principales button')].map(e=>({w:e.getBoundingClientRect().width}))})`);
    assert.ok(metrics.scroll <= metrics.width + 2,
      `Horizontal overflow at ${width}x${height}: ${metrics.scroll}>${metrics.width}`);
    assert.ok(metrics.buttons.every(button => button.w > 0));
    await click(cdp, '#btn-propietario');
    assert.equal(await cdp.evaluate('!!document.querySelector("#btn-guardar-codigo")'), true);
    assert.equal(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth + 2'), true,
      `Registration form overflows at ${width}x${height}`);
    assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll('#zona input:not([type=checkbox]),#zona textarea')]
      .filter(e=>!e.getAttribute('aria-label') && !e.labels?.length).map(e=>e.id)`), []);
    await click(cdp, '#btn-encontrado');
    assert.equal(await cdp.evaluate('!!document.querySelector("#btn-enviar-aviso")'), true);
    assert.equal(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth + 2'), true,
      `Found form overflows at ${width}x${height}`);
    assert.equal(await cdp.evaluate(`[...document.querySelectorAll('#zona input:not([type=checkbox]),#zona textarea')]
      .every(e=>e.getAttribute('aria-label') || e.labels?.length)`), true);
    checks += 7;
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1366, height: 768, deviceScaleFactor: 1, mobile: false
  });
  await visit(cdp, `${base}/`);
  const iconResources = await cdp.evaluate(`(async () => {
    await document.fonts.load('900 16px "Font Awesome 6 Free"');
    return {font:document.fonts.check('900 16px "Font Awesome 6 Free"'),
      css:[...document.styleSheets].some(sheet => sheet.href?.endsWith('/assets/fontawesome/css/all.min.css')),
      external:performance.getEntriesByType('resource').some(entry => new URL(entry.name).origin !== location.origin)};
  })()`);
  assert.equal(iconResources.font, true);
  assert.equal(iconResources.css, true);
  assert.equal(iconResources.external, false); checks++;
  await click(cdp, '#btn-idioma-en');
  assert.equal(await textIncludes(cdp, '#btn-propietario', 'Register'), true); checks++;
  assert.equal(await cdp.evaluate('document.documentElement.lang'), 'en'); checks++;
  await click(cdp, '#btn-idioma-es');
  await click(cdp, '#btn-propietario');
  assert.equal(await cdp.evaluate('document.querySelector("#mensaje-registro").getAttribute("aria-live")'), 'polite'); checks++;
  await cdp.evaluate('document.body.style.zoom="200%"');
  assert.equal(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth + 2'), true,
    'Registration overflows at 200% zoom'); checks++;
  await cdp.evaluate('document.body.style.zoom=""');
  await click(cdp, '#btn-guardar-codigo');
  assert.equal(await cdp.evaluate('!!document.querySelector("#mensaje-registro .mensaje-error")'), true); checks++;
  assert.equal(await cdp.evaluate('document.querySelector("#codigo").getAttribute("aria-invalid")'), 'true'); checks++;
  await fill(cdp, 'codigo', '10000000000001');
  await fill(cdp, 'nombre', 'Persona ficticia');
  await fill(cdp, 'contacto', 'local@example.invalid');
  await fill(cdp, 'contacto-repetir', 'local@example.invalid');
  await fill(cdp, 'descripcion', 'Mochila ficticia');
  await check(cdp, 'privacy-accepted');
  await click(cdp, '#btn-guardar-codigo');
  await until(() => cdp.evaluate('!!document.querySelector("#mensaje-registro .mensaje-ok")'), 'registration success');
  assert.equal(app.getState().codes['10000000000001'], 'registered'); checks++;

  await click(cdp, '#btn-encontrado');
  await fill(cdp, 'codigo-encontrado', '10000000000001');
  await fill(cdp, 'mensaje-encontrado', 'En recepción');
  await check(cdp, 'privacy-accepted-encontrado');
  await click(cdp, '#btn-enviar-aviso');
  await until(() => cdp.evaluate('!!document.querySelector("#popup-aviso-sin-contacto")'), 'no-contact modal');
  assert.equal(await cdp.evaluate('document.activeElement?.closest("#popup-aviso-sin-contacto") != null'), true); checks++;
  const modalContrast = await cdp.evaluate(`(() => {
    const luminance = value => {
      const rgb = value.match(/[0-9.]+/g)?.slice(0,3).map(Number);
      if (!rgb || rgb.length !== 3) return null;
      const channels = rgb.map(n => { const x=n/255; return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4; });
      return 0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2];
    };
    return [...document.querySelectorAll('#popup-aviso-sin-contacto button')].map(button => {
      const style=getComputedStyle(button), a=luminance(style.color), b=luminance(style.backgroundColor);
      return a===null||b===null?0:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    });
  })()`);
  assert.ok(modalContrast.every(ratio => ratio >= 4.5),
    `Modal button contrast below 4.5: ${modalContrast}`); checks++;
  await key(cdp, 'Tab');
  assert.equal(await cdp.evaluate('document.activeElement === document.querySelectorAll("#popup-aviso-sin-contacto button")[1]'), true); checks++;
  await key(cdp, 'Tab');
  assert.equal(await cdp.evaluate('document.activeElement === document.querySelectorAll("#popup-aviso-sin-contacto button")[0]'), true); checks++;
  await key(cdp, 'Tab', true);
  assert.equal(await cdp.evaluate('document.activeElement === document.querySelectorAll("#popup-aviso-sin-contacto button")[1]'), true); checks++;
  await key(cdp, 'Escape');
  assert.equal(await cdp.evaluate('document.activeElement?.id'), 'btn-enviar-aviso'); checks++;
  await click(cdp, '#btn-enviar-aviso');
  await until(() => cdp.evaluate('!!document.querySelector("#popup-aviso-sin-contacto")'), 'reopened keyboard modal');
  await click(cdp, '#popup-aviso-sin-contacto button', 0);
  assert.equal(await cdp.evaluate('!!document.querySelector("#popup-aviso-sin-contacto")'), false); checks++;
  await click(cdp, '#btn-enviar-aviso');
  try {
    await until(() => cdp.evaluate('!!document.querySelector("#popup-aviso-sin-contacto")'),
      'reopened no-contact modal');
  } catch (error) {
    process.stderr.write(JSON.stringify(await cdp.evaluate(`({
      active:document.activeElement?.id,
      buttonDisabled:document.querySelector('#btn-enviar-aviso')?.disabled,
      buttonText:document.querySelector('#btn-enviar-aviso')?.textContent,
      privacy:document.querySelector('#privacy-accepted-encontrado')?.checked,
      code:document.querySelector('#codigo-encontrado')?.value,
      message:document.querySelector('#mensaje-encontrado')?.value,
      status:document.querySelector('#mensaje-encontrado-formulario')?.textContent,
      confirmed:avisoEncontradoSinContactoConfirmado
    })`)) + '\n');
    throw error;
  }
  await click(cdp, '#popup-aviso-sin-contacto button', 1);
  await until(() => cdp.evaluate('!!document.querySelector("#mensaje-encontrado-formulario .mensaje-ok")'), 'found notice success');
  assert.equal(app.getState().found_reports.length, 1); checks++;

  await visit(cdp, `${base}/privacidad.html`);
  await click(cdp, '#btn-en');
  assert.equal(await cdp.evaluate('getComputedStyle(document.querySelector("#privacidad-en")).display !== "none"'), true); checks++;
  const token = JSON.parse((await request(`${base}/__test/token?code=10000000000001`)).body).token;
  const recoveryUrl = `${base}/recuperado.html?token=${encodeURIComponent(token)}`;
  await visit(cdp, recoveryUrl);
  await until(() => cdp.evaluate('document.querySelector("#bloque-formulario-recuperacion")?.style.display !== "none"'), 'authorized recovery');
  assert.equal(await cdp.evaluate('location.search'), '', 'signed token must leave the visible URL'); checks++;
  await visit(cdp, `${base}/recuperado.html#token=${encodeURIComponent(token)}`);
  await until(() => cdp.evaluate('document.querySelector("#bloque-formulario-recuperacion")?.style.display !== "none"'), 'fragment recovery');
  assert.equal(await cdp.evaluate('location.search + location.hash'), '', 'new links must scrub fragment tokens'); checks++;
  assert.equal(await textIncludes(cdp, '#descripcion-recuperacion', 'Mochila ficticia'), true); checks++;
  assert.equal(await cdp.evaluate('document.querySelector("#mensaje-recuperacion").getAttribute("aria-live")'), 'polite'); checks++;
  assert.equal(await cdp.evaluate('document.querySelector("#grupo-recuperado").getAttribute("role")'), 'radiogroup'); checks++;
  await click(cdp, 'input[name="recuperado"][value="no"]');
  await click(cdp, '#btn-enviar-recuperacion');
  await until(() => cdp.evaluate('!!document.querySelector("#mensaje-recuperacion div")'), 'negative confirmation');
  assert.equal(app.getState().items['10000000000001'].is_recovered, false); checks++;
  await visit(cdp, recoveryUrl);
  await until(() => cdp.evaluate('document.querySelector("#bloque-formulario-recuperacion")?.style.display !== "none"'), 'recovery reload');
  assert.equal(await cdp.evaluate('location.search'), '', 'legacy-compatible reload must also scrub the URL'); checks++;
  await click(cdp, 'input[name="recuperado"][value="si"]');
  await click(cdp, '#btn-enviar-recuperacion');
  await until(() => app.getState().items['10000000000001'].is_recovered === true, 'positive confirmation'); checks++;
  await visit(cdp, `${base}/recuperado.html?token=invalid`);
  await until(() => cdp.evaluate('document.querySelector("#descripcion-recuperacion")?.textContent.includes("válido")'), 'invalid token');
  assert.equal(await cdp.evaluate('document.querySelector("#bloque-formulario-recuperacion").style.display'), 'none'); checks++;
  await visit(cdp, `${base}/revision-aviso.html#token=${'A'.repeat(43)}`);
  assert.equal(await cdp.evaluate('location.search + location.hash'), '', 'review links must scrub fragment tokens'); checks++;

  await request(`${base}/__test/reset`, 'POST');
  await visit(cdp, `${base}/`);
  await click(cdp, '#btn-propietario');
  await fill(cdp, 'codigo', '10000000000001');
  await fill(cdp, 'nombre', 'Persona ficticia');
  await fill(cdp, 'contacto', 'local@example.invalid');
  await fill(cdp, 'contacto-repetir', 'local@example.invalid');
  await fill(cdp, 'descripcion', 'Objeto ficticio');
  await check(cdp, 'privacy-accepted');
  await request(`${base}/__test/fail?kind=network`, 'POST');
  await click(cdp, '#btn-guardar-codigo');
  await until(() => cdp.evaluate('document.querySelector("#mensaje-registro")?.textContent.includes("Error de red")'), 'network error');
  assert.equal(await cdp.evaluate('document.querySelector("#btn-guardar-codigo").disabled'), false);
  assert.equal(await cdp.evaluate('document.querySelector("#codigo").value'), '10000000000001'); checks++;
  await request(`${base}/__test/fail?kind=none`, 'POST');
  assert.deepEqual(cdp.exceptions, [], 'No uncaught browser JavaScript errors'); checks++;

  await new Promise(resolve => app.server.close(resolve));
  app = createLocalApp({ mode: 'maintenance' });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await visit(cdp, `${base}/`);
  assert.equal(await textIncludes(cdp, 'body', 'mantenimiento'), true); checks++;
  await visit(cdp, `${base}/privacidad.html`);
  assert.equal(await cdp.evaluate('!!document.querySelector("#privacidad-es")'), true); checks++;
  const maintenanceToken = JSON.parse((await request(`${base}/__test/token`)).body).token;
  await visit(cdp, `${base}/recuperado.html?token=${encodeURIComponent(maintenanceToken)}`);
  await until(() => cdp.evaluate('document.querySelector("#bloque-formulario-recuperacion")?.style.display !== "none"'),
    'recovery during maintenance'); checks++;
  assert.equal(await cdp.evaluate('location.search'), '', 'maintenance recovery must scrub the URL'); checks++;
  assert.deepEqual(cdp.exceptions, [], 'No uncaught browser JavaScript errors'); checks++;
  process.stdout.write(`Browser regression: ${checks} checks passed, 4 viewports (320, 390, 768, 1366 px).\n`);
} catch (error) {
  process.stderr.write(`Browser regression failed after ${checks} checks: ${error.stack}\n`);
  process.exitCode = 1;
} finally {
  if (browser) {
    await browser.cdp.send('Browser.close').catch(() => {});
    browser.cdp.close();
    browser.child.kill();
  }
  if (app) {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
  }
}
