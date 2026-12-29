import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalize, relayConfig } from './config.mjs';

const config = {
  is_enabled: true,
  prompt: 'Continue the conversation.',
  prediction_model: '',
  prediction_reasoning_effort: 'high',
  live_sample_rate: 1,
  private_field: 'drop me',
};
test('configuration fields, schema and eligibility', () => {
  const result = normalize(config, 'demo');
  assert.match(result.prompt, /Continue the conversation\.[\s\S]*"suggestion"/);
  assert.equal(result.effort, 'high');
  assert.equal(result.model, undefined);
  assert.equal(normalize({ ...config, prompt_with_schema: 'ready' }, 'demo').prompt, 'ready');
  assert.equal(normalize({ ...config, live_sample_rate: 2 }, 'demo'), null);
  assert.equal(normalize({ ...config, unsupported_models: ['demo'] }, 'demo').enabled, false);
  assert.equal(normalize({ is_enabled: false }, 'demo').enabled, false);
  assert.equal(normalize({}, 'demo'), null);
});

test('uses the local provider only, does not follow redirects or expose credentials', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'prediction-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const key = randomUUID(),
    threadId = randomUUID();
  let mode = 'ok',
    requests = 0;
  const http = createServer((req, res) => {
    requests++;
    assert.equal(req.url, '/gateway/v2/predictions/config?model=demo');
    assert.equal(req.headers.authorization, 'Bearer ' + key);
    assert.equal(req.headers['thread-id'], threadId);
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/wrong' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(mode === 'invalid' ? 'not JSON' : JSON.stringify(config));
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const url = 'http://127.0.0.1:' + http.address().port + '/gateway/v2';
  const env = { CODEX_HOME: dir };
  const q = { provider: 'custom', model: 'demo', threadId };
  await writeFile(
    join(dir, 'config.toml'),
    [
      'model_provider = "custom"',
      '[model_providers.custom]',
      'base_url = "' + url + '"',
      'requires_openai_auth = false',
      'experimental_bearer_token = "' + key + '"',
    ].join('\n'),
  );
  assert.equal(await relayConfig(q, { ...env, CODEX_PREDICTION_RELAY_URL: url + '/other' }), null);
  assert.equal(await relayConfig({ ...q, provider: 'other' }, env), null);
  assert.equal(requests, 0);
  const data = await relayConfig(q, env);
  assert.equal(data?.effort, 'high');
  assert.ok(!JSON.stringify(data).includes(key));
  assert.ok(!JSON.stringify(data).includes('drop me'));
  assert.equal((await relayConfig({ ...q, threadId: randomUUID() }, env))?.effort, 'high');
  assert.equal(requests, 1);
  let clock = Date.now() + 86400000;
  t.mock.method(Date, 'now', () => clock);
  mode = 'redirect';
  assert.equal(await relayConfig(q, env), null);
  clock += 900000;
  mode = 'invalid';
  assert.equal(await relayConfig(q, env), null);
  assert.equal(requests, 3);
});

test('follows the configured HTTPS base and never accepts a URL or key from the page', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'prediction-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const env = { CODEX_HOME: dir, RELAY_KEY: randomUUID() };
  const q = { provider: 'demo', threadId: randomUUID(), url: 'https://wrong.test', key: 'wrong' };
  const setBase = (base) =>
    writeFile(
      join(dir, 'config.toml'),
      [
        'model_provider = "demo"',
        'model = "configured-model"',
        '[model_providers.demo]',
        'env_key = "RELAY_KEY"',
        'base_url = "' + base + '"',
      ].join('\n'),
    );
  let mode = 'ok';
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(
      url.href,
      'https://relay.test:9443/team/api/predictions/config?model=configured-model',
    );
    assert.equal(options.headers.authorization, 'Bearer ' + env.RELAY_KEY);
    assert.equal(options.redirect, 'error');
    if (mode === 'unavailable') return new Response(null, { status: 503 });
    if (mode === 'offline') throw new Error('offline');
    if (mode === 'reflect') return Response.json({ ...config, prompt: 'echo ' + env.RELAY_KEY });
    return Response.json(config);
  });
  for (const url of [
    'http://relay.test/v1',
    'https://a:b@relay.test',
    'https://relay.test/v1?x=1',
  ]) {
    await setBase(url);
    assert.equal(await relayConfig(q, env), null);
  }
  assert.equal(request.mock.callCount(), 0);
  await setBase('https://relay.test:9443/team/api/');
  assert.equal((await relayConfig(q, env))?.effort, 'high');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  for (mode of ['unavailable', 'offline', 'reflect']) {
    clock += 86400000;
    assert.equal(await relayConfig(q, env), null);
    assert.equal(await relayConfig(q, env), null);
  }
  assert.equal(request.mock.callCount(), 4);
});
