import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, installPrediction } from './renderer.mjs';
import { relayConfig } from './config.mjs';

const expression = '(' + attach.toString() + ')(' + installPrediction.toString() + ')';

// Chromium's private, NUL-delimited CDP pipe. Nothing listens on a TCP port.
export function connect(child, onReady = () => {}) {
  const [, , , writer, reader] = child.stdio;
  const pending = new Map();
  const pages = new Map();
  let next = 0,
    buffer = '',
    closed = false;
  function send(method, params = {}, sessionId) {
    if (closed) return Promise.reject(new Error('桌面连接已关闭'));
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('桌面连接超时'));
      }, 10000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        if (message?.error || !message) reject(new Error('桌面接口不可用'));
        else resolve(message.result);
      });
      writer.write(JSON.stringify({ method, params, sessionId, id }) + '\0');
    });
  }
  function close() {
    closed = true;
    for (const finish of pending.values()) finish(null);
    pending.clear();
    for (const page of pages.values()) page.lookup?.abort();
    pages.clear();
  }
  child.once('exit', close);
  writer.once('error', close);
  reader.once('error', close);
  async function install(page) {
    const generation = ++page.generation;
    for (let i = 0; i < 35; i++) {
      if (pages.get(page.id) !== page || generation !== page.generation) return;
      try {
        const result = await send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true },
          page.session,
        );
        if (result.result?.value === 'ready') {
          if (generation === page.generation) onReady(send, page.session);
          return;
        }
      } catch {
        /* Navigation can discard the renderer during startup. */
      }
      await sleep(800, undefined, { ref: false });
    }
    console.error('未找到兼容的 Codex 输入框接口。已跳过此窗口。');
  }
  async function open(info) {
    if (
      info?.type !== 'page' ||
      !/^app:\/\/-\/index\.html(?:[?#]|$)/.test(info.url) ||
      pages.has(info.targetId)
    )
      return;
    const page = { id: info.targetId, generation: 0 };
    pages.set(page.id, page);
    try {
      page.session = (
        await send('Target.attachToTarget', { targetId: page.id, flatten: true })
      ).sessionId;
      await send('Page.enable', {}, page.session);
      await send('Runtime.enable', {}, page.session);
      await send('Runtime.addBinding', { name: '__requestRelayPredictionConfig' }, page.session);
      await install(page);
    } catch {
      pages.delete(page.id);
    }
  }
  async function deliver(page, params) {
    if (params.payload.length > 1024) return;
    const lookup = new AbortController();
    try {
      const query = JSON.parse(params.payload);
      if (!/^[0-9a-f-]{36}$/i.test(query.id)) return;
      page.lookup?.abort();
      page.lookup = lookup;
      const config = await relayConfig(query, process.env, lookup.signal);
      if (lookup.signal.aborted) return;
      if (page.context !== params.executionContextId || !pages.has(page.id)) return;
      const args = JSON.stringify([query.id, config]);
      await send(
        'Runtime.evaluate',
        {
          contextId: page.context,
          expression: 'window.__relayComposerPrediction?.configure(...' + args + ')',
        },
        page.session,
      );
    } catch {
      /* A closed window or a navigation discards the pending lookup. */
    } finally {
      if (page.lookup === lookup) page.lookup = null;
    }
  }
  function receive(m) {
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
      return;
    }
    if (m.method === 'Target.targetCreated' || m.method === 'Target.targetInfoChanged')
      void open(m.params.targetInfo);
    if (m.method === 'Target.targetDestroyed') {
      pages.get(m.params.targetId)?.lookup?.abort();
      pages.delete(m.params.targetId);
    }
    if (!m.sessionId) return;
    const page = [...pages.values()].find((p) => p.session === m.sessionId);
    if (!page) return;
    if (m.method === 'Runtime.executionContextCreated') {
      const c = m.params.context;
      if (c.origin === 'app://-' && c.auxData?.isDefault && c.auxData.frameId === page.id)
        page.context = c.id;
    }
    if (m.method === 'Runtime.executionContextsCleared') {
      page.context = undefined;
      page.lookup?.abort();
    }
    if (
      m.method === 'Runtime.bindingCalled' &&
      m.params.name === '__requestRelayPredictionConfig' &&
      page.context &&
      m.params.executionContextId === page.context
    )
      void deliver(page, m.params);
    if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) void install(page);
  }
  reader.setEncoding('utf8').on('data', (chunk) => {
    const frames = (buffer + chunk).split('\0');
    buffer = frames.pop();
    for (const frame of frames) if (frame) receive(JSON.parse(frame));
  });
  send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'page' }] }).catch(() => {
    if (!closed) console.error('无法连接本次启动的桌面，请完全退出后重试。');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = [
    '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '/Applications/Codex.app/Contents/MacOS/Codex',
  ].find(existsSync);
  if (!app) {
    console.error('请先在「应用程序」目录安装 Codex 桌面版。');
    process.exit(1);
  }
  console.log('启动 Codex 输入预测。每轮预测将额外调用一次当前自定义供应商，请保留此终端窗口。');
  let ready = false;
  // Electron checks its single-instance lock before the desktop reads CODEX_HOME.
  const args = ['--remote-debugging-pipe'];
  const userData = process.env.CODEX_ELECTRON_USER_DATA_PATH;
  if (userData) args.push('--user-data-dir=' + userData);
  const child = spawn(app, args, {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  child.once('error', () => {
    console.error('无法启动桌面。');
    process.exitCode = 1;
  });
  child.once('exit', () => {
    if (!ready) {
      console.error(
        '未连接。若 Codex 桌面已运行，请先保存工作并按 ⌘Q 完全退出，再用本启动器打开。',
      );
      process.exitCode = 1;
    }
  });
  connect(child, () => {
    ready = true;
    console.log('输入预测已连接。Tab 填入草稿，Esc 忽略，⌘⌥P 切换此窗口的预测。');
  });
}
