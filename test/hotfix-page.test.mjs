import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

test('maintenance keeps API available and recovery links usable without opening the site', async () => {
  const config = JSON.parse(await readFile(new URL('vercel.json', root), 'utf8'));
  const route = path => config.routes.find(entry => new RegExp(`^${entry.src}$`).test(path))?.dest;
  assert.equal(route('/api/confirm-recovery'), '/api/$1');
  assert.equal(route('/recuperado.html'), '/recuperado.html');
  assert.equal(route('/maintenance.html'), '/maintenance.html');
  assert.equal(route('/'), '/maintenance.html');
  assert.equal(route('/index.html'), '/maintenance.html');
  assert.deepEqual(config.crons, [{ path: '/api/send-recovery-reminders', schedule: '0 9 * * *' }]);
});

test('recovery page sends the signed token on every private operation', async () => {
  const page = await readFile(new URL('recuperado.html', root), 'utf8');
  assert.match(page, /<meta name="referrer" content="no-referrer">/);
  assert.match(page, /fetch\('\/api\/resolve-recovery-token', \{\s*method: 'POST'/);
  assert.match(page, /headers: \{ Authorization: `Bearer \$\{token\}` \}/);
  assert.match(page, /fetch\('\/api\/confirm-recovery'/);
  assert.match(page, /body: JSON\.stringify\(\{\s*code,\s*token,\s*recovered:/);
  assert.doesNotMatch(page, /resolve-recovery-token\?token=/);
});
