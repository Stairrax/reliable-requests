// Cross-browser smoke check of the local stream lab; requires optional Playwright.
// Example: BROWSER_ENGINE=firefox npm run test:browser
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { startDemoServer } from '../examples/demo/server.mjs';

const engines = { chromium, firefox, webkit };
const engineName = process.env.BROWSER_ENGINE || 'chromium';
if (!Object.hasOwn(engines, engineName)) {
  throw new Error('BROWSER_ENGINE must be chromium, firefox, or webkit');
}

const { server, url } = await startDemoServer({ port: 0 });
let browser;
try {
  browser = await engines[engineName].launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(url, { waitUntil: 'load' });
  const publicExports = await page.evaluate(async () => Object.keys(await import('/index.js')));
  assert.ok(publicExports.includes('streamLocalChat'));
  assert.ok(publicExports.includes('collectText'));
  const collected = await page.evaluate(async () => {
    const { collectText } = await import('/index.js');
    return collectText({
      endpoint: 'http://127.0.0.1:11434',
      model: 'fixture',
      messages: [],
      fetchImpl: async () => new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n'),
    });
  });
  assert.equal(collected, 'hello');
  assert.ok(publicExports.includes('streamChat'));
  const iteratorSmoke = await page.evaluate(async () => {
    const { streamChat } = await import('/index.js');
    const base = { endpoint: 'http://localhost:1234', model: 'fixture', messages: [], retries: 0 };
    const types = [];
    let text = '';
    for await (const event of streamChat({ ...base,
      fetchImpl: async () => new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n'),
    })) {
      types.push(event.type);
      if (event.type === 'delta') text += event.text;
    }
    let cancelled = false;
    const body = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')); },
      cancel() { cancelled = true; },
    });
    for await (const event of streamChat({ ...base, fetchImpl: async () => new Response(body) })) {
      if (event.type === 'delta') break;
    }
    return { types, text, cancelled, locked: body.locked };
  });
  assert.deepEqual(iteratorSmoke, { types: ['attempt', 'delta', 'done'], text: 'hello', cancelled: true, locked: false });
  assert.ok(publicExports.includes('reliableRequest'));
  const relativeUrlWorks = await page.evaluate(async () => {
    const { reliableRequest } = await import('/index.js');
    const response = await reliableRequest('/index.js', { retries: 0 });
    return response.ok && (await response.text()).includes('reliableRequest');
  });
  assert.equal(relativeUrlWorks, true);
  assert.ok(publicExports.includes('createStreamMetrics'));
  assert.equal(await page.title(), 'Reliable Requests — Stream Lab');
  assert.equal(await page.locator('#liveConfig').isHidden(), true);

  // Verify live mode controls without making an external or local model call.
  await page.locator('input[name="mode"][value="live"]').check();
  assert.equal(await page.locator('#liveConfig').isVisible(), true);
  await page.locator('input[name="mode"][value="simulation"]').check();
  assert.equal(await page.locator('#liveConfig').isHidden(), true);

  // A simulated interrupted answer must be discarded before displaying a fresh one.
  await page.locator('#run').click();
  await page.waitForFunction(
    () => document.getElementById('status').textContent === 'Completed',
    null,
    { timeout: 12_000 },
  );
  const output = await page.locator('#output').textContent();
  assert.ok(output.includes('A fresh response has started.'), output);
  assert.ok(!output.includes('This reply is incomplete.'), output);
  assert.equal(await page.locator('#attempts').textContent(), '2');
  assert.equal(await page.locator('#retries').textContent(), '1');
  assert.equal(await page.locator('#resets').textContent(), '1');
  assert.ok((await page.locator('#events').textContent()).includes('Discarded partial text'));

  // Cancellation should stop the second run promptly; no extra retry may start.
  await page.locator('#run').click();
  await page.locator('#stop').click();
  await page.waitForFunction(
    () => document.getElementById('status').textContent === 'Stopped',
    null,
    { timeout: 5_000 },
  );
  assert.equal(await page.locator('#stop').isDisabled(), true);
  assert.equal(await page.locator('#run').isEnabled(), true);
  assert.equal(await page.locator('#retries').textContent(), '0');
  assert.ok((await page.locator('#events').textContent()).includes('Cancelled by user'));
  const sse = await page.evaluate(async () => {
    const { streamLocalChat } = await import('/src/local-chat.js');
    let text = '';
    const result = await streamLocalChat({
      endpoint: 'http://localhost:1234', model: 'synthetic', messages: [],
      retries: 0, onEvent(event) { if (event.type === 'delta') text += event.text; },
      fetchImpl: async () => new Response('data: {"choices":[\r\ndata: {"delta":{"content":"hello 🌍"}}\rdata: ]}\n\n' +
        'data: [DONE]\r\r'),
    });
    return { text, attempts: result.attempts };
  });
  assert.deepEqual(sse, { text: 'hello 🌍', attempts: 1 });
  let sourceCalls = 0;
  let targetCalls = 0;
  const serveDemo = server.listeners('request')[0];
  server.removeListener('request', serveDemo);
  server.on('request', (req, res) => {
    if (req.url === '/redirect-test/v1/chat/completions') {
      sourceCalls++;
      req.resume();
      res.writeHead(307, { location: '/redirect-target' }).end();
      return;
    }
    if (req.url === '/redirect-target') {
      targetCalls++;
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: [DONE]\n\n');
      return;
    }
    serveDemo(req, res);
  });
  const redirect = await page.evaluate(async () => {
    const { streamLocalChat } = await import('/src/local-chat.js');
    try {
      await streamLocalChat({
        endpoint: location.origin + '/redirect-test', model: 'synthetic', messages: [],
        retries: 2, onEvent() {},
      });
      return 'unexpected success';
    } catch (error) { return error.code; }
  });
  assert.equal(redirect, 'MODEL_REDIRECT');
  assert.equal(sourceCalls, 1);
  assert.equal(targetCalls, 0);
  await page.locator('input[name="mode"][value="live"]').check();
  await page.locator('#protocol').selectOption('openai');
  await page.locator('#endpoint').fill(url + '/completion-test');
  await page.locator('#model').fill('synthetic');
  const routeUrl = url + '/completion-test/v1/chat/completions';
  for (const [reason, expectedStatus] of [
    ['length', 'Output limit reached'],
    ['content_filter', 'Response filtered'],
    ['stop', 'Completed'],
  ]) {
    let calls = 0;
    await page.route(routeUrl, route => {
      calls++;
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'data: ' + JSON.stringify({ choices: [{
          delta: { content: 'Keep this text' }, finish_reason: reason,
        }] }) + '\n\ndata: [DONE]\n\n',
      });
    });
    await page.locator('#run').click();
    await page.waitForFunction(label =>
      document.getElementById('status').textContent === label &&
      !document.getElementById('run').disabled, expectedStatus);
    assert.equal(await page.locator('#status').getAttribute('data-kind'),
      reason === 'stop' ? 'success' : 'warning');
    assert.equal(await page.locator('#output').textContent(), 'Keep this text');
    assert.equal(await page.locator('#retries').textContent(), '0');
    assert.equal(calls, 1);
    await page.unroute(routeUrl);
  }
  assert.deepEqual(errors, []);
  console.log('PASS: simulated recovery, metrics, cancellation, and completion warnings in ' + engineName);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}

