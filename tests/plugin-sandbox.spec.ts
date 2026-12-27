/**
 * jsdom にはない Worker の隔離を、実際のインストール・実行 API から検証する。
 * # AI generated (reviewed)
 */
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import type * as PluginModule from '../plugins/plugin-manager';

const origin = 'https://artone-sandbox.test';
const scripts = new Map<string, string | Buffer>();

// UI にプラグインの入口がないため、製品のマネージャーと Worker を Vite でまとめる。
test.beforeAll(async () => {
  const bundle = await build({
    configFile: false,
    logLevel: 'error',
    worker: { format: 'es' },
    build: {
      write: false,
      lib: { entry: 'plugins/plugin-manager.ts', formats: ['es'], fileName: () => 'manager.js' },
    },
  });
  for (const output of [bundle].flat()) {
    if (!('output' in output)) throw new Error('テスト用バンドルを生成できませんでした');
    for (const file of output.output) {
      scripts.set('/' + file.fileName, file.type === 'chunk' ? file.code : Buffer.from(file.source));
    }
  }
});

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    const body = scripts.get(url.pathname);
    if (!body) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto(origin);
});

/** プラグインを毎回新しいマネージャーに登録して実行する。 */
async function run(page: Page, code: string, includeBlob = false): Promise<unknown> {
  return page.evaluate(async ({ source, includeBlob }) => {
    const path = '/manager.js';
    const { PluginManager } = await import(path) as typeof PluginModule;
    const manager = new PluginManager();
    await manager.installPlugin({
      id: 'sandbox-test', name: 'Test', version: '1.0.0', author: 'Tester',
      description: 'Test', type: 'effect', main: 'index.js',
    }, source);
    const values = new Uint8Array([3, 5]);
    const nested = new Map([['value', includeBlob ? new Blob() : values]]);
    return manager.runPlugin('sandbox-test', { values, nested });
  }, { source: code, includeBlob });
}

test('編集データの計算結果を返せる', async ({ page }) => {
  expect(await run(page, 'return context.values.reduce((a, b) => a + b);')).toBe(8);
  expect(await run(page, 'return context.nested.get("value")[1];')).toBe(5);
});

test('ネストしたホストオブジェクトをプラグインに渡さない', async ({ page }) => {
  await expect(run(page, 'return 1;', true)).rejects.toThrow(/Unsupported plugin context object/);
});

test('通信、永続化、再評価、Worker の生成に使うグローバルを公開しない', async ({ page }) => {
  const names = [
    'self', 'WorkerGlobalScope', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource',
    'importScripts', 'eval', 'Function', 'Compartment', 'indexedDB', 'caches', 'Worker',
    'Notification', 'postMessage', 'WebTransport', 'BroadcastChannel',
  ];
  const exposed = await run(page, `return ${JSON.stringify(names)}.filter(k => globalThis[k] !== undefined);`);
  expect(exposed).toEqual([]);
  expect(await run(page, 'return typeof Math.max;')).toBe('function');
});

test('グローバルの上書きや別 Worker の起動を拒否する', async ({ page }) => {
  await expect(run(page, 'globalThis.fetch = () => 1;')).rejects.toThrow(/TypeError/);
  await expect(run(page, 'return new Worker("data:,")')).rejects.toThrow(/TypeError|ReferenceError/);
  await expect(run(page, 'return (0, eval)("1")')).rejects.toThrow(/TypeError|ReferenceError/);
});

test('Worker のプロトタイプから fetch を取得できない', async ({ page }) => {
  // 関数を postMessage できないだけの DataCloneError を成功と扱わない。
  expect(await run(page, 'return typeof self')).toBe('undefined');
  await expect(run(page, 'return Object.getPrototypeOf(self).fetch')).rejects.toThrow(/TypeError|ReferenceError/);
  await expect(run(page, 'return typeof WorkerGlobalScope.prototype.fetch')).rejects.toThrow(/TypeError|ReferenceError/);
});

test('関数リテラルからコードを再コンパイルできない', async ({ page }) => {
  for (const fn of ['function(){}', 'async()=>{}', 'function*(){}', 'async function*(){}']) {
    await expect(run(page, `return (${fn}).constructor('return 1')()`)).rejects.toThrow(/constructor|Function/i);
  }
});

test('動的 import を実行前に拒否する', async ({ page }) => {
  await expect(run(page, 'void import("data:text/javascript,export default 1"); return 1;'))
    .rejects.toThrow(/import/i);
});
