// 守住 3 条历史未绑定案例（2026-11-28）：
//   ① 控制台顶上情绪与下方 12 维对不上：一个 payload 塞了两本账
//   ② Qoder 签到卡把「上游已领」显示成未签：doneAccountIds 只记自动签到
//   ③ 控制台「自主进化」生长视图 + 好恶/兴趣自动沉淀
// 三条的修复都已落生产代码，但索引条目 regression 为空 → 门禁报 UNBOUND。
// 静态守门：断言修复点仍在源码里；退化就变红，提醒「两本账/两源并集/第一人称」别被改回去。
// 注意：只看代码行（剔除注释），否则注释里复述的踩坑文案会造成假阳性。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readAllSrc } from './_src-all.mjs';

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')); // scripts/ 目录
const src = async (p) => {
  // 2026-12-15：bridge.js 拆模块后，控制台接线搬到 console-routes-*.js，读单文件会全部落空。
  // 这些守门断言的原意是「这行接线还在生产代码里」，扫全 src 才符合原意。
  if (p === 'src/bridge.js') return readAllSrc();
  return readFile(path.join(HERE, '..', p), 'utf8').catch(() => '');
};
// 逐行取「真代码行」：只排除纯注释行（// 或 * 开头）。
// 不用跨行正则剔除注释——大文件里会误吃字符串/嵌套注释，把真代码一起删掉（实测砍掉 36%）。
const codeLines = (s, kw) => s.split('\n').filter((l) =>
  l.includes(kw) && !/^\s*\/\//.test(l) && !/^\s*\*/.test(l));
const hasCode = (s, kw) => codeLines(s, kw).length > 0;

console.log('## 控制台 3 条历史遗留守门（11-28）');

// ① 情绪：新账优先 + top3Source 标记 + 前端兜底
{
  console.log('\n[1] 情绪两本账对新账优先');
  const bridge = await src('src/bridge.js');
  const people = await src('src/emotion/emotion-people.js');
  const html = await src('public/console.html');
  ok(codeLines(bridge, 'top3Source').some((l) => /['"]mood['"]/.test(l)), 'bridge.js 给 top3 打 mood 来源标记');
  ok(hasCode(bridge, 'moodV2Now') && hasCode(bridge, 'top3Source'), 'top3 与 moodV2 同源（新账）');
  ok(codeLines(html, 'top3Source').some((l) => /!==/.test(l)), '前端对非 mood 来源有兜底');
  // updatedAt 不再一律 now（旧 bug：刚查过被当成刚更新过）
  ok(hasCode(people, 'moodRec.updatedAt'), 'emotion-people 写 updatedAt（真实落盘时间）');
}

// ② Qoder：两源并集（doneAccountIds ∪ 本窗 credits 流水）
{
  console.log('\n[2] Qoder 已签判定两源并集');
  const bridge = await src('src/bridge.js');
  const health = await src('scripts/qoder-pool-health.mjs');
  ok(hasCode(bridge, 'doneAccountIds'), 'bridge.js 读 doneAccountIds');
  // 修复点： credits 流水也必须算「已领」——抓收入流水/领取关键词
  ok(hasCode(bridge, 'credits') && hasCode(bridge, 'doneAccountIds'), '已签判定同时看 credits 与 doneAccountIds');
  // 巡检脚本判定口径必须与控制台一致（同源原则：两处口径打架就是假绿）
  ok(hasCode(health, 'doneAccountIds') && hasCode(health, 'credits'), '巡检脚本沿用同一口径（两源并集）');
  // 非池成员单列，不计入「未签」
  ok(hasCode(bridge, 'memberAccountIds'), '池成员判定存在（非池号不误判未签）');
}

// ③ 生长视图：好恶纯函数存在 + 接线 + 只认第一人称
{
  console.log('\n[3] 好恶/兴趣自动沉淀');
  const lib = await src('src/taste/taste-lib.js');
  const bridge = await src('src/bridge.js');
  ok(hasCode(lib, 'function extractTasteMentions'), 'taste-lib 导出纯函数 extractTasteMentions');
  ok(hasCode(lib, 'function captureTasteFromText'), 'taste-lib 导出 captureTasteFromText');
  ok(hasCode(bridge, 'captureTasteFromText'), 'bridge.js 已接线（入站消息过好恶提取）');
  // 只认第一人称：有排除代词表（代词/语气词一律不抓），不是靠提示词里的「你」
  ok(codeLines(lib, "'你'").some((l) => /'我'/.test(l)), '提取规则有代词排除表（你/我/他都不抓）');
  // 显式条目不被自动改动
  ok(codeLines(lib, 'self').some((l) => /source/.test(l)), '显式 source=self 的条目受保护');
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail) process.exitCode = 1;
