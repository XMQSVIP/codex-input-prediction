import { bridge } from './bridge.mjs';
import manifest from '../../package.json' with { type: 'json' };
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, installPrediction } from './renderer.mjs';
import { fallback, relayConfig } from './config.mjs';

const expression = '(' + attach.toString() + ')(' + installPrediction.toString() + ',' + JSON.stringify(fallback) + ')';

export function connect(child, onReady = () => {}, onMode = () => {}) {
  const [, , , writer, reader] = child.stdio;
  const { read, close } = bridge({
    write: frame => writer.write(frame), expression, sleep, onReady, onMode,
    relayConfig: (query, signal) => relayConfig(query, process.env, signal),
  });
  child.once('exit', close);
  writer.once('error', close);
  reader.once('error', close);
  reader.setEncoding('utf8').on('data', read);
}

let checked = false;
async function checkRelease(report) {
  if (checked || process.env.CODEX_PREDICTION_UPDATES === '0') return;
  checked = true;
  try {
    const response = await fetch('https://api.github.com/repos/XMQSVIP/codex-input-prediction/releases/latest', {
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return;
    const tag = (await response.json()).tag_name;
    if (typeof tag !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(tag)) return;
    const parts = tag.replace(/^v/, '').split('.').map(Number);
    const current = manifest.version.split('.').map(Number);
    const index = parts.findIndex((n, i) => n !== current[i]);
    if (index >= 0 && parts[index] > current[index]) report('update');
  } catch {
    // Offline launches and repositories without releases need no notification.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gui = process.argv[2] === '--desktop';
  const app = gui ? process.argv[3] : [
    '/Applications/Codex.app/Contents/MacOS/Codex',
    '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
  ].find(existsSync);
  if (!app) {
    console.error('请先在「应用程序」目录安装 Codex 桌面版。');
    process.exit(1);
  }
  if (!gui) console.log('启动 Codex 输入预测。每轮预测将额外调用一次当前自定义供应商，请保留此终端窗口。');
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
  const notice = setTimeout(() => {
    if (gui && !ready) console.log('waiting');
  }, 35000).unref();
  connect(child, () => {
    clearTimeout(notice);
    ready = true;
    if (gui) {
      console.log('ready');
      void checkRelease(console.log);
      return;
    }
    console.log('输入预测已连接。Tab 填入草稿，Esc 忽略，⌘⌥P 切换此窗口的预测。');
  }, (mode) => {
    if (gui) console.log(mode);
  });
}
