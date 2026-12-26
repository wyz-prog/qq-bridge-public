// lib-exe.mjs —— 转发壳（真身已搬到 src/，2026-12-18）。
// 为什么留壳：scripts 下 25 处引用用 `./lib-exe.mjs`，
// 而 src 是运行时层、scripts 是工具层，方向只能是 scripts → src。
// 别在这里加逻辑；改实现去 src/lib-exe.mjs。
// 系统命令绝对路径解析（EXE / CHILD_ENV）
export * from '../src/lib-exe.mjs';
