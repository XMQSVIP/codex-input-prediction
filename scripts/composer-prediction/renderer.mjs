/** Sent as a self-contained function to the local Codex renderer. */
export async function attach(install) {
  if (location.origin !== 'app://-' || window !== top || !window.electronBridge) return 'skip';
  if (window.__relayComposerPrediction) return 'ready';
  // Look up already loaded services by their interface, never by a hashed chunk name.
  for (const script of [...document.scripts].reverse()) {
    if (script.type !== 'module' || !/^app:\/\/-\/assets\/[\w.-]+\.js$/.test(script.src)) continue;
    const runtime = (await import(script.src)).__webpack_require__;
    if (!runtime?.c || !runtime.m) continue;
    const modules = Object.values(runtime.c);
    const server = modules.find((m) => Object.hasOwn(m.exports ?? {}, 'appServices'))?.exports
      .appServices?.appServer;
    if (!server) return 'waiting';
    const busModule = Object.keys(runtime.c).find((key) => {
      const source = String(runtime.m[key]);
      return source.includes('interceptHostMessages') && source.includes('mcp-request-delivery');
    });
    const bus = Object.values(runtime.c[busModule]?.exports ?? {}).find(
      (x) => x?.subscribe && x?.handlers,
    );
    if (!bus?.handlers['mcp-notification'] || !bus.handlers['mcp-response']) return 'waiting';
    if (!window.__relayComposerPrediction) window.__relayComposerPrediction = install(bus, server);
    return 'ready';
  }
  return 'waiting';
}

