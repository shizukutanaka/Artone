// @vitest-environment node
/**
 * SES がテストランナーの組み込みオブジェクトを凍結しないように、
 * 製品の Worker バンドルを別の JS 実行環境で初期化する。
 * # AI generated (reviewed)
 */
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';

const bundle = buildSync({
  entryPoints: ['plugins/plugin-sandbox.worker.ts'],
  bundle: true,
  write: false,
  format: 'iife',
}).outputFiles[0].text;

const hostAPIs = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
  'indexedDB', 'caches', 'Worker', 'Notification',
];

/** Worker 側に存在する API がプラグインに漏れないことを検証する。 */
function run(code: string): unknown {
  let reply: unknown;
  runInNewContext(`
    'use strict';
    globalThis.self = globalThis;
    ${bundle}
    self.onmessage({ data: { code, context: {} } });
  `, {
    ...Object.fromEntries(hostAPIs.map(name => [name, class {}])),
    postMessage(message: unknown): void { reply = message; },
    code,
  });
  return reply;
}

describe('プラグインのグローバル隔離', () => {
  it('通信・永続化・コード評価の権限を渡さず、計算結果をホストに返す', () => {
    const denied = [...hostAPIs, 'eval', 'Function', 'Compartment', 'postMessage'];
    const result = run(`return ${JSON.stringify(denied)}.map(key => globalThis[key]);`);
    expect(result).toEqual({ success: true, result: denied.map(() => undefined) });
    expect(run('return Math.max(1, 2);')).toEqual({ success: true, result: 2 });
  });

  it('別の Worker を起動できない', () => {
    expect(run('return new Worker("data:,");')).toMatchObject({ success: false, error: /TypeError/ });
  });

  it('プラグインからグローバルの制限を解除できない', () => {
    expect(run('globalThis.fetch = () => 1;')).toMatchObject({ success: false, error: /TypeError/ });
    expect(run('return Object.isFrozen(globalThis);')).toEqual({ success: true, result: true });
  });

  it('バンドル後の Worker でも関数のコンストラクタと動的 import を拒否する', () => {
    expect(run("return (function(){}).constructor('return 1')()"))
      .toMatchObject({ success: false, error: /constructor/ });
    expect(run('void import("data:,");')).toMatchObject({ success: false, error: /SES_IMPORT_REJECTED/ });
  });
});
