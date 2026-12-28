// 闸1 静态工具名对账判据直测（2026-12-20，2026-12-23 对齐现役口径）—— node scripts/test-tool-prompt-consistency.mjs
// 用临时目录造文案样本，跑 check-tool-prompt-consistency.mjs --json，断言分类：
// 现役名过 / 退役旧别名红 / 否定语境豁免 / 代码成员不算文案 / 未知名黄。
// 二代"开关关闭→红 / 开关开→现役"动态判据依赖 config.json + safe.js 映射，临时目录降级为空，
// 该判据由仓内真实 ROOT 直测覆盖（node scripts/check-tool-prompt-consistency.mjs），不在此造假事实源。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(os.tmpdir(), `tp-tool-consistency-${process.pid}`);
const SRC = path.join(ROOT, 'src');
const PRESET = path.join(ROOT, 'dsh', 'agent-presets', 'p');
fs.mkdirSync(SRC, { recursive: true });
fs.mkdirSync(PRESET, { recursive: true });

// 样本：现役名、退役旧别名（文案/否定两种语境）、代码成员、未知名、现役 snowluma 前缀
fs.writeFileSync(path.join(SRC, 'foo.js'), `
const a = \`用 qq_say 说一句话，read_chat 看消息\`;
const b = '要说话调 qq_send_message(key="x")';
const c = '这一轮不要调 qq_get_group_history，别发出去';
const d = ['qq_send_message', 'qq_reply'];
const e = \`门面 mcp__lazy-hub__hub_call 转调 kb_search\`;
const f = '走 mcp__snowluma__qq_send_message 通道发';
const g = '还没登记的 qq_send_meme(text="x")';
const i = '老协议调 qq_get_group_history 翻聊天历史';
const h = 'emotion_legacy 旧账本文件名';
const k = 'web_search_tool_result block type 字面量';
// 反向矛盾（#156）：现役名被状态否定标成下线 → 进矛盾桶；现役名只是用法约束 → 不报警。
const m = 'qq_say 已下线，这个工具不可用';
const n = '不要用 read_chat 反复刷同一段';
`);
// 二代注册面静态全集：临时目录造一个 tools 模块，其注册名应被闸识别为现役（不黄）。
const MCP = path.join(ROOT, 'src', 'mcp');
fs.mkdirSync(MCP, { recursive: true });
fs.writeFileSync(path.join(MCP, 'mcp-snowluma-tools-demo.mjs'), `
export function registerDemo(server) {
  server.tool('qq_lazy_demo', '静态全集收录的二代工具', {}, async () => ({}));
}
`);
fs.writeFileSync(path.join(PRESET, 'agent.cordis.yml'), `# 注释里的 qq_mark_read 不算
规则：调 qq_wait_for_messages 等下文。
tools:
  hide:
    - mnemon_recall
    - mnemon_remember
  show:
    - qq_show_brother
`);

// 清理临时目录；删不掉也不该让用例挂（Windows 上文件句柄没放开时 rmSync 会 EPERM），
// 所以这里吞掉错误——但写清为什么吞，别当裸空 catch。
const cleanup = () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* 临时目录删不掉不影响断言结果 */ } };
let r;
try {
r = spawnSync(process.execPath, [
  path.join(process.cwd(), 'scripts', 'check-tool-prompt-consistency.mjs'), ROOT, '--json',
], { encoding: 'utf8' });
} catch (e) { cleanup(); throw e; }
try {
assert.equal(r.status, 0, `脚本应在报告模式退出 0：${r.stderr}`);
const j = JSON.parse(r.stdout);
const redNames = j.red.map((x) => x.name);
const yellowNames = j.yellow.map((x) => x.name);
const contraNames = (j.contradiction || []).map((x) => x.name);

// 现役名不进红/黄
for (const active of ['qq_say', 'read_chat', 'kb_search', 'hub_call']) {
  assert.ok(!redNames.includes(active), `现役名 ${active} 不该红`);
  assert.ok(!yellowNames.includes(active), `现役名 ${active} 不该黄`);
}
// 二代注册面静态全集收录的工具名不黄（懒分组/常驻/tools 模块，原先只认映射漏判）。
assert.ok(!yellowNames.includes('qq_lazy_demo'), 'tools 模块注册的二代工具不该黄');
// yml hide 段成员是下线隐藏清单，不进未知名黄。
for (const hidden of ['mnemon_recall', 'mnemon_remember']) {
  assert.ok(!yellowNames.includes(hidden), `hide 段 ${hidden} 不该黄`);
}
// hide 段同层兄弟键（show:）下的列表项不是 hide 成员：未知名应正常进黄，不能被 hide 误豁免。
assert.ok(yellowNames.includes('qq_show_brother'), 'hide 同层兄弟键下列表项不该被并入 hide 成员');
// 后端内部标识噪声（旧库文件名 / MCP block type）不是工具名，不进黄。
for (const noise of ['emotion_legacy', 'web_search_tool_result']) {
  assert.ok(!yellowNames.includes(noise), `后端噪声 ${noise} 不该黄`);
}
// 现役 snowluma 前缀不再整批退役（restrict SAFE_PREFIXES 放行）
assert.ok(!redNames.includes('mcp__snowluma__qq_send_message'), '现役二代前缀不该红');
// 退役旧别名（确认下线、无承接）非否定语境文案红；否定语境由闸内豁免，不重复进红
assert.ok(redNames.includes('qq_get_group_history'), '退役历史名（非否定文案）应红');
// 未知名黄
assert.ok(yellowNames.includes('qq_send_meme'), '未登记工具名应进黄');

// 反向矛盾（#156）：现役名被状态否定标成下线 → 进矛盾桶；现役名只是用法约束 → 不进任何桶。
assert.ok(contraNames.includes('qq_say'), '现役名被说已下线/不可用 → 进矛盾桶');
assert.ok(!contraNames.includes('read_chat'), '现役名只是用法约束（不要用…）→ 不该进矛盾桶');
assert.ok(!yellowNames.includes('read_chat') && !redNames.includes('read_chat'), '用法约束的现役名不该进红/黄');

console.log(`ok 闸1 判据：红 ${j.redCount}｜黄 ${j.yellowCount}｜现役 0 误报`);
} finally {
  cleanup();
}
