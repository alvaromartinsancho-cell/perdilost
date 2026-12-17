// Disposable local PostgreSQL rehearsal only. Never points at a remote DB.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const local = path.resolve(root, '..', 'perdilost', 'local-artifacts', 'postgres');
const exe = path.join(local, 'runtime', 'pgsql', 'bin', 'psql.exe');
const password = readFileSync(path.join(local, 'test-password.txt'), 'utf8').trim();
const env = { ...process.env, PGPASSWORD: password };
const database = `perdilost_e13_${randomBytes(4).toString('hex')}`;
function psql(db, extra) {
  const result = spawnSync(exe, ['-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-h', '127.0.0.1', '-p', '55439', '-U', 'perdilost_test_admin', '-d', db, ...extra],
  { env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'psql failed');
  return result.stdout.trim();
}
let created = false;
try {
  psql('postgres', ['-c', `do $$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
  end $$; alter role service_role bypassrls;`]);
  psql('postgres', ['-c', `create database ${database}`]);
  created = true;
  for (const script of [
    '00_schema_candidate.sql','01_permissions_candidate.sql','02_seed_synthetic.sql',
    'register_code_candidate.sql','04_outbox_candidate.sql','05_outbox_worker_candidate.sql',
    '06_register_outbox_candidate.sql','09_found_outbox_candidate.sql',
    '07_loss_cycles_candidate.sql','08_abuse_quota_candidate.sql',
    '13_staging_cycle_regression.sql'
  ]) {
    psql(database, ['-f', path.join(root, 'sql', script)]);
  }
  process.stdout.write('E13 local PostgreSQL migration and cycle regression: OK\n');
} finally {
  if (created) psql('postgres', ['-c', `drop database ${database} with (force)`]);
}
