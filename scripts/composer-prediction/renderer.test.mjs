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
      'window.instance=(' + installPrediction.toString() + ')(bus,server,' + JSON.stringify(fallback) + ',' + timeout + ')',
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
      window.__requestRelayPredictionConfig = (body) => { query = JSON.parse(body); };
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
    assert.deepEqual(await methods(), ['thread/read', 'thread/sample']);
    assert.equal(await hint(), '继续');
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
  assert.deepEqual(errors, []);
});
