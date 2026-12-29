import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigCache } from './cache.mjs';

const local = { name: 'demo', root: 'https://relay.test/team', key: randomUUID() };
const thread = randomUUID();
const success = {
  status: 200,
  body: JSON.stringify({
    is_enabled: true,
    prompt_with_schema: '动态配置',
    live_sample_rate: 0.3,
    catch_up_sample_rate: 0.4,
    ignored: 'private',
  }),
};
const day = 86400000;
const retry = 900000;
const digest = (text) => createHash('sha256').update(text).digest('hex');

for (const [name, response, ttl, enabled] of [
  ['success', success, day, true],
  ['disabled', { status: 200, body: '{"is_enabled":false}' }, day, false],
  ['404', { status: 404 }, day],
  ['503', { status: 503 }, retry],
  ['invalid', { status: 200, body: 'bad' }, retry],
  ['timeout', null, retry],
]) {
  test(name + ' survives restart and refreshes at the exact deadline', async () => {
    let disk,
      calls = 0,
      clock = day;
    const restart = () =>
      createConfigCache({ digest, load: () => disk, save: (s) => (disk = s), now: () => clock });
    const request = async () => {
      calls++;
      if (!response) throw new Error('timeout');
      return response;
    };
    const query = (lookup) => lookup(local, 'model', thread, undefined, request);
    const initial = await query(restart());
    assert.equal(initial?.enabled, enabled);
    for (const secret of [local.key, thread, local.root, 'private'])
      assert.ok(!disk.includes(secret));
    const original = disk;
    clock += ttl - 1;
    const next = restart();
    assert.deepEqual(await query(next), initial);
    assert.equal(calls, 1);
    assert.equal(disk, original);
    clock++;
    await Promise.all([query(next), query(next), query(next)]);
    assert.equal(calls, 2);
  });
}

test('old completions cannot overwrite a new scope, cancelled queries do not cache failures', async () => {
  let disk, finish;
  const lookup = createConfigCache({ digest, load: () => disk, save: (s) => (disk = s) });
  const first = lookup(
    local,
    'first',
    thread,
    null,
    () => new Promise((resolve) => (finish = resolve)),
  );
  await lookup(local, 'second', thread, null, () => success);
  const saved = disk;
  finish({ status: 404 });
  await first;
  assert.equal(disk, saved);
  const cancel = new AbortController();
  const abandoned = lookup(
    local,
    'third',
    thread,
    cancel.signal,
    () => new Promise((resolve) => (finish = resolve)),
  );
  cancel.abort();
  finish(null);
  await abandoned;
  assert.equal(disk, saved);
  assert.equal((await lookup(local, 'third', thread, null, () => success)).enabled, true);
});

test('corrupt, future or unreadable cache is ignored, failed writes retain the memory entry', async () => {
  let disk,
    calls = 0;
  const store = { digest, load: () => disk, save: (s) => (disk = s), now: () => day };
  const check = async (lookup) =>
    lookup(local, 'model', thread, null, () => {
      calls++;
      return success;
    });
  await check(createConfigCache(store));
  const valid = JSON.parse(disk);
  for (const broken of [
    '{',
    JSON.stringify({ ...valid, at: day + 1 }),
    JSON.stringify({ ...valid, config: { enabled: true, prompt: 42 } }),
  ]) {
    disk = broken;
    const cache = createConfigCache({
      ...store,
      save() {
        throw new Error('read-only');
      },
    });
    assert.equal((await check(cache)).enabled, true);
    await check(cache);
  }
  assert.equal(calls, 4);
});

test('a new client reads disk, then detects provider, URL, token and model changes', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'prediction-cache-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const env = { CODEX_HOME: home, KEY: local.key };
  const query = { provider: local.name, model: 'model', threadId: thread };
  const config = (root) =>
    writeFile(
      join(home, 'config.toml'),
      [
        'model_provider="' + query.provider + '"',
        '[model_providers.' + query.provider + ']',
        'base_url="' + root + '"',
        'env_key="KEY"',
      ].join('\n'),
    );
  const http = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(JSON.parse(success.body)),
  );
  await config(local.root);
  const start = async () => (await import('./config.mjs?test=' + randomUUID())).relayConfig;
  const run = await start();
  assert.equal((await run(query, env)).rate, 0.3);
  const file = join(home, 'input-prediction-cache.json');
  const stored = await readFile(file, 'utf8');
  for (const value of [local.key, local.root, thread, 'private'])
    assert.ok(!stored.includes(value));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const next = await start();
  await next({ ...query, threadId: randomUUID() }, env);
  assert.equal(http.mock.callCount(), 1);
  env.KEY = randomUUID();
  await next(query, env);
  await config('https://other.test');
  await next(query, env);
  query.model = 'another-model';
  await next(query, env);
  query.provider = 'another';
  await config('https://other.test');
  await next(query, env);
  assert.equal(http.mock.callCount(), 5);
});

test('old enabled configuration without catch-up rate is refreshed once', async () => {
  let disk,
    calls = 0;
  const restart = () =>
    createConfigCache({
      digest,
      load: () => disk,
      save: (s) => {
        disk = s;
      },
    });
  const initial = restart();
  const query = (lookup) =>
    lookup(local, 'model', thread, null, async () => {
      calls++;
      return success;
    });
  await query(initial);
  const previous = JSON.parse(disk);
  delete previous.config.catchUpRate;
  disk = JSON.stringify(previous);
  assert.equal((await query(restart())).catchUpRate, 0.4);
  assert.equal((await query(restart())).catchUpRate, 0.4);
  assert.equal(calls, 2);
});
