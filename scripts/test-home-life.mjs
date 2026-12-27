// home-life（家里日记 → QQ 私聊）2026-11-17
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHomeLifeBlock, resetHomeLifeCache, worldDir } from '../src/home-life.js';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
};

// 造一个假 world 目录。2026-12-16 起用 QQBridge_WORLDS_ROOT 指到 tmpdir：
// 之前直接写 ~/.dsh/worlds，DSH 的 world watcher 会锁住目录句柄、删不掉（实测留了 112 个残留）。
process.env.QQBRIDGE_WORLDS_ROOT = path.join(os.tmpdir(), 'qq-bridge-home-life-test');
const worldId = `test-homelife-${process.pid}`;
const dir = path.join(worldDir(worldId), 'diary');
fs.mkdirSync(dir, { recursive: true });
const d1 = '2099-01-02';
const d2 = '2099-01-01';
fs.writeFileSync(path.join(dir, `${d1}.md`), '# 2099-01-02\n\n## 白天\n\n今天在家的记录，第一段内容。\n\n## 晚上\n\n第二段内容，用来测试截断。\n');
fs.writeFileSync(path.join(dir, `${d2}.md`), '# 2099-01-01\n\n昨天的记录。\n');

resetHomeLifeCache();
const a = buildHomeLifeBlock({ worldId, days: 2, maxChars: 600, now: 1 });

console.log('[1] 基础输出');
check('读到了两天的日记', () => {
  if (!a.includes(d1.slice(5)) || !a.includes(d2.slice(5))) throw new Error(a);
});
check('标题行被去掉、正文被压成一行', () => {
  if (a.includes('## 白天')) throw new Error('没去掉小节标题');
  if (a.includes('\n\n\n')) throw new Error('空行没压');
});
check('带同一个我 的说明', () => {
  if (!a.includes('同一个我')) throw new Error(a.slice(0, 80));
});

console.log('\n[2] 上限与开关');
check('maxChars 生效', () => {
  const b = buildHomeLifeBlock({ worldId, days: 2, maxChars: 120, now: 2 });
  const body = b.replace(/^.*\n/, '');
  if (body.length > 120) throw new Error(`超长 ${body.length}`);
});
check('没有日记时返回空串', () => {
  const c = buildHomeLifeBlock({ worldId: `nobody-${process.pid}`, now: 3 });
  if (c !== '') throw new Error(c);
});
check('缓存命中时内容不变', () => {
  const p = buildHomeLifeBlock({ worldId, days: 2, maxChars: 600, now: 4 });
  if (p !== a) throw new Error('同一份文件两次输出不一致');
});

// 清理 tmpdir 下的假 world（不再碰真实 ~/.dsh/worlds，句柄锁问题随之消失）。
try {
  fs.rmSync(path.join(process.env.QQBRIDGE_WORLDS_ROOT, worldId), {
    recursive: true, force: true, maxRetries: 10, retryDelay: 150
  });
} catch (e) {
  console.log(`  ⚠ 临时 world 目录清理失败（不影响结论）：${e.code || e.message}`);
}
resetHomeLifeCache();
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
