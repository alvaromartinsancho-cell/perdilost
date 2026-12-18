import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import getRecoveryItem from '../api/get-recovery-item.js';

const root = new URL('../', import.meta.url);

test('maintenance keeps API available and recovery links usable without opening the site', async () => {
  const config = JSON.parse(await readFile(new URL('vercel.json', root), 'utf8'));
  const route = path => config.routes.find(entry => entry.dest && new RegExp(`^${entry.src}$`).test(path))?.dest;
  assert.equal(route('/api/confirm-recovery'), '/api/$1');
  assert.equal(route('/recuperado.html'), '/recuperado.html');
  assert.equal(route('/maintenance.html'), '/maintenance.html');
  assert.equal(route('/'), '/maintenance.html');
  assert.equal(route('/index.html'), '/maintenance.html');
  assert.deepEqual(config.crons, [{ path: '/api/send-recovery-reminders', schedule: '0 9 * * *' }]);
  assert.equal(config.git.deploymentEnabled['hotfix/recovery-authorization'], false);
  assert.equal(Object.hasOwn(config.git.deploymentEnabled, 'main'), false);
});

test('recovery page sends the signed token on every private operation', async () => {
  const page = await readFile(new URL('recuperado.html', root), 'utf8');
  assert.match(page, /<meta name="referrer" content="no-referrer">/);
  assert.match(page, /fetch\('\/api\/resolve-recovery-token', \{\s*method: 'POST'/);
  assert.match(page, /headers: \{ Authorization: `Bearer \$\{token\}` \}/);
  assert.match(page, /fetch\('\/api\/confirm-recovery'/);
  assert.match(page, /body: JSON\.stringify\(\{\s*code,\s*token,\s*recovered:/);
  assert.doesNotMatch(page, /resolve-recovery-token\?token=/);
  assert.match(page, /No podemos confirmar si tu respuesta se guardó/);
  assert.match(page, /We cannot confirm whether your response was saved/);
});

test('emergency recovery switch closes the API before any database request', async () => {
  const previous = process.env.PERDILOST_ALLOW_RECOVERY;
  process.env.PERDILOST_ALLOW_RECOVERY = 'closed';
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected request'); };
  const response = {
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  try {
    await getRecoveryItem({ method: 'GET', query: { code: '10000000000002' },
      headers: {} }, response);
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['Retry-After'], '3600');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = oldFetch;
    if (previous === undefined) delete process.env.PERDILOST_ALLOW_RECOVERY;
    else process.env.PERDILOST_ALLOW_RECOVERY = previous;
  }
});
