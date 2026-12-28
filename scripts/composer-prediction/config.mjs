import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

// Parse only the user-level TOML in an isolated interpreter. Neither a project
// config nor a renderer message is allowed to supply the upstream URL or key.
const readProvider = String.raw`
import json,sys,tomllib
with open(sys.argv[1], 'rb') as file:
    data = tomllib.load(file)
name = data.get('model_provider')
p = data.get('model_providers',{}).get(name,{})
if name and name != 'openai' and not p.get('requires_openai_auth') and p.get('wire_api','responses') == 'responses':
    print(json.dumps([name,p.get('base_url'),p.get('experimental_bearer_token'),p.get('env_key')]))
`;
const run = promisify(execFile);
const validModel = (id) => typeof id === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/.test(id);
const limit = 96 * 1024;

async function localProvider(home, env, signal) {
  const python = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'].find(
    (path) => existsSync(path),
  );
  if (!python) return null;
  const { stdout } = await run(python, ['-I', '-c', readProvider, join(home, 'config.toml')], {
    env: {},
    signal,
    timeout: 1500,
    maxBuffer: 16384,
  });
  if (!stdout) return null;
  const [name, base, token, keyName] = JSON.parse(stdout);
  if (typeof name !== 'string' || typeof base !== 'string' || (token && keyName)) return null;
  const key = token || (typeof keyName === 'string' && Object.hasOwn(env, keyName) && env[keyName]);
  if (typeof key !== 'string' || !key || /\s/.test(key)) return null;
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.replace(/\/+$/, '').endsWith('/v1')
  )
    return null;
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return null;
  const root = url.href.replace(/\/+$/, '');
  const allowed = env.CODEX_PREDICTION_RELAY_URL?.replace(/\/+$/, '');
  if (
    allowed
      ? allowed !== root
      : !(loopback && url.port === '4317' && url.pathname.replace(/\/+$/, '') === '/v1')
  )
    return null;
  return { name, root, key };
}

// Strip unknown fields before sending anything into the renderer, including
// when the configured server is an older gateway returning unrelated JSON.
export function normalize(raw, model) {
  if (raw?.is_enabled === false) return { enabled: false };
  if (raw?.is_enabled !== true) return null;
  const blocked = raw.unsupported_models ?? [];
  if (!Array.isArray(blocked)) return null;
  if (blocked.includes(model)) return { enabled: false };
  const rate = raw.live_sample_rate ?? 1;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) return null;
  const override = raw.prediction_model || undefined;
  if (override && !validModel(override)) return null;
  const effort = raw.prediction_reasoning_effort || undefined;
  if (
    effort &&
    !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'disabled'].includes(
      effort,
    )
  )
    return null;
  let prompt = raw.prompt_with_schema;
  if (typeof prompt !== 'string' || !prompt.trim()) {
    if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return null;
    const schema = {
      type: 'object',
      properties: { suggestion: { type: ['string', 'null'] } },
      required: ['suggestion'],
      additionalProperties: false,
    };
    prompt =
      raw.prompt + '\n\nReturn only JSON matching this schema: ' + JSON.stringify(schema) + '.';
  }
  if (prompt.length > 65536) return null;
  return { enabled: true, rate, prompt, model: override, effort };
}

export async function relayConfig({ provider, model, threadId }, env = process.env, signal) {
  try {
    if (!validModel(model) || typeof threadId !== 'string' || !/^[\da-f-]{36}$/i.test(threadId))
      return null;
    const local = await localProvider(env.CODEX_HOME || join(homedir(), '.codex'), env, signal);
    if (!local || provider !== local.name) return null;
    const url = new URL(local.root + '/predictions/config');
    url.searchParams.set('model', model);
    const timeout = AbortSignal.timeout(11500);
    const res = await fetch(url, {
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        authorization: 'Bearer ' + local.key,
        'thread-id': threadId,
        accept: 'application/json',
      },
    });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) {
      await res.body?.cancel();
      return null;
    }
    let size = 0;
    const chunks = [];
    for await (const bytes of res.body) {
      size += bytes.length;
      if (size > limit) return null;
      chunks.push(bytes);
    }
    const body = Buffer.concat(chunks).toString('utf8');
    if (body.includes(local.key)) return null;
    return normalize(JSON.parse(body), model);
  } catch {
    return null;
  }
}
