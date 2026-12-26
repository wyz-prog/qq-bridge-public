// 控制台静态校验：在无法跑 Playwright 的环境里，替代性地检查 HTML/JS 结构契约。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 独立发语音工具在仓库上一级（不在本仓库里）：位置解析与"不在时怎么跳过"走共享口径。
import { hasVoiceTool, skipVoiceTool, voiceToolPath } from './voice-tool-locator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');

let bad = 0;
const ok = (cond, name, extra = '') => {
  if (cond) console.log(`  OK   ${name}${extra ? ' — ' + extra : ''}`);
  else { bad++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

console.log('## 元素 ID');
const ids = [...html.matchAll(/\sid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
const dups = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
ok(dups.length === 0, 'ID 唯一', dups.length ? `重复：${dups.join(', ')}` : `共 ${ids.length} 个`);
for (const id of ['voiceList', 'voiceRefreshBtn', 'voiceSendBtn', 'voiceSendTarget', 'voiceSendDryRun', 'voiceMsg']) {
  const n = (html.match(new RegExp(`id="${id}"`, 'g')) ?? []).length;
  ok(n === 1, `语音面板元素 ${id}`, `${n} 处`);
}

console.log('## 视图 / 页面契约');
const views = [...new Set([...html.matchAll(/data-view="([a-z0-9-]+)"/g)].map((m) => m[1]))].sort();
const pages = [...new Set([...html.matchAll(/data-page="([a-z0-9-]+)"/g)].map((m) => m[1]))].sort();
ok(JSON.stringify(views) === JSON.stringify(pages), 'data-view 与 data-page 一一对应', `${views.length} 个：${views.join(', ')}`);

console.log('## 工具开关');
const tools = [...html.matchAll(/data-v2-tool="([A-Za-z]+)"/g)].map((m) => m[1]);
ok(tools.includes('sendVoice'), 'sendVoice 开关存在', `共 ${tools.length} 个开关`);
ok(new Set(tools).size === tools.length, '工具开关无重复');

console.log('## 语音面板接线');
ok(/id="voiceRefreshBtn"/.test(html) && /getElementById\('voiceRefreshBtn'\)\.addEventListener/.test(html), '刷新按钮已绑定事件');
ok(/getElementById\('voiceSendBtn'\)\.addEventListener/.test(html), '试发按钮已绑定事件');
ok(/api\('\/api\/voice\/list/.test(html), '面板调用 /api/voice/list（操作者通道，无需 key）');
ok(/api\('\/api\/voice\/send'/.test(html), '面板调用 /api/voice/send');
ok(/typeof loadVoiceLibrary === 'function'|async function loadVoiceLibrary/.test(html), 'loadVoiceLibrary 已定义');

console.log('## 图书馆·待跟进接线');
ok(/id="libFollow(Project|Title|Add|Done|Msg)"/.test(html), '登记框 / 已处理区块元素存在');
ok(/data-follow-done/.test(html) && /data-follow-undone/.test(html), '「已处理 / 恢复跟进」按钮模板存在');
ok(/api\('\/api\/library\/followups'/.test(html), '面板调用 /api/library/followups');
ok(/dismissedFollowUps/.test(html), '渲染已处理折叠区');

console.log('## 黑话词库翻页');
ok(/let slangPage = \{ candidate: 1, confirmed: 1, rejected: 1 \}/.test(html), '三个标签各自维护当前页');
ok((html.match(/id="slang(?:Candidate|Confirmed|Rejected)Pager"/g) ?? []).length === 3, '三个面板各有翻页容器');
ok(/data-slang-page-step="-1"/.test(html) && /data-slang-page-step="1"/.test(html), '上一页 / 下一页按钮模板存在');
ok(/const totalPages = Math\.max\(1, Math\.ceil\(filtered\.length \/ limit\)\)/.test(html) && /filtered\.slice\(\(page - 1\) \* limit, page \* limit\)/.test(html), '按页切片且页数向上取整');
ok(/slangPage\[status\] = Math\.min\(Math\.max\(1, slangPage\[status\] \|\| 1\), totalPages\)/.test(html), '页数越界自动夹回');
ok((html.match(/slangPage\.(?:candidate|confirmed|rejected) = 1; renderSlangPanel\(\)/g) ?? []).length === 6, '搜索 / 每页条数变更都回到第 1 页');

// 运行时验证：把黑话渲染函数抽出来，在最小 DOM 桩上真跑一次翻页（293 条 / 每页 50 → 6 页）。
const slangBlock = html.slice(html.indexOf('let slangEntriesCache = []'), html.indexOf('async function refreshSlang()'));
const mkEl = () => ({ innerHTML: '', value: '', checked: false, indeterminate: false, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, querySelectorAll: () => [], scrollTop: 0 });
let pagerBtns = [];
const pagerEl = mkEl();
Object.defineProperty(pagerEl, 'innerHTML', {
  get() { return this._html || ''; },
  set(v) {
    this._html = v;
    pagerBtns = [...v.matchAll(/data-slang-page-step="(-?\d+)"/g)].map((m) => {
      const b = mkEl();
      b.dataset.slangPageStep = m[1];
      b.addEventListener = (_, fn) => { b._click = fn; };
      return b;
    });
  }
});
pagerEl.querySelectorAll = () => pagerBtns;
const boxEl = mkEl();
const els = {
  slangConfirmedList: boxEl, slangConfirmedPager: pagerEl, slangConfirmedSelectAll: mkEl(),
  slangLimitConfirmed: Object.assign(mkEl(), { value: '50' }), slangSearchConfirmed: mkEl()
};
const fakeDoc = { getElementById: (id) => els[id] || null, querySelectorAll: () => [] };
const runSlang = new Function('document', 'esc', `${slangBlock}\nreturn {
  setTab(v) { slangActiveTab = v; }, setCache(v) { slangEntriesCache = v; }, render() { renderSlangPanel(); },
  setPage(v) { slangPage.confirmed = v; }, getPage() { return slangPage.confirmed; }
};`);
const slangRt = runSlang(fakeDoc, (s) => String(s));
slangRt.setTab('confirmed');
slangRt.setCache(Array.from({ length: 293 }, (_, i) => ({ id: `x${i}`, status: 'confirmed', content: `词条${i}`, count: i })));
slangRt.render();
ok(slangRt.getPage() === 1 && pagerEl.innerHTML.includes('第 1 / 6 页') && /data-slang-page-step="-1" disabled/.test(pagerEl.innerHTML), '293 条 / 每页 50：第 1 页且上一页禁用');
ok(boxEl.innerHTML.includes('<b>词条0</b>') && !boxEl.innerHTML.includes('<b>词条50</b>'), '第 1 页只渲染前 50 条');
pagerBtns.find((b) => b.dataset.slangPageStep === '1')._click();
ok(slangRt.getPage() === 2 && boxEl.innerHTML.includes('<b>词条50</b>') && !boxEl.innerHTML.includes('<b>词条0</b>'), '点下一页：切到第 2 页且内容换批');
slangRt.setPage(99); slangRt.render();
ok(slangRt.getPage() === 6 && /data-slang-page-step="1" disabled/.test(pagerEl.innerHTML) && boxEl.innerHTML.includes('<b>词条292</b>'), '越界页码夹到末页且下一页禁用');
pagerBtns.find((b) => b.dataset.slangPageStep === '-1')._click();
ok(slangRt.getPage() === 5, '点上一页：回到第 5 页');

console.log('## JS 语法');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const big = scripts.sort((a, b) => b.length - a.length)[0];
try { new Function(big); ok(true, '主 script 语法可解析', `${big.length} 字符`); }
catch (e) { ok(false, '主 script 语法', e.message); }

console.log('## 语音图形界面的音量控件');
if (!hasVoiceTool()) {
  // 这一整段查的是独立工具自己的页面（voice.html），仓库里没有它。
  skipVoiceTool('voice.html 的音量控件断言（volRange/volLabel/volReset/normBox/loudnessSel/previewBtn、滑块范围、事件绑定、前端 JS 可解析）');
} else {
  const voice = fs.readFileSync(voiceToolPath('public', 'voice.html'), 'utf8');
  const ids = [...voice.matchAll(/\sid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
  const dups = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
  ok(dups.length === 0, 'voice.html ID 唯一', dups.length ? `重复：${dups.join(', ')}` : `共 ${ids.length} 个`);
  for (const id of ['volRange', 'volLabel', 'volReset', 'normBox', 'loudnessSel', 'previewBtn']) {
    ok(ids.includes(id), `音量控件 ${id}`);
  }
  ok(/id="volRange"[^>]*min="10"[^>]*max="400"/.test(voice), '滑块范围 10%~400%');
  ok(/volRange'\)\.addEventListener\('input'/.test(voice), '滑块 input 事件已绑定');
  ok(/previewBtn'\)\.addEventListener/.test(voice), '试听按钮已绑定');
  ok(/api\/preview/.test(voice), '试听调 /api/preview（听处理后的效果）');
  ok(/body\.normalize = true/.test(voice) && /body\.volume = volValue\(\)/.test(voice), '发送时带上音量设置');
  const scripts = [...voice.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  try { new Function(scripts[0]); ok(true, 'voice.html 前端 JS 可解析'); }
  catch (e) { ok(false, 'voice.html 前端 JS 可解析', e.message); }
}

console.log('## 家会话上下文圆环');
const consoleHtml = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');
for (const id of ['ctxRingGroup', 'ctxRingArc', 'ctxRingPct', 'ctxRingMain', 'ctxRingSub']) {
  ok(consoleHtml.includes(`id="${id}"`) || consoleHtml.includes(`id=\"${id}\"`), `圆环控件 ${id}`);
}
ok(/api\/console\/context/.test(consoleHtml), '圆环数据走 /api/console/context');
ok(/refreshCtxRing\(\)/.test(consoleHtml), '刷新链里调了 refreshCtxRing');
// 圆环只读快照、不自己算阈值：出现 dsh-ctx-watch 的写入或 trigger 重推导就是错
ok(!/writeFileSync[^;]*dsh-ctx-watch/.test(consoleHtml), '前端不写 dsh-ctx-watch.json（只读）');

console.log('## fixture mock 覆盖');
const fixture = fs.readFileSync(path.join(ROOT, 'scripts', 'console-ui-fixture.mjs'), 'utf8');
ok(fixture.includes("case '/api/socialV2/voices'"), 'fixture mock 了 /api/socialV2/voices');
ok(fixture.includes("case '/api/voice/send'"), 'fixture mock 了 /api/voice/send');
ok(fixture.includes("case '/api/console/context'"), 'fixture mock 了 /api/console/context');

console.log('## 依赖探测（防止「没装」误报）');
{
  // 真实探测而非凭印象：test-console-ui 用 createRequire(import.meta.url) 解析 'playwright'，
  // 这里用同一口径探测并回显路径/版本，避免再出现「本机没装」的陈旧结论。
  let resolved = null;
  try {
    const { createRequire } = await import('node:module');
    const req = createRequire(new URL('../scripts/test-console-ui.mjs', import.meta.url));
    resolved = req.resolve('playwright');
  } catch { /* 解析失败即视为未装，下面按事实回显 */ }
  if (resolved) {
    let ver = '（版本未读到）';
    try { ver = reqModuleVersion(resolved); } catch { /* 保持占位 */ }
    ok(true, 'Playwright 模块可解析', `${resolved} · ${ver}`);
  } else {
    ok(false, 'Playwright 模块可解析', '确实未装：test-console-ui 无法运行');
  }
}

function reqModuleVersion(resolved) {
  // resolved 指向 index.js；沿目录向上找最近一份 package.json 读 version
  const { readFileSync, existsSync } = fs;
  let dir = path.dirname(resolved);
  for (let i = 0; i < 8; i++) {
    const pj = path.join(dir, 'package.json');
    if (existsSync(pj)) {
      const j = JSON.parse(readFileSync(pj, 'utf8'));
      if (j.name === 'playwright' && j.version) return `v${j.version}`;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return '（版本未读到）';
}

console.log('## 思考强度保存提示（静态守住竞态）');
{
  // 竞态两面都要守：①刷新函数不得再无条件清空成功提示（否则任何异步链都会抹掉它）；
  // ②保存按钮先刷状态、后写提示。console-ui 用例曾因这两点拿到空串恒红。
  const refreshFn = consoleHtml.match(/async function refreshDshModel\(\)[\s\S]{0,2600}?\n\}/);
  ok(!!refreshFn, '找到 refreshDshModel 函数');
  if (refreshFn) {
    // 允许「改选档位」事件回调里的清空（=> 前缀），禁止函数体里的裸清空。
    const bareClear = refreshFn[0].split('\n').some((line) =>
      /getElementById\('dshEffortMsg'\)\.textContent\s*=\s*''\s*;/.test(line) && !/=>/.test(line));
    ok(!bareClear, 'refreshDshModel 内不无条件清空 dshEffortMsg（清空职责在改选事件）');
  }
  const saveHandler = consoleHtml.match(/getElementById\('dshEffortSave'\)[\s\S]{0,900}?addEventListener\([\s\S]{0,1200}?\n\}\);/);
  ok(!!saveHandler, '找到 dshEffortSave 点击处理器');
  if (saveHandler) {
    const h = saveHandler[0];
    const refreshAt = h.indexOf('await refreshDshModel()');
    const hintAt = h.indexOf('msg.textContent = r.ok');
    ok(refreshAt >= 0, '保存链里调 refreshDshModel（先刷状态）');
    ok(hintAt >= 0, '保存链里写成功提示');
    ok(refreshAt >= 0 && hintAt > refreshAt, '成功提示写在 refreshDshModel 之后（防被清空）');
  }
}

console.log(bad === 0 ? '\n全部通过' : `\n${bad} 项失败`);
if (bad > 0) process.exit(1);
