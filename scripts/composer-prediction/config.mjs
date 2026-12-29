import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConfigCache } from './cache.mjs';
import { selectProvider, validModel } from './settings.mjs';
export { normalize, fallback } from './settings.mjs';

const limit = 96 * 1024;

async function localProvider(home, providerId, env, signal) {
  // Only the user's own config determines where credentials may be sent.
  const { parse } = await import('smol-toml');
  const data = parse(await readFile(join(home, 'config.toml'), { encoding: 'utf8', signal }));
  const provider = selectProvider(
    data,
    providerId,
    (name) => Object.hasOwn(env, name) && env[name],
  );
  if (!provider) return null;
  const { base, name, key } = provider;
  const url = new URL(base);
  if (url.username || url.password || /[?#]/.test(base)) return null;
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return null;
  const root = url.href.replace(/\/+$/, '');
  const allowed = env.CODEX_PREDICTION_RELAY_URL?.replace(/\/+$/, '');
  if (allowed && allowed !== root) return null;
  return { name, root, key, model: data.model };
}

let activeHome, cache;
function cacheFor(home) {
  if (activeHome === home) return cache;
  const path = join(home, 'input-prediction-cache.json');
  activeHome = home;
  cache = createConfigCache({
    digest: (value) => createHash('sha256').update(value).digest('hex'),
    load() {
      if (statSync(path).size > 512 * 1024) return null;
      return readFileSync(path, 'utf8');
    },
    save(text) {
      const temp = path + '.' + randomUUID();
      try {
        writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
        renameSync(temp, path);
      } finally {
        try {
          unlinkSync(temp);
        } catch {
          /* Renamed or never created. */
        }
      }
    },
  });
  return cache;
}

async function fetchConfig(local, model, threadId) {
  const url = new URL(local.root + '/predictions/config');
  url.searchParams.set('model', model);
  // A shared request may still have active consumers after one window closes.
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: {
      authorization: 'Bearer ' + local.key,
      'thread-id': threadId,
      accept: 'application/json',
    },
  });
  if (res.status !== 200 || !res.headers.get('content-type')?.includes('application/json')) {
    await res.body?.cancel();
    return { status: res.status };
  }
  let size = 0;
  const chunks = [];
  for await (const bytes of res.body) {
    size += bytes.length;
    if (size > limit) return null;
    chunks.push(bytes);
  }
  return { status: res.status, body: Buffer.concat(chunks).toString('utf8') };
}

export async function relayConfig({ provider, model, threadId }, env = process.env, signal) {
  try {
    if (typeof threadId !== 'string' || !/^[\da-f-]{36}$/i.test(threadId)) return null;
    const home = env.CODEX_HOME || join(homedir(), '.codex');
    const local = await localProvider(home, provider, env, signal);
    if (!local) return null;
    model ??= local.model;
    if (!validModel(model)) return null;
    return await cacheFor(home)(local, model, threadId, signal, () =>
      fetchConfig(local, model, threadId),
    );
  } catch {
    return null;
  }
}
