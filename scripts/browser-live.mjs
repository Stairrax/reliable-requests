import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium, firefox, webkit } from 'playwright';
import { startDemoServer } from '../examples/demo/server.mjs';

const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER_ENGINE || 'chromium';
const protocol = process.env.MODEL_PROTOCOL || 'openai';
const model = process.env.MODEL_NAME;
const endpoint = new URL(process.env.MODEL_ENDPOINT || 'http://127.0.0.1:8080/v1');

assert.ok(Object.hasOwn(engines, engine), 'Choose chromium, firefox, or webkit');
assert.ok(['openai', 'ollama'].includes(protocol), 'Choose openai or ollama');
assert.ok(model?.trim(), 'Set MODEL_NAME to the installed model ID');
assert.equal(endpoint.protocol, 'http:');
assert.equal(endpoint.hostname, '127.0.0.1');
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
const prefix = endpoint.pathname.replace(/\/+$/, '');
const route = endpoint.origin + (protocol === 'ollama'
  ? prefix + '/api/chat'
  : (prefix.endsWith('/v1') ? prefix : prefix + '/v1') + '/chat/completions');

const { server, url } = await startDemoServer({ port: 0 });
let browser;
try {
  browser = await engines[engine].launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  let requests = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url() === route) requests++;
  });

  console.log('Engine: ' + engine + ' ' + browser.version());
  console.log('Node: ' + process.version + '; OS: ' + process.platform);
  console.log('Checkout: ' + execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  console.log('Demo: ' + url + '; model: ' + model + '; endpoint: ' + endpoint.href);

  await page.goto(url);
  await page.locator('input[name="mode"][value="live"]').check();
  await page.locator('#protocol').selectOption(protocol);
  await page.locator('#endpoint').fill(endpoint.href);
  await page.locator('#model').fill(model);

  const read = id => page.locator('#' + id).textContent();
  const metrics = async () => Object.fromEntries(await Promise.all(
    ['attempts', 'retries', 'resets', 'characters', 'firstDelta', 'elapsed'].map(async id => [id, await read(id)])
  ));
  const waitFinished = () => page.waitForFunction(
    () => !document.getElementById('run').disabled, null, { timeout: 185000 }
  );
  const checkCounters = async () => {
    const data = await metrics();
    assert.equal(data.attempts, '1');
    assert.equal(data.retries, '0');
    assert.equal(data.resets, '0');
    assert.ok(Number(data.characters) > 0);
    return data;
  };

  await page.locator('#prompt').fill('Explain how HTTP works in twenty detailed numbered paragraphs.');
  await page.evaluate(() => {
    const output = document.getElementById('output');
    const stop = document.getElementById('stop');
    const observer = new MutationObserver(() => {
      if (output.textContent.length > 0 && !stop.disabled) {
        observer.disconnect();
        stop.click();
      }
    });
    observer.observe(output, { childList: true, characterData: true, subtree: true });
    document.getElementById('run').click();
  });
  await waitFinished();
  assert.equal(await read('status'), 'Stopped', await read('events'));
  assert.ok((await read('events')).includes('Cancelled by user'));
  assert.equal(requests, 1);
  const stopped = await checkCounters();
  const partial = await read('output');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await read('output'), partial, 'Late text after cancellation');
  assert.equal(requests, 1);
  console.log('PASS: Stop after visible text; ' + JSON.stringify(stopped));

  await page.locator('#prompt').fill('Reply briefly with a greeting.');
  await page.locator('#run').click();
  await waitFinished();
  assert.equal(await read('status'), 'Completed', await read('events'));
  assert.ok((await read('events')).includes('Response completed'));
  assert.equal(requests, 2);
  assert.ok((await read('output')).trim());
  assert.deepEqual(errors, []);
  console.log('PASS: fresh request after Stop; ' + JSON.stringify(await checkCounters()));
  console.log('PASS: live cross-origin streaming, client cancellation, no late text for 500 ms, and completion in ' + engine);
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
