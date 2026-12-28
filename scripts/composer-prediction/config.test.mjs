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
    assert.equal(req.url, '/v1/predictions/config?model=demo');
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
  const url = 'http://127.0.0.1:' + http.address().port + '/v1';
  const env = { CODEX_HOME: dir, CODEX_PREDICTION_RELAY_URL: url };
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
  assert.equal(await relayConfig(q, { CODEX_HOME: dir }), null);
  assert.equal(await relayConfig({ ...q, provider: 'other' }, env), null);
  assert.equal(requests, 0);
  const data = await relayConfig(q, env);
  assert.equal(data?.effort, 'high');
  assert.ok(!JSON.stringify(data).includes(key));
  assert.ok(!JSON.stringify(data).includes('drop me'));
  mode = 'redirect';
  assert.equal(await relayConfig(q, env), null);
  mode = 'invalid';
  assert.equal(await relayConfig(q, env), null);
  assert.equal(requests, 3);
});
