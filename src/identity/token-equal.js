// 定长令牌比较：从 bridge-stage-06c.js 的 startConsoleServer 外壳搬出来的纯函数。
//
// 为什么搬（2026-12-22）：原实现写在外壳里，测试只能读源码文本断言（test-console-token-parity.mjs），
// 覆盖不记在真文件上；搬出来测试就能直接 import，行为与覆盖都是真的。
// 语义不变：任一非字符串/空串一律 false，长度不等直接 false，等长走 timingSafeEqual 防逐字节试探。

export function createTokenEqual(crypto) {
  return (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const x = Buffer.from(a, 'utf8');
    const y = Buffer.from(b, 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
}
