// QuickJS host. Only the local controller sees these bindings. The page gets
// the same renderer expression as the macOS launcher, never a network primitive.
import { parse } from 'smol-toml';
import { bridge } from '../scripts/composer-prediction/bridge.mjs';
import { selectProvider, validModel, normalize } from '../scripts/composer-prediction/settings.mjs';
import manifest from '../package.json' with { type: 'json' };

const timers = new Map();
let next = 0;
globalThis.setTimeout = (fn, ms) => {
  timers.set(++next, { fn, deadline: Date.now() + ms });
  return next;
};
globalThis.clearTimeout = id => timers.delete(id);
globalThis.AbortController = class {
  signal = { aborted: false };
  abort() { this.signal.aborted = true; }
};
globalThis.console = { error: () => {} };
const pending = new Map();
function get(url, key = '', thread = '') {
  return new Promise(resolve => {
    const id = ++next;
    const timeout = setTimeout(() => finish(null), 5000);
    function finish(value) {
      clearTimeout(timeout);
      pending.delete(id);
      resolve(value);
    }
    pending.set(id, finish);
    if (!hostGet(id, url, key, thread)) finish(null);
  });
}

async function relayConfig(query, signal) {
  try {
    const local = selectProvider(parse(hostConfig()), hostEnv);
    if (!local || signal.aborted || local.name !== query.provider) return null;
    const model = query.model ?? local.model;
    if (!validModel(model) || !/^[\da-f-]{36}$/i.test(query.threadId)) return null;
    const root = local.base.replace(/\/+$/, '');
    const pin = hostEnv('CODEX_PREDICTION_RELAY_URL')?.replace(/\/+$/, '');
    if (pin && root !== pin) return null;
    if (!/^https?:\/\/[^/]+/i.test(root) || /[?#@\\\s\x00-\x1f]/.test(root)) return null;
    if (!/^[\x21-\x7e]+$/.test(local.key)) return null;
    const body = await get(root + '/predictions/config?model=' + encodeURIComponent(model),
                           local.key, query.threadId);
    if (!body || signal.aborted) return null;
    const config = normalize(JSON.parse(body), model);
    if (config?.prompt?.includes(local.key) || config?.model?.includes(local.key)) return null;
    return config;
  } catch { return null; }
}

let checked = false;
async function onReady() {
  hostStatus('ready');
  if (checked || hostEnv('CODEX_PREDICTION_UPDATES') === '0') return;
  checked = true;
  try {
    const body = await get('https://api.github.com/repos/XMQSVIP/codex-input-prediction/releases/latest');
    const tag = JSON.parse(body)?.tag_name;
    if (typeof tag !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(tag)) return;
    const latest = tag.replace(/^v/, '').split('.').map(Number);
    const current = manifest.version.split('.').map(Number);
    const index = latest.findIndex((n, i) => n !== current[i]);
    if (index >= 0 && latest[index] > current[index]) hostStatus('update');
  } catch { /* Update notifications are optional. */ }
}
const controller = bridge({
  expression: RENDERER_SOURCE,
  write: hostWrite,
  onMode: hostStatus,
  onReady,
  relayConfig,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
});
globalThis.dispatch = (id, data) => {
  if (id > 0) pending.get(id)?.(data);
  else if (data) controller.read(data);
  const time = Date.now();
  for (const [key, timer] of timers) {
    if (timer.deadline > time) continue;
    timers.delete(key);
    timer.fn();
  }
};
