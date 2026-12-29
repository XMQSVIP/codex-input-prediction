/** Sent as a self-contained function to the local Codex renderer. */
export async function attach(install, fallback) {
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
    if (!window.__relayComposerPrediction)
      window.__relayComposerPrediction = install(bus, server, fallback);
    return 'ready';
  }
  return 'waiting';
}

export function installPrediction(bus, server, fallback, timeoutMs = 30000) {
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
  // A decision (including a sampling miss) belongs to the latest turn, not
  // to a focus event. Never persist suggestions or conversation identifiers.
  const decided = new Map();
  const lifetime = new AbortController();
  function listen(event, fn) {
    window.addEventListener(event, fn, { capture: true, signal: lifetime.signal });
  }
  function conversation(editor) {
    return editor
      .closest('[data-codex-composer-root]')
      ?.querySelector('[data-above-composer-conversation-id]')?.dataset.aboveComposerConversationId;
  }
  function composer(threadId) {
    const editors = [
      ...document.querySelectorAll(
        '[data-composer-placement="thread"] [data-codex-composer="true"][contenteditable="true"]',
      ),
    ];
    return editors.find((editor) => {
      const id = conversation(editor);
      return id && (!threadId || id === threadId) && editor.getClientRects().length;
    });
  }
  function latestReply(threadId) {
    const replies = document.querySelectorAll(
      '[data-response-update-host="local"][data-response-update-turn]',
    );
    return [...replies].findLast(
      (item) => item.dataset.responseUpdateThread === threadId && item.getClientRects().length,
    )?.dataset.responseUpdateTurn;
  }
  function current(job) {
    return eligible(job) && latestReply(job.threadId) === job.turnId;
  }
  function completed(turn) {
    const trigger = turn?.params?.turnTrigger ?? turn?.turnTrigger ?? '';
    const last = turn?.items?.findLast(
      (item) => item.type === 'agentMessage' || item.type === 'contextCompaction',
    );
    return (
      turn?.status === 'completed' &&
      !turn.automationKind &&
      !/^automation_(heartbeat|cron)_/.test(trigger) &&
      last?.type !== 'contextCompaction'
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
  // Feature floors in the desktop app are app-server versions, not desktop
  // build numbers. Local dev builds can include a fourth alpha component.
  let version;
  function updateVersion({ hostId, state, appServerVersion }) {
    if (hostId !== 'local') return;
    if (state != null && state !== 'connected') {
      version = undefined;
      // Never send an old request ID to a replacement connection.
      if (active) active.pending = null;
      clear();
      return;
    }
    const match = typeof appServerVersion === 'string' &&
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*)(?:\.\d+)*)?(?:\+[\w.-]+)?$/.exec(appServerVersion);
    version = match || undefined;
  }
  function supports(minor, alpha) {
    if (!version) return false;
    const [, major, minorVersion, patch, stage, revision] = version;
    if (+major > 0) return true;
    if (+minorVersion !== minor) return +minorVersion > minor;
    return +patch > 0 || stage !== 'alpha' || +revision >= alpha;
  }
  function clear() {
    const job = active;
    if (!job) return;
    active = undefined;
    clearTimeout(job.timer);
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
    if (!current(job) || !document.hasFocus()) return clear();
    decided.set(job.threadId, job.turnId);
    config ??= fallback;
    // Without a version snapshot keep basic sampling, omitting optional fields.
    if (config.enabled === false || (version && !supports(164, 11))) return clear();
    const rate = (job.trigger === 'live' ? config.rate : config.catchUpRate) ?? 1;
    if (rate < 1 && Math.random() >= rate) return clear();
    request(job, 'thread/sample', {
      threadId: job.threadId,
      expectedTurnId: job.turnId,
      prompt: config.prompt,
      ...(config.model && supports(173, 4) ? { model: config.model } : {}),
      ...(supports(167, 1) ? { interruptOnCancel: true } : {}),
      ...(config?.effort ? { effort: config.effort } : {}),
      disableMcp: true,
      threadSource: 'composer_predictions',
      turnTrigger: 'composer_predictions',
      responsesapiClientMetadata: {
        prediction_source_thread_id: job.threadId,
        prediction_source_turn_id: job.turnId,
        prediction_trigger: job.trigger,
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
    if (!result || !current(job)) return clear();
    if (method === 'thread/read') {
      const thread = result.thread;
      if (
        thread?.id !== job.threadId ||
        thread.ephemeral ||
        thread.parentThreadId ||
        thread.collaborationMode?.mode === 'plan' ||
        thread.threadSource?.startsWith('automation_') ||
        typeof thread.modelProvider !== 'string' ||
        !thread.modelProvider.trim() ||
        thread.status?.type !== 'idle'
      )
        return clear();
      job.provider = thread.modelProvider;
      job.model = thread.model;
      if (job.trigger === 'catch_up') {
        // The last visible reply may be stale or a partial render. Ask for
        // just the latest local turn; never scan or predict a backlog.
        request(job, 'thread/turns/list', {
          threadId: job.threadId,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'summary',
          deferImages: true,
        });
        return;
      }
    }
    if (method === 'thread/turns/list') {
      const turn = result.data?.[0];
      if (turn?.id !== job.turnId || !completed(turn)) return clear();
    }
    if (method === 'thread/read' || method === 'thread/turns/list') {
      if (!document.hasFocus()) return clear();
      job.pending = 'config';
      const id = (job.id = crypto.randomUUID());
      if (!window.__requestRelayPredictionConfig) return configure(id, null);
      job.timer = setTimeout(() => configure(id, null), 6000);
      try {
        window.__requestRelayPredictionConfig(
          JSON.stringify({
            id,
            threadId: job.threadId,
            provider: job.provider,
            model: job.model,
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
      [...suggestion].length > 240 ||
      /[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/.test(suggestion) ||
      suggestion.trim().startsWith('/')
    )
      return clear();
    job.text = suggestion.trim();
    job.editor.dataset.relaySuggestion = job.text;
  }
  function schedule(threadId, turnId, trigger) {
    if (!enabled || !turnId || !document.hasFocus() || decided.get(threadId) === turnId) return;
    const editor = composer(threadId);
    if (!editor) return;
    if (active?.threadId === threadId && active.turnId === turnId && active.editor === editor) {
      // The UI can render the final reply just before its notification.
      if (trigger === 'live') active.trigger = 'live';
      return;
    }
    const job = { editor, threadId, turnId, trigger };
    if (!eligible(job)) return;
    clear();
    active = job;
    job.timer = setTimeout(() => {
      if (!current(job) || !document.hasFocus()) return clear();
      request(job, 'thread/read', { threadId, includeTurns: false });
    }, 450);
  }
  function notification({ hostId, method, params }) {
    if (hostId !== 'local' || !params?.threadId) return;
    const { threadId, turn } = params;
    if (method === 'turn/started') {
      if (active?.threadId === threadId) clear();
      return;
    }
    if (
      method === 'thread/status/changed' &&
      params.status?.type === 'idle' &&
      composer(threadId)
    ) {
      revisit();
      return;
    }
    if (method !== 'turn/completed' || !turn?.id || decided.get(threadId) === turn.id) return;
    if (!completed(turn) || !enabled) {
      decided.set(threadId, turn.id);
      if (active?.threadId === threadId) clear();
      return;
    }
    schedule(threadId, turn.id, 'live');
  }

  // Recheck when the foreground composer changes, including delayed mounting
  // of its response after navigation. Do not retry on ordinary editor updates.
  let frame, lastEditor, lastThread, lastTurn;
  function inspect() {
    frame = undefined;
    const editor = composer();
    const id = editor && conversation(editor);
    const turn = id && latestReply(id);
    if (editor === lastEditor && id === lastThread && turn === lastTurn) return;
    lastEditor = editor;
    lastThread = id;
    lastTurn = turn;
    if (active?.text && (turn !== active.turnId || id !== active.threadId)) clear();
    if (turn && (!active || active.threadId !== id || active.trigger !== 'live')) {
      schedule(id, turn, 'catch_up');
    }
  }
  function revisit() {
    lastEditor = undefined;
    if (frame == null) frame = requestAnimationFrame(inspect);
  }
  const observer = new MutationObserver((records) => {
    if (active && !eligible(active)) clear();
    if (!enabled || !document.hasFocus() || frame != null) return;
    // Streaming changes many unrelated nodes. Only check navigation or
    // response mounts, and coalesce those checks into one per frame.
    const selector =
      '[data-above-composer-conversation-id], [data-codex-composer], [data-response-update-turn]';
    if (
      records.some(
        (record) =>
          record.type === 'attributes' ||
          [...record.addedNodes].some(
            (node) =>
              node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)),
          ),
      )
    ) {
      frame = requestAnimationFrame(inspect);
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'data-above-composer-conversation-id',
      'data-response-update-turn',
      'data-response-update-thread',
      'data-empty-paragraph',
      'contenteditable',
      'hidden',
    ],
  });
  listen('focus', (event) => {
    if (event.target === window) revisit();
  });
  listen('blur', (event) => {
    if (event.target === window && active && !active.text && active.pending !== 'thread/sample')
      clear();
  });
  revisit();
  const off = [
    bus.subscribe('mcp-notification', notification),
    bus.subscribe('mcp-response', response),
  ];
  for (const type of ['codex-app-server-initialized', 'codex-app-server-connection-changed']) {
    off.push(bus.subscribe(type, updateVersion));
  }
  // The launcher may attach after initialization. Replay only connection
  // state once per window, never initialize a new client or probe a model.
  try {
    const replay = server.replayState?.(false);
    replay?.[Symbol.dispose]?.();
    if (replay instanceof Promise) void replay.catch(() => {});
  } catch {
    // Older desktops may lack state replay. Future local events still apply.
  }
  function editing(event) {
    if (active?.editor.contains(event.target)) {
      decided.set(active.threadId, active.turnId);
      clear();
    }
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
    else revisit();
  });
  listen('keydown', (e) => {
    if (e.metaKey !== e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'KeyP' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      enabled = !enabled;
      clear();
      announce(enabled ? '输入预测已开启' : '输入预测已关闭');
      return;
    }
    if (!active || !active.editor.contains(e.target) || e.isComposing || composing) return;
    if (e.key === 'Escape') {
      decided.set(active.threadId, active.turnId);
      clear();
      return;
    }
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !active.text) return;
    const { editor, text } = active;
    if (
      !current(active) ||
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
    observer.disconnect();
    cancelAnimationFrame(frame);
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
