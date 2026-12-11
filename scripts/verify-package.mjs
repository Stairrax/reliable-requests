import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, copyFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), 'reliable-requests-package-'));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check with npm run test:package');
const npm = (args, cwd) => execFileSync(process.execPath, [npmCli, ...args], {
  cwd, encoding: 'utf8', timeout: 120_000,
});
const invalidCases = [
  ['protocol', `import { streamLocalChat } from 'reliable-requests';
streamLocalChat({ endpoint: 'http://localhost', protocol: 'invalid', model: 'x', messages: [], onEvent() {} });`, 2322],
  ['message', `import { streamLocalChat } from 'reliable-requests';
streamLocalChat({ endpoint: 'http://localhost', model: 'x', messages: [{ role: 'user', content: 42 }], onEvent() {} });`, 2322],
  ['event', `import type { StreamEvent } from 'reliable-requests';
function delta(event: StreamEvent) { return event.text; }`, 2339],
  ['consume', `import { reliableRequest } from 'reliable-requests';
const value: string = await reliableRequest('http://localhost', { consume: response => response.status });`, 2322],
  ['request', `import { reliableRequest } from 'reliable-requests';
reliableRequest(new Request('http://localhost'));`, 2345],
  ['callback', `import { streamLocalChat } from 'reliable-requests';
streamLocalChat({ endpoint: 'http://localhost', model: 'x', messages: [] });`, 2345],
  ['phase-timeout', `import { streamLocalChat } from 'reliable-requests';
streamLocalChat({ endpoint: 'http://localhost', model: 'x', messages: [], idleTimeoutMs: '100', onEvent() {} });`, 2322],
  ['timeout-phase', `import { StreamTimeoutError } from 'reliable-requests';
new StreamTimeoutError('headers', 100);`, 2345],
  ['request-param-reserved', `import type { OpenAIRequestParams } from 'reliable-requests';
const params: OpenAIRequestParams = { stream: false };`, 2353],
  ['request-param-type', `import type { OllamaRequestParams } from 'reliable-requests';
const params: OllamaRequestParams = { options: { temperature: () => 1 } };`, 2322],
  ['collect-text-callback', `import type { CollectTextOptions } from 'reliable-requests';
const opts: CollectTextOptions = { endpoint: 'http://localhost', model: 'x', messages: [], onEvent() {} };`, 2322],
  ['stream-chat-callback', `import type { StreamChatOptions } from 'reliable-requests';
const opts: StreamChatOptions = { endpoint: 'http://localhost', model: 'x', messages: [], onEvent() {} };`, 2322],
  ['readonly', `import { createStreamMetrics } from 'reliable-requests';
createStreamMetrics().snapshot().attempts = 2;`, 2540],
];
try {
  const source = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, source.version);
  assert.equal(lock.packages[''].version, source.version);
  const [packed] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', temporary], root));
  assert.equal(packed.version, source.version);
  const paths = packed.files.map(file => file.path);
  const requiredFiles = ['index.js', 'index.d.ts', 'package.json', 'README.md', 'LICENSE', 'docs/USAGE.md', 'docs/STREAM_CONTRACT.md', 'docs/MODEL_COMPATIBILITY.md', 'CHANGELOG.md', 'SECURITY.md'];
  for (const required of requiredFiles) {
    assert.ok(paths.includes(required), `Missing ${required}`);
  }
  for (const file of paths) {
    assert.ok(requiredFiles.includes(file) || /^src\/[^/]+\.js$/.test(file), `Unexpected package file: ${file}`);
  }
  for (const file of requiredFiles.filter(file => file.endsWith('.md'))) {
    const markdown = await readFile(path.join(root, file), 'utf8');
    for (const match of markdown.matchAll(/\]\(([^\s)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^[a-z][a-z\d+.-]*:/i.test(target)) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
      assert.ok(paths.includes(resolved), `Broken package link in ${file}: ${target}`);
    }
  }
  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(path.join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  npm(['install', path.join(temporary, packed.filename), '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false'], consumer);
  const installed = path.join(consumer, 'node_modules', 'reliable-requests');
  const metadata = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
  assert.equal(metadata.version, source.version);
  assert.equal(metadata.license, 'MIT');
  assert.equal(Object.keys(metadata.dependencies || {}).length, 0);
  assert.equal(Object.keys(metadata.optionalDependencies || {}).length, 0);
  assert.match(await readFile(path.join(installed, 'LICENSE'), 'utf8'), /^MIT License/);
  for (const name of ['package-runtime.mjs', 'package-types.mts']) {
    await copyFile(path.join(root, 'scripts', 'fixtures', name), path.join(consumer, name));
  }
  process.stdout.write(execFileSync(process.execPath, ['package-runtime.mjs'], { cwd: consumer, encoding: 'utf8', timeout: 30_000 }));
  const invalidFiles = new Map();
  for (const [name, source, code] of invalidCases) {
    const file = path.join(consumer, name + '.mts').split(path.sep).join('/');
    await writeFile(file, source);
    invalidFiles.set(file, code);
  }
  for (const mode of ['NodeNext', 'Bundler']) {
    const options = {
      strict: true, noEmit: true, skipLibCheck: false, exactOptionalPropertyTypes: true,
      target: ts.ScriptTarget.ES2022,
      module: mode === 'NodeNext' ? ts.ModuleKind.NodeNext : ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind[mode],
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
      types: [],
    };
    const program = ts.createProgram([path.join(consumer, 'package-types.mts'), ...invalidFiles.keys()], options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const unexpected = diagnostics.filter(diagnostic => !invalidFiles.has(diagnostic.file?.fileName) || invalidFiles.get(diagnostic.file.fileName) !== diagnostic.code);
    assert.equal(unexpected.length, 0, ts.formatDiagnosticsWithColorAndContext(unexpected, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => consumer, getNewLine: () => '\n',
    }));
    for (const [file, code] of invalidFiles) {
      assert.ok(diagnostics.some(diagnostic => diagnostic.file?.fileName === file && diagnostic.code === code), `${mode}: invalid fixture accepted: ${path.basename(file)}`);
    }
    console.log(`${mode}: consumer types and ${invalidFiles.size} invalid-use checks passed`);
  }
  console.log(`Package contents verified: ${paths.length} files, ${packed.size} bytes compressed`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