export function installPrediction(bus, server, timeoutMs = 30000) {
  const prompt =
    'Predict one short, natural message that the user is likely to type next, in their language and voice. Use only the conversation as context. Do not answer, call tools, or invent consent to actions. If uncertain, use null. Return only JSON {"suggestion":"..."} or {"suggestion":null}.';
  const style = document.createElement('style');
  style.textContent = [
    '[data-relay-suggestion] > p::before {visibility:hidden!important}',
    '[data-relay-suggestion]::before {content:attr(data-relay-suggestion);position:absolute;inset:0 3.2em auto 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.52;pointer-events:none;user-select:none}',
    '[data-relay-suggestion]::after {content:"Tab";position:absolute;inset:0 0 auto auto;border:1px solid currentColor;border-radius:5px;padding:0 .45em;opacity:.55;font-size:.8em;line-height:1.4;pointer-events:none}',
  ].join('\n');
  document.head.append(style);
  let active,
    enabled = true,
    composing = false,
    noticeTimer;
  const notice = document.createElement('div');
  notice.setAttribute('role', 'status');
  notice.style.cssText =
    'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);padding:8px 14px;background:#292929;color:white;border-radius:10px;z-index:2147483646;pointer-events:none;font:13px system-ui';
  function announce(text) {
    notice.textContent = text;
    document.body.append(notice);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.remove(), 3200);
  }
  const seen = new Set();
  const lifetime = new AbortController();
  function listen(event, fn) {
    window.addEventListener(event, fn, { capture: true, signal: lifetime.signal });
  }
  function composer(threadId) {
    const editors = [
      ...document.querySelectorAll(
        '[data-composer-placement="thread"] [data-codex-composer="true"][contenteditable="true"]',
      ),
    ];
    return editors.find(
      (editor) =>
        editor.getClientRects().length &&
        editor
          .closest('[data-codex-composer-root]')
          ?.querySelector('[data-above-composer-conversation-id]')?.dataset
          .aboveComposerConversationId === threadId,
    );
  }
  function eligible(job) {
    const editor = job.editor;
    return (
      enabled &&
      !composing &&
      document.visibilityState === 'visible' &&
      editor.isConnected &&
      composer(job.threadId) === editor &&
      !editor.textContent &&
      editor.childElementCount === 1 &&
      editor.firstElementChild.matches('p[data-empty-paragraph="true"][data-placeholder]') &&
      !editor.querySelector('img, [contenteditable=false]')
    );
  }
  async function send(method, params, id = crypto.randomUUID()) {
    return server.request({
      hostId: 'local',
      request: { method, id, params },
      priority: 'background',
      source: 'background',
      timeoutMs,
    });
  }
  function clear() {
    const job = active;
    if (!job) return;
    active = undefined;
    clearTimeout(job.timer);
    job.observer.disconnect();
    job.editor.removeAttribute('data-relay-suggestion');
    if (job.pending === 'thread/sample') {
      // Request cancellation is best effort. Unconditionally ignore any late reply.
      void send('thread/sample/cancel', { requestId: job.id }).catch(() => {});
    }
  }
  function request(job, method, params) {
    job.pending = method;
    job.id = crypto.randomUUID();
    clearTimeout(job.timer);
    job.timer = setTimeout(clear, timeoutMs);
    void send(method, params, job.id).catch(() => {
      if (active === job) clear();
    });
  }
  function configure(id, config) {
    const job = active;
    if (!job || job.pending !== 'config' || id !== job.id) return;
    clearTimeout(job.timer);
    if (
      !eligible(job) ||
      !document.hasFocus() ||
      config?.enabled === false ||
      (config && Math.random() >= config.rate)
    )
      return clear();
    job.maxLength = config ? 240 : 160;
    request(job, 'thread/sample', {
      threadId: job.threadId,
      expectedTurnId: job.turnId,
      prompt: config?.prompt ?? prompt,
      ...(config?.model ? { model: config.model } : {}),
      ...(config?.effort ? { effort: config.effort } : {}),
      disableMcp: true,
      threadSource: 'composer_predictions',
      turnTrigger: 'composer_predictions',
      responsesapiClientMetadata: {
        prediction_source_thread_id: job.threadId,
        prediction_source_turn_id: job.turnId,
        prediction_trigger: 'live',
      },
    });
  }
  function response({ hostId, message }) {
    const job = active;
    if (!job?.pending || hostId !== 'local' || message?.id !== job.id) return;
    const method = job.pending;
    job.pending = null;
    clearTimeout(job.timer);
    const result = message.result;
    if (!result || !eligible(job)) return clear();
    if (method === 'thread/read') {
      const thread = result.thread;
      if (
        thread?.id !== job.threadId ||
        thread.ephemeral ||
        thread.parentThreadId ||
        !thread.modelProvider ||
        thread.modelProvider === 'openai' ||
        thread.status?.type !== 'idle'
      )
        return clear();
      job.pending = 'config';
      const id = (job.id = crypto.randomUUID());
      if (!thread.model || !window.__requestRelayPredictionConfig) return configure(id, null);
      job.timer = setTimeout(() => configure(id, null), 13500);
      try {
        window.__requestRelayPredictionConfig(
          JSON.stringify({
            id,
            threadId: job.threadId,
            provider: thread.modelProvider,
            model: thread.model,
          }),
        );
      } catch {
        configure(id, null);
      }
      return;
    }
    if (result.sourceTurnId !== job.turnId || typeof result.text !== 'string') return clear();
    let suggestion;
    try {
      suggestion = JSON.parse(result.text)?.suggestion;
    } catch {
      return clear();
    }
    if (
      typeof suggestion !== 'string' ||
      !suggestion.trim() ||
      [...suggestion].length > job.maxLength ||
      /[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/.test(suggestion) ||
      suggestion.trim().startsWith('/')
    )
      return clear();
    job.text = suggestion.trim();
    job.editor.dataset.relaySuggestion = job.text;
  }
  function notification({ hostId, method, params }) {
    if (hostId !== 'local' || !params?.threadId) return;
    const { threadId, turn } = params;
    if (method === 'turn/started' && active?.threadId === threadId) return clear();
    if (
      method !== 'turn/completed' ||
      turn?.status !== 'completed' ||
      !turn.id ||
      seen.has(turn.id)
    )
      return;
    seen.add(turn.id);
    if (seen.size > 150) seen.delete(seen.values().next().value);
    const editor = composer(threadId);
    if (!editor || !document.hasFocus()) return;
    clear();
    const job = { editor, threadId, turnId: turn.id };
    if (!eligible(job)) return;
    active = job;
    job.observer = new MutationObserver(() => {
      if (active === job && !eligible(job)) clear();
    });
    job.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-above-composer-conversation-id',
        'data-empty-paragraph',
        'contenteditable',
        'hidden',
      ],
    });
    job.timer = setTimeout(() => {
      if (!eligible(job) || !document.hasFocus()) return clear();
      const reply = [
        ...document.querySelectorAll(
          '[data-response-update-host="local"][data-response-update-turn]',
        ),
      ].findLast(
        (item) => item.dataset.responseUpdateThread === threadId && item.getClientRects().length,
      );
      if (reply?.dataset.responseUpdateTurn !== turn.id) return clear();
      request(job, 'thread/read', { threadId, includeTurns: false });
    }, 450);
  }
  const off = [
    bus.subscribe('mcp-notification', notification),
    bus.subscribe('mcp-response', response),
  ];
  function editing(event) {
    if (active?.editor.contains(event.target)) clear();
  }
  listen('beforeinput', editing);
  listen('input', editing);
  listen('compositionstart', (e) => {
    composing = true;
    editing(e);
  });
  listen('compositionend', () => {
    composing = false;
  });
  listen('visibilitychange', () => {
    if (document.hidden) clear();
  });
  listen('keydown', (e) => {
    if (e.metaKey && e.altKey && !e.shiftKey && !e.ctrlKey && e.code === 'KeyP' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      enabled = !enabled;
      clear();
      announce(enabled ? '输入预测已开启' : '输入预测已关闭');
      return;
    }
    if (!active || !active.editor.contains(e.target) || e.isComposing || composing) return;
    if (e.key === 'Escape') {
      clear();
      return;
    }
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !active.text) return;
    const { editor, text } = active;
    if (
      !eligible(active) ||
      document.activeElement !== editor ||
      !editor.contains(document.getSelection()?.anchorNode)
    )
      return clear();
    e.preventDefault();
    e.stopImmediatePropagation();
    clear();
    // Use the native edit operation so ProseMirror owns undo and draft persistence.
    document.execCommand('insertText', false, text);
  });
  function dispose() {
    clear();
    lifetime.abort();
    off.forEach((unsubscribe) => unsubscribe());
    style.remove();
    clearTimeout(noticeTimer);
    notice.remove();
    delete window.__relayComposerPrediction;
  }
  listen('pagehide', dispose);
  return { dispose, configure };
}
