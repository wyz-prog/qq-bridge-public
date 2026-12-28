// 把 3D 展厅的真身 stage.html 同步进控制台的内联副本 window.__HALL_SRCDOC。
//
// 为什么必须有这一步：控制台的「进入 3D 展厅」是把整页塞进 iframe srcdoc 显示的，
// 那份页面是 console.html 里一条 18 万字符的字符串常量。以前它是手工拷进去的一次性快照，
// 于是 stage.html 改了、控制台还是旧的——样机能跑、生产看不到，两边悄悄分叉。
// 现在 stage.html 是唯一真源，改完跑这个脚本同步，别再手工贴。
//
// 用法：node /srv/qq-bridge\scripts\build-hall-srcdoc.mjs [--check]
//   --check 只比对不写，退出码 1 = 副本已过期。

import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import { atomicWriteTextSync } from '../src/atomic-write-sync.js';

const STAGE = '/srv/\agent-data\\lib3d-runtime\\demo\\stage.html';
const CONSOLE = '/srv/\qq-bridge\\public\\console.html';
const MARK = 'window.__HALL_SRCDOC = ';
// 展厅页面必须带的占位符：缺任何一个，前端 replace 就会静默不生效。
const NEED = ['__TREE_JSON__', '__RESIDENTS_JSON__', '__PRESENCE_JSON__'];
// 三维库的地址由外层控制台决定（要带控制台令牌），页面里只留这个占位符。
const NEED_SRC_TOKEN = '__THREE_SRC__';

const checkOnly = process.argv.includes('--check');

if (!existsSync(STAGE)) { console.error(`[源头缺失] ${STAGE}`); process.exit(2); }

const stage = readFileSync(STAGE, 'utf8');
const missing = NEED.filter((k) => !stage.includes(k));
if (missing.length) {
  console.error(`[源头不合规] stage.html 缺占位符: ${missing.join(', ')}`);
  process.exit(2);
}

// 转成 JS 字符串字面量。JSON.stringify 负责引号与换行转义；
// 再单独把 </ 打成 <\/ —— 否则页面里出现 </script 会把外层 <script> 提前闭合，整个控制台白屏。
// 顺手修路径：页面里写的是相对 `../dist/three-bundle.js`（样机从 /demo/ 出发能解析），
// 但 srcdoc 的 base 是控制台根，会解析成 /dist/... —— 控制台没有这条路由，展厅就是个空黑框。
// 而且那条路由要控制台令牌，<script src> 又带不了自定义头，所以只能把地址整段交给外层决定：
// 这里换成占位符，由 makeSrc 拼成 /hall-assets/three-bundle.js?token=... 。
const ASSET_FIX = [['../dist/three-bundle.js', NEED_SRC_TOKEN]];
let adapted = stage;
for (const [from, to] of ASSET_FIX) {
  if (!adapted.includes(from)) {
    console.error(`[路径适配失败] 页面里找不到 ${from}，构建脚本与页面已经脱节`);
    process.exit(2);
  }
  adapted = adapted.split(from).join(to);
}
if (!adapted.includes(NEED_SRC_TOKEN)) { console.error(`[产物不合规] 适配后缺 ${NEED_SRC_TOKEN}`); process.exit(2); }
const literal = JSON.stringify(adapted).replace(/<\//g, '<\\/');

const source = readFileSync(CONSOLE, 'utf8');
const lines = source.split('\n');
const idx = lines.findIndex((l) => l.startsWith(MARK));
if (idx < 0) { console.error('[定位失败] console.html 里找不到 window.__HALL_SRCDOC = 开头的那一行'); process.exit(2); }

const before = lines[idx];
const next = `${MARK}${literal};`;

if (before === next) {
  const kb = (stage.length / 1024).toFixed(1);
  console.log(`[已最新] ${kb} KB，控制台副本与 stage.html 一致，无需改动`);
  process.exit(0);
}

if (checkOnly) {
  console.error(`[过期] stage.html ${(stage.length / 1024).toFixed(1)} KB / 副本 ${(before.length / 1024).toFixed(1)} KB —— 跑一次不带 --check 同步`);
  process.exit(1);
}

copyFileSync(CONSOLE, CONSOLE + '.bak-hallsrcdoc-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''));
lines[idx] = next;
const out = lines.join('\n');

// 写完立刻自检：这段脚本一旦语法坏掉，整个控制台白屏，而且要到人工点开才发现。
// 抽 <script data-mark="HALL_BOOT"> 到 </script> 之间交给 new Function 编译（只编译不执行）。
const tag = '<script data-mark="HALL_BOOT">';
const i = out.indexOf(tag);
const j = i < 0 ? -1 : out.indexOf('</script>', i + tag.length);
if (i < 0 || j < 0) { console.error('[自检失败] 控制台里找不到 HALL_BOOT 脚本块，未写入'); process.exit(2); }
const boot = out.slice(i + tag.length, j);
try { new Function(boot); } catch (e) { console.error('[自检失败] 控制台脚本语法错，未写入:', e.message); process.exit(2); }
for (const k of NEED.concat([NEED_SRC_TOKEN])) {
  if (!boot.includes(k)) { console.error(`[自检失败] 脚本里缺 ${k}，未写入`); process.exit(2); }
}

atomicWriteTextSync(CONSOLE, out);

console.log(`[已同步] stage.html ${(stage.length / 1024).toFixed(1)} KB → 控制台内联副本`);
console.log(`  旧 ${(before.length / 1024).toFixed(1)} KB → 新 ${(next.length / 1024).toFixed(1)} KB（第 ${idx + 1} 行）`);
console.log(`  占位符齐: ${NEED.join(' / ')}`);
console.log(`  原件备份: ${CONSOLE}.bak-hallsrcdoc-<日期>`);
