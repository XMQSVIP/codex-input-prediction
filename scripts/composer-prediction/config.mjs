import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { selectProvider, validModel, normalize } from './settings.mjs';
export { normalize, fallback } from './settings.mjs';

const limit = 96 * 1024;

async function localProvider(home, env, signal) {
  // Only the user's own config determines where credentials may be sent.
  const { parse } = await import('smol-toml');
  const data = parse(await readFile(join(home, 'config.toml'), { encoding: 'utf8', signal }));
  const provider = selectProvider(data, name => Object.hasOwn(env, name) && env[name]);
  if (!provider) return null;
  const { base, name, key } = provider;
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    /[?#]/.test(base)
  )
    return null;
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return null;
  const root = url.href.replace(/\/+$/, '');
  const allowed = env.CODEX_PREDICTION_RELAY_URL?.replace(/\/+$/, '');
  if (allowed && allowed !== root) return null;
  return { name, root, key, model: data.model };
}

export async function relayConfig({ provider, model, threadId }, env = process.env, signal) {
  try {
    if (typeof threadId !== 'string' || !/^[\da-f-]{36}$/i.test(threadId))
      return null;
    const local = await localProvider(env.CODEX_HOME || join(homedir(), '.codex'), env, signal);
    if (!local || provider !== local.name) return null;
    model ??= local.model;
    if (!validModel(model)) return null;
    const url = new URL(local.root + '/predictions/config');
    url.searchParams.set('model', model);
    const timeout = AbortSignal.timeout(5000);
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
    const result = normalize(JSON.parse(body), model);
    if (result?.prompt?.includes(local.key) || result?.model?.includes(local.key)) return null;
    return result;
  } catch {
    return null;
  }
}
