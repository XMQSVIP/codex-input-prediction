import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { fallback } from './config.mjs';
import { installPrediction } from './renderer.mjs';

test('local composer predictions', async (t) => {
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Provide a secure context for crypto.randomUUID without using a network service.
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<body/>' }));
  await page.goto('https://prediction.test/');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(
    '<div data-response-update-host="local" data-response-update-thread="A" data-response-update-turn="1">reply</div>' +
      '<div hidden data-response-update-host="local" data-response-update-thread="B" data-response-update-turn="2">hidden</div>' +
      '<div data-composer-placement="thread" data-codex-composer-root><div data-above-composer-conversation-id="A"></div>' +
      '<div data-codex-composer="true" contenteditable="true"><p data-empty-paragraph="true" data-placeholder="ask"><br></p></div></div>',
  );
  await page.evaluate(() => {
    window.handlers = {};
    window.calls = [];
    window.bus = {
      subscribe(type, cb) {
        handlers[type] = cb;
        return () => delete handlers[type];
      },
    };
    window.server = {
      replayState(includeInput) {
        if (includeInput !== false) throw Error('unexpected replay');
        handlers['codex-app-server-initialized']({
          hostId: 'local',
          appServerVersion: '0.180.0-alpha.5.1',
        });
      },
      request({ request }) {
        calls.push(request);
      },
    };
    window.editor = document.querySelector('[contenteditable]');
    window.complete = (id, hostId = 'local', threadId = 'A', status = 'completed') => {
      handlers['mcp-notification']({
        hostId,
        method: 'turn/completed',
        params: { threadId, turn: { id, status } },
      });
    };
    window.respond = (result, id = calls.at(-1).id) =>
      handlers['mcp-response']({ hostId: 'local', message: { id, result } });
    window.metadata = (provider = 'custom') =>
      respond({ thread: { id: 'A', modelProvider: provider, status: { type: 'idle' } } });
    window.suggest = (text = '继续检查', turn = '1', id) =>
      respond({ sourceTurnId: turn, text: JSON.stringify({ suggestion: text }) }, id);
    editor.focus();
  });
  async function init(timeout = 30000) {
    await page.evaluate(
      'window.instance=(' +
        installPrediction.toString() +
        ')(bus,server,' +
        JSON.stringify(fallback) +
        ',' +
        timeout +
        ')',
    );
  }
  async function reset() {
    await page.evaluate(() => {
      instance.dispose();
      calls.length = 0;
      editor.innerHTML = '<p data-empty-paragraph="true" data-placeholder="ask"><br></p>';
      editor.focus();
    });
  }
  async function begin() {
    await page.evaluate(() => complete('1'));
    await page.waitForFunction(() => calls.at(-1)?.method === 'thread/read', null, {
      timeout: 3000,
    });
  }
  const hint = () => page.evaluate(() => editor.dataset.relaySuggestion);
  const methods = () => page.evaluate(() => calls.map((x) => x.method));
  await t.test('only visible local completed turns with a provider', async () => {
    await init();
    await page.evaluate(() => {
      complete('remote', 'cloud');
      complete('2', 'local', 'B');
      complete('bad', 'local', 'A', 'failed');
      complete('1');
      complete('1');
    });
    await page.waitForFunction(() => calls.length > 0, null, { timeout: 3000 });
    await page.evaluate(() => metadata(''));
    assert.deepEqual(await methods(), ['thread/read']);
    await reset();
  });
  await t.test('built-in openai samples once even without a matching relay config', async () => {
    await init();
    await begin();
    const params = await page.evaluate(() => {
      let query;
      window.__requestRelayPredictionConfig = (body) => {
        query = JSON.parse(body);
      };
      metadata('openai');
      instance.configure(query.id, null);
      delete window.__requestRelayPredictionConfig;
      complete('1');
      const params = calls.at(-1).params;
      suggest('继续');
      return { query, params };
    });
    assert.equal(params.query.provider, 'openai');
    assert.equal(params.params.prompt, fallback.prompt);
    assert.equal(params.params.effort, 'high');
    assert.equal(params.params.interruptOnCancel, true);
    assert.deepEqual(await methods(), ['thread/read', 'thread/sample']);
    assert.equal(await hint(), '继续');
    await reset();
  });
  await t.test('local app-server versions gate sampling, cancellation and model overrides', async () => {
    for (const [version, sample, interrupt, model] of [
      ['0.164.0-alpha.9', false, false, false],
      ['0.164.0-alpha.11', true, false, false],
      ['0.167.0-alpha.0', true, false, false],
      ['0.167.0-alpha.1', true, true, false],
      ['0.167.0', true, true, false],
      ['0.173.0-alpha.3', true, true, false],
      ['0.173.0-alpha.4', true, true, true],
      ['0.173.0-alpha.10.1+local', true, true, true],
      ['1.0.0', true, true, true],
      ['unknown', true, false, false],
      [null, true, false, false],
    ]) {
      await init();
      await begin();
      const result = await page.evaluate((version) => {
        const change = handlers['codex-app-server-connection-changed'];
        change({ hostId: 'local', state: 'connected', appServerVersion: version });
        change({ hostId: 'remote', state: 'connected', appServerVersion: '9.0.0' });
        window.__requestRelayPredictionConfig = (body) => {
          instance.configure(JSON.parse(body).id, {
            enabled: true, prompt: 'predict', model: 'override', effort: 'high',
          });
        };
        metadata();
        delete window.__requestRelayPredictionConfig;
        return calls.at(-1);
      }, version);
      assert.equal(result.method, sample ? 'thread/sample' : 'thread/read', String(version));
      assert.equal(result.params.interruptOnCancel, interrupt ? true : undefined);
      assert.equal(result.params.model, model ? 'override' : undefined);
      if (sample) {
        assert.equal(result.params.effort, 'high');
        await page.keyboard.press('Escape');
        assert.deepEqual(await methods(), ['thread/read', 'thread/sample', 'thread/sample/cancel']);
        assert.equal(await page.evaluate(() => calls.at(-1).params.requestId), result.id);
      }
      await reset();
    }
  });
  await t.test('disconnect drops a pending sample without sending its ID to a new server', async () => {
    await init();
    await begin();
    await page.evaluate(() => {
      metadata();
      const id = calls.at(-1).id;
      handlers['codex-app-server-connection-changed']({ hostId: 'local', state: 'disconnected' });
      handlers['codex-app-server-initialized']({ hostId: 'local', appServerVersion: '0.180.0' });
      suggest('迟到', '1', id);
    });
    assert.deepEqual(await methods(), ['thread/read', 'thread/sample']);
    assert.equal(await hint(), undefined);
    await reset();
  });
  await t.test('Tab only inserts plain text, no submit or duplicate sampling', async () => {
    await init();
    await begin();
    await page.evaluate(() => {
      metadata();
      complete('1');
      suggest('<b>检查</b>');
    });
    assert.equal(await hint(), '<b>检查</b>');
    assert.equal(await page.evaluate(() => editor.textContent), '');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => editor.textContent), '<b>检查</b>');
    assert.equal(await page.evaluate(() => editor.querySelector('b')), null);
    assert.deepEqual(await methods(), ['thread/read', 'thread/sample']);
    assert.equal(await hint(), undefined);
    await reset();
  });
  await t.test(
    'Escape, manual input, IME, navigation and timeout discard late results',
    async () => {
      for (const action of ['escape', 'typing', 'ime', 'switch', 'timeout']) {
        await init(action === 'timeout' ? 350 : 30000);
        await begin();
        const id = await page.evaluate(() => {
          metadata();
          return calls.at(-1).id;
        });
        if (action === 'escape') await page.keyboard.press('Escape');
        if (action === 'typing') await page.keyboard.insertText('草稿');
        if (action === 'ime')
          await page.evaluate(() =>
            editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
          );
        if (action === 'switch')
          await page.evaluate(
            () => (editor.previousElementSibling.dataset.aboveComposerConversationId = 'B'),
          );
        await page.waitForFunction(() => calls.at(-1).method === 'thread/sample/cancel', null, {
          timeout: 2000,
        });
        assert.equal(await page.evaluate(() => calls.at(-1).params.requestId), id);
        await page.evaluate((id) => suggest('迟到', '1', id), id);
        assert.equal(await hint(), undefined);
        if (action === 'typing')
          assert.equal(await page.evaluate(() => editor.textContent), '草稿');
        await page.evaluate(
          () => (editor.previousElementSibling.dataset.aboveComposerConversationId = 'A'),
        );
        await reset();
      }
    },
  );
  await t.test('toggle, existing drafts, and malformed results do not insert text', async () => {
    await init();
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { metaKey: true, altKey: true, code: 'KeyP' }),
      );
      complete('off');
    });
    await page.keyboard.insertText('保留');
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { metaKey: true, altKey: true, code: 'KeyP' }),
      );
      complete('draft');
    });
    assert.equal(await page.evaluate(() => editor.textContent), '保留');
    assert.deepEqual(await methods(), []);
    await reset();
    for (const invalid of ['wrongTurn', 'badJson', 'command']) {
      await init();
      await begin();
      await page.evaluate((kind) => {
        metadata();
        if (kind === 'wrongTurn') suggest('不匹配', '0');
        if (kind === 'badJson') respond({ sourceTurnId: '1', text: 'not json' });
        if (kind === 'command') suggest('/send');
      }, invalid);
      assert.equal(await hint(), undefined);
      await reset();
    }
    assert.deepEqual(await page.evaluate(() => Object.keys(handlers)), []);
  });
  await t.test(
    'relay settings apply to one turn, skip disabled predictions and ignore late callbacks',
    async () => {
      for (const kind of ['valid', 'disabled', 'zero', 'fallback', 'stale']) {
        await init();
        await begin();
        const result = await page.evaluate((kind) => {
          let lookup;
          window.__requestRelayPredictionConfig = (body) => {
            lookup = JSON.parse(body);
          };
          respond({
            thread: {
              id: 'A',
              modelProvider: 'OpenAI',
              model: 'current',
              status: { type: 'idle' },
            },
          });
          if (kind === 'stale')
            editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true }));
          const settings = {
            enabled: kind !== 'disabled',
            model: 'chosen',
            effort: 'high',
            prompt: 'dynamic test',
            rate: kind === 'zero' ? 0 : 1,
          };
          instance.configure(lookup.id, kind === 'fallback' ? null : settings);
          instance.configure(lookup.id, settings);
          delete window.__requestRelayPredictionConfig;
          return { lookup, methods: calls.map((x) => x.method), params: calls.at(-1).params };
        }, kind);
        assert.equal(result.lookup.model, 'current');
        assert.equal(result.lookup.provider, 'OpenAI');
        if (kind === 'valid') {
          assert.deepEqual(result.methods, ['thread/read', 'thread/sample']);
          assert.equal(result.params.effort, 'high');
          assert.equal(result.params.model, 'chosen');
          assert.equal(result.params.prompt, 'dynamic test');
          await page.evaluate(() => suggest('字'.repeat(230)));
          assert.equal((await hint()).length, 230);
        } else if (kind === 'fallback') {
          assert.deepEqual(result.methods, ['thread/read', 'thread/sample']);
          assert.equal(result.params.model, undefined);
          assert.equal(result.params.prompt, fallback.prompt);
          assert.match(result.params.prompt, /at most 240 characters/);
          assert.equal(result.params.effort, 'high');
        } else assert.deepEqual(result.methods, ['thread/read']);
        await reset();
      }
    },
  );
  async function waitForRead() {
    await page.waitForFunction(() => calls.at(-1)?.method === 'thread/read', null, {
      timeout: 3000,
    });
  }
  async function nextFocus() {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  }
  await t.test(
    'a background completion uses catch_up only on return, then deduplicates focus events',
    async () => {
      await page.evaluate(() =>
        Object.defineProperty(document, 'hasFocus', {
          configurable: true,
          value: () => false,
        }),
      );
      await init();
      await page.evaluate(() => complete('1'));
      await page.waitForTimeout(550);
      assert.deepEqual(await methods(), []);
      await page.evaluate(() => {
        delete document.hasFocus;
      });
      await nextFocus();
      await nextFocus();
      await waitForRead();
      const details = await page.evaluate(() => {
        let query;
        window.__requestRelayPredictionConfig = (payload) => {
          query = JSON.parse(payload);
        };
        metadata('my-relay');
        const check = calls.at(-1);
        respond({ data: [{ id: '1', status: 'completed' }] });
        instance.configure(query.id, {
          enabled: true,
          rate: 0,
          catchUpRate: 1,
          prompt: 'on return',
        });
        delete window.__requestRelayPredictionConfig;
        suggest('下一步');
        return { check, query, sample: calls.at(-1) };
      });
      assert.equal(details.check.method, 'thread/turns/list');
      assert.equal(details.check.params.limit, 1);
      assert.equal(details.check.params.sortDirection, 'desc');
      assert.equal(details.query.provider, 'my-relay');
      assert.equal(details.sample.params.expectedTurnId, '1');
      assert.equal(details.sample.params.interruptOnCancel, true);
      assert.equal(details.sample.params.responsesapiClientMetadata.prediction_trigger, 'catch_up');
      assert.equal(await hint(), '下一步');
      await page.keyboard.press('Escape');
      await nextFocus();
      await page.waitForTimeout(550);
      assert.deepEqual(await methods(), ['thread/read', 'thread/turns/list', 'thread/sample']);
      assert.equal(await hint(), undefined);
      await reset();
    },
  );

  await t.test('a conversation switch checks only the newly visible thread', async () => {
    await page.evaluate(() => {
      editor.previousElementSibling.dataset.aboveComposerConversationId = 'B';
    });
    await init();
    await page.evaluate(() => complete('1'));
    await page.waitForTimeout(500);
    assert.deepEqual(await methods(), []);
    await page.evaluate(() => {
      editor.previousElementSibling.dataset.aboveComposerConversationId = 'A';
    });
    await waitForRead();
    const trigger = await page.evaluate(() => {
      metadata();
      const random = Math.random;
      Math.random = () => 0.49;
      try {
        respond({ data: [{ id: '1', status: 'completed' }] });
      } finally {
        Math.random = random;
      }
      suggest('继续');
      return calls.at(-1).params.responsesapiClientMetadata.prediction_trigger;
    });
    assert.equal(trigger, 'catch_up');
    assert.equal(await hint(), '继续');
    await reset();
  });

  await t.test(
    'catch-up sampling uses the configured rate once, including zero and the fallback boundary',
    async () => {
      for (const kind of ['zero', 'miss', 'disabled']) {
        await init();
        await waitForRead();
        await page.evaluate((kind) => {
          metadata();
          let query;
          window.__requestRelayPredictionConfig = (body) => {
            query = JSON.parse(body);
          };
          respond({ data: [{ id: '1', status: 'completed' }] });
          const random = Math.random;
          Math.random = () => 0.5;
          try {
            instance.configure(
              query.id,
              kind === 'miss'
                ? null
                : {
                    enabled: kind !== 'disabled',
                    rate: 1,
                    catchUpRate: kind === 'zero' ? 0 : 1,
                    prompt: 'test',
                  },
            );
          } finally {
            Math.random = random;
            delete window.__requestRelayPredictionConfig;
          }
        }, kind);
        await nextFocus();
        await page.waitForTimeout(540);
        assert.deepEqual(await methods(), ['thread/read', 'thread/turns/list'], kind);
        await reset();
      }
    },
  );

  await t.test(
    'returning with a draft or an active turn does not generate a suggestion',
    async () => {
      await init();
      await page.keyboard.insertText('先保留我的草稿');
      await nextFocus();
      await page.waitForTimeout(550);
      assert.equal(await page.evaluate(() => editor.textContent), '先保留我的草稿');
      assert.deepEqual(await methods(), []);
      await reset();
      await init();
      await waitForRead();
      await page.evaluate(() =>
        respond({ thread: { id: 'A', modelProvider: 'custom', status: { type: 'active' } } }),
      );
      assert.deepEqual(await methods(), ['thread/read']);
      await reset();
    },
  );

  await t.test(
    'restoring a hidden page honors the relay catch-up rate independently of live',
    async () => {
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      });
      await init();
      await page.evaluate(() => complete('1'));
      await page.waitForTimeout(510);
      assert.deepEqual(await methods(), []);
      await page.evaluate(() => {
        delete document.visibilityState;
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitForRead();
      await page.evaluate(() => {
        let query;
        window.__requestRelayPredictionConfig = (body) => {
          query = JSON.parse(body);
        };
        metadata();
        respond({ data: [{ id: '1', status: 'completed' }] });
        instance.configure(query.id, { enabled: true, rate: 0, catchUpRate: 1, prompt: 'test' });
        delete window.__requestRelayPredictionConfig;
        suggest('已恢复');
      });
      assert.equal(await hint(), '已恢复');
      await reset();
    },
  );

  await t.test('rejects stale, failed, in-progress, automation and compaction turns', async () => {
    for (const turn of [
      { id: 'new', status: 'completed' },
      { id: '1', status: 'failed' },
      { id: '1', status: 'inProgress' },
      { id: '1', status: 'completed', turnTrigger: 'automation_cron_run' },
      { id: '1', status: 'completed', items: [{ type: 'contextCompaction' }] },
    ]) {
      await init();
      await waitForRead();
      await page.evaluate((turn) => {
        metadata();
        respond({ data: [turn] });
      }, turn);
      assert.deepEqual(await methods(), ['thread/read', 'thread/turns/list']);
      await reset();
    }
  });

  await t.test(
    'a new turn during catch-up cancels the check and still samples live on completion',
    async () => {
      await init();
      await waitForRead();
      await page.evaluate(() => {
        metadata();
        const old = calls.at(-1).id;
        handlers['mcp-notification']({
          hostId: 'local',
          method: 'turn/started',
          params: { threadId: 'A', turn: { id: '2' } },
        });
        respond({ data: [{ id: '1', status: 'completed' }] }, old);
        document.querySelector('[data-response-update-thread="A"]').dataset.responseUpdateTurn =
          '2';
        complete('2');
      });
      await waitForRead();
      const sample = await page.evaluate(() => {
        metadata();
        suggest('验证', '2');
        return calls.at(-1);
      });
      assert.equal(sample.params.responsesapiClientMetadata.prediction_trigger, 'live');
      assert.equal(sample.params.expectedTurnId, '2');
      assert.deepEqual(await methods(), [
        'thread/read',
        'thread/turns/list',
        'thread/read',
        'thread/sample',
      ]);
      await page.evaluate(() => {
        document.querySelector('[data-response-update-thread="A"]').dataset.responseUpdateTurn =
          '1';
      });
      await reset();
    },
  );
  assert.deepEqual(errors, []);
});
