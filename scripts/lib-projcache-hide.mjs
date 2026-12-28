// lib-projcache-hide.mjs —— 转发壳（真身已搬到 src/，2026-12-18）。
// 为什么留壳：scripts 下还有引用（audit-bridge-harness 注入 vm、test-projcache-hide），
// 而 src 是运行时层、scripts 是工具层，方向只能是 scripts → src。
// 别在这里加逻辑；改实现去 src/lib-projcache-hide.mjs。
export * from '../src/lib-projcache-hide.mjs';
