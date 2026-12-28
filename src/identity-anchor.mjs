// 兼容转发（2026-12-20）：这个文件原来就在 src/identity-anchor.mjs，
// 2026-12-19 那轮代码分族搬到了 src/identity/identity-anchor.mjs，但外部插件
// dsh-world（%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-world）是按**旧绝对路径**
// import 的，于是每次启动都 `failed to import: Cannot find module '/srv/qq-bridge\src\identity-anchor.mjs'`
// → 世界插件整块不加载（家会话里那套"活在世界里"的能力全丢）。
//
// 这里只做一行转发，不复制实现，避免两份文件各写各的。
export * from './identity/identity-anchor.mjs';
