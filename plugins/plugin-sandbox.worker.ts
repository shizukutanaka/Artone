/**
 * JS プラグイン1回につき1つの Worker。SES の初期化に失敗したら実行しない。
 * # AI generated (reviewed)
 */
import 'ses';

// 共有組み込みオブジェクトを凍結し、関数リテラルの constructor も無力化する。
lockdown();

/** 内部に別のオブジェクトや共有バッファを持ち込めない複製済みの値。 */
function isDataLeaf(value: object): boolean {
  return value instanceof ArrayBuffer || value instanceof Date || value instanceof RegExp ||
    (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer);
}

/**
 * structured clone で渡せるものにはファイルハンドル等の権限も含まれる。
 * Worker で受け取ったデータのみを検査し、共有メモリやホスト API を持ち込ませない。
 */
function checkContext(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value) || isDataLeaf(value)) return;
  seen.add(value);

  if (value instanceof Map || value instanceof Set) {
    for (const item of value) checkContext(item, seen);
    return;
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError('Unsupported plugin context object');
  }
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) {
      throw new TypeError('Invalid plugin context key');
    }
    checkContext(item, seen);
  }
}

/** ホストのグローバル、モジュールローダー、通信手段を一切付与しない。 */
function execute(code: string, context: Record<string, unknown>): unknown {
  checkContext(context);
  const compartment = new Compartment();
  // SES の標準の評価器と子 Compartment もプラグインには不要。
  // evaluate は SES の必須変換で動的 import を拒否する。
  Object.assign(compartment.globalThis, { eval: undefined, Function: undefined, Compartment: undefined });
  Object.freeze(compartment.globalThis);
  const plugin: unknown = compartment.evaluate(`(function(context) {\n${code}\n})`);
  if (typeof plugin !== 'function') throw new TypeError('Invalid plugin function');
  return plugin(context);
}

self.onmessage = ({ data }: MessageEvent<{ code: string; context: Record<string, unknown> }>): void => {
  try {
    const result = execute(data.code, data.context);
    self.postMessage({ success: true, result });
  } catch (error) {
    self.postMessage({ success: false, error: String(error) });
  }
};
