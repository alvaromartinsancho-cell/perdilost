import test from 'node:test';
import assert from 'node:assert/strict';
import register from '../api/register-code.js';
import found from '../api/report-found-item.js';
import reminders from '../api/send-recovery-reminders.js';
import { serviceOrigin } from '../api/_config.js';

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

test('maintenance closes registration and found-item routes before any data access', async () => {
  const previous = {
    maintenance: process.env.PERDILOST_MAINTENANCE_MODE,
    register: process.env.PERDILOST_ALLOW_REGISTER,
    found: process.env.PERDILOST_ALLOW_FOUND
  };
  const oldFetch = globalThis.fetch;
  try {
    delete process.env.PERDILOST_MAINTENANCE_MODE;
    delete process.env.PERDILOST_ALLOW_REGISTER;
    delete process.env.PERDILOST_ALLOW_FOUND;
    globalThis.fetch = () => { throw new Error('No external fetch expected'); };
    for (const handler of [register, found]) {
      const res = response();
      await handler({ method: 'POST', body: {} }, res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.headers['Cache-Control'], 'no-store');
    }
    process.env.PERDILOST_ALLOW_REGISTER = 'open';
    const res = response();
    await register({ method: 'POST', body: {} }, res);
    assert.equal(res.statusCode, 400);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries({
      PERDILOST_MAINTENANCE_MODE: previous.maintenance,
      PERDILOST_ALLOW_REGISTER: previous.register,
      PERDILOST_ALLOW_FOUND: previous.found
    })) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test('reminders retain cron authorization then close before mail or database access', async () => {
  const priorCron = process.env.CRON_SECRET;
  const priorMaintenance = process.env.PERDILOST_MAINTENANCE_MODE;
  const priorReminders = process.env.PERDILOST_ALLOW_REMINDERS;
  const oldFetch = globalThis.fetch;
  try {
    process.env.CRON_SECRET = 'synthetic-only';
    delete process.env.PERDILOST_MAINTENANCE_MODE;
    delete process.env.PERDILOST_ALLOW_REMINDERS;
    globalThis.fetch = () => { throw new Error('No external fetch expected'); };
    const denied = response();
    await reminders({ method: 'GET', query: {}, headers: {} }, denied);
    assert.equal(denied.statusCode, 401);
    const closed = response();
    await reminders({ method: 'GET', query: {}, headers: { authorization: 'Bearer synthetic-only' } }, closed);
    assert.equal(closed.statusCode, 503);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries({
      CRON_SECRET: priorCron,
      PERDILOST_MAINTENANCE_MODE: priorMaintenance,
      PERDILOST_ALLOW_REMINDERS: priorReminders
    })) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test('reminder destination uses the configured HTTPS Supabase origin', () => {
  const prior = process.env.SUPABASE_URL;
  try {
    process.env.SUPABASE_URL = 'https://kvyhbvzncrqnklafmcgr.supabase.co';
    assert.equal(serviceOrigin('SUPABASE_URL'), process.env.SUPABASE_URL);
  } finally {
    prior === undefined ? delete process.env.SUPABASE_URL : process.env.SUPABASE_URL = prior;
  }
});
