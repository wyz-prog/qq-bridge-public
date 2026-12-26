// 「key 填错」回归测试（2026-11-12）
//
// 事故现场（state/tool-calls.jsonl + DSH 会话 session-b3fc49de…）：
//   glm-4.7-flash 把工具 schema 里的格式样例 `group:群号` 当成真 key，
//   10 次调用全带 key="group:你的群号" → 桥接回「agent token 无效」→
//   模型以为令牌过期，连开 6 步换令牌换工具，最后放弃发言 →
//   零发送回合被保底转发处置，正文「我收到群友的消息了，现在回复一下：」进了群。
//
// 这一层守两件事：
//   1. keyHintFor 能把「key 错 / key 与令牌不匹配」和「令牌真无效」分开说，并给出正确 key；
//   2. 唤醒/收尾提示词里必须明写【会话 key】这一行，不能让模型自己从【唤醒】里抠。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyHintFor } from '../src/key-hint.js';
import { listSourceFiles } from './lib/bridge-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 2026-12-16：后台提醒的文案随端点搬到 src/console-routes-*.js。
// 原先只读 bridge.js → 文案找不到就假红。改成「bridge + 全部 console-routes」合并源，
// 断言仍按原文案匹配，不放松。
const listSrc = (re) => listSourceFiles()
  .filter((p) => re.test(path.basename(p)))
  .map((p) => fs.readFileSync(p, 'utf8'));
const bridge = [
  fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8'),
  ...listSrc(/^console-routes-.*\.js$/),
  ...listSrc(/^bridge-stage-(06c|02b|01)\.js$/),
  ...listSrc(/^bridge-(session-key-token-lines-v2|wake-prompt|build-wake-reminder-prompt-v2)\.js$/),
  ...listSrc(/^bridge-imports-06c\.js$/),
].join('\n');
const hintSrc = fs.readFileSync(path.join(ROOT, 'src/key-hint.js'), 'utf8');

const OWN = 'group:<group-id>';
const TOKEN = 'deadbeef';
const findByToken = (t) => (t === TOKEN ? OWN : null);

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

console.log('[1] keyHintFor 行为');

// 1-1 事故原样复现：格式样例当 key，令牌其实是对的
{
  const r = keyHintFor('group:你的群号', TOKEN, findByToken);
  ok('占位符 key → 报错里直接给出正确 key', !!r && r.includes(OWN), JSON.stringify(r));
  ok('占位符 key → 说明「这是格式样例」', !!r && r.includes('格式样例'));
  ok('占位符 key → 明确叫停「换令牌」这个错误动作', !!r && r.includes('令牌没问题'), JSON.stringify(r));
  ok('占位符 key → 提示还包含 groupId 这个别名', !!r && r.includes('groupId'));
}

// 1-2 令牌反查不到（真是令牌错）→ 不硬编 key，只给形状提示
{
  const r = keyHintFor('group:你的群号', 'unknown', findByToken);
  ok('占位符 key + 陌生令牌 → 仍报格式错，不编造会话', !!r && r.includes('格式不对'), JSON.stringify(r));
  ok('占位符 key + 陌生令牌 → 指向【会话 key】', !!r && r.includes('【会话 key】'));
}

// 1-3 key 形状合法但不属于这个令牌（跨会话用错钥匙）
{
  const r = keyHintFor('group:999999', TOKEN, findByToken);
  ok('key 与令牌不匹配 → 双方 key 都写出来', !!r && r.includes('group:999999') && r.includes(OWN), JSON.stringify(r));
  ok('key 与令牌不匹配 → 说清「认 key 不通用」', !!r && r.includes('不通用'));
}

// 1-4 正常情况不能被误伤：必须返回 null，交给原本的令牌判定
{
  ok('key 正确 → 返回 null（不篡改原有报错）', keyHintFor(OWN, TOKEN, findByToken) === null);
  ok('空 key → 返回 null', keyHintFor('', TOKEN, findByToken) === null);
  ok('undefined key → 返回 null', keyHintFor(undefined, TOKEN, findByToken) === null);
  ok('没有反查函数也不炸', (() => { try { keyHintFor('group:你的群号', TOKEN); return true; } catch { return false; } })());
  ok('超长垃圾 key 被截断（不把整段 prompt 回喷给模型）', (() => {
    const r = keyHintFor(`group:${'群'.repeat(200)}`, TOKEN, findByToken);
    return !!r && r.length < 400;
  })());
}

console.log('[2] 桥接侧接线');
ok('import 了 keyHintFor', /(?:import|export) \{ keyHintFor \} from '\.\/key-hint\.js'/.test(bridge));
ok('有 findKeyByAgentToken 反查', /const findKeyByAgentToken = \(token\) =>/.test(bridge));
ok('反查用定长比较 tokenEq', /findKeyByAgentToken[\s\S]{0,400}?tokenEq\(token, st\.agentToken\)/.test(bridge));
ok('readBody 记下 lastJsonBody', /lastJsonBody = val;/.test(bridge));
ok('sendJson 在 403「agent token 无效」处翻译', /status === 403 && obj && obj\.error === 'agent token 无效'/.test(bridge));
ok('翻译结果带 keyHint 标记', /obj = \{ ok: false, error: hint, keyHint: true \}/.test(bridge));
ok('key 从 body.key / body.groupId / query 三处取', /lastJsonBody\?\.key \?\? lastJsonBody\?\.groupId/.test(bridge));

console.log('[3] 提示词必须明写【会话 key】');
ok('有 sessionKeyTokenLinesV2', /function sessionKeyTokenLinesV2\(key\)/.test(bridge));
// 2026-12-22：原来断言写死「调用 qq_send_message」，7f37aeb 工具族换代（qq_send_message → qq_say）后
// 这里成了真红，而本文件当时不在 coverage-gate 的 TEST_FILES 里，CI 从不跑它，红了一直没人看见。
// 断言只留「原样插值 ${key}」+「（调用 X 时」的形状，不绑具体工具名——否则每次工具换代都要改一遍。
ok('该函数输出【会话 key】原样值', /【会话 key】\$\{key\}（调用 [a-z_]+ 时/.test(bridge));
ok('该函数同一行点名「不要填 group:群号」', /不要填「group:群号」这类格式样例/.test(bridge));
// 2026-12-06：原来从全文第一次出现 buildWakePromptV2 开始找 2200 字。
// 但文件前面多处注释提到这个名字（如 witLine 注释），锚点落在注释上，
// 距离真正的函数体几万字符，永远找不到函数体里的调用。改成锚定函数定义。
ok('buildWakePromptV2 用它', /function buildWakePromptV2\([^)]*\)[\s\S]{0,8000}?sessionKeyTokenLinesV2\(key\)/.test(bridge));
ok('buildWakeReminderPromptV2 用它（21:38 那条没 key 的收尾提醒）', /buildWakeReminderPromptV2[\s\S]{0,900}?sessionKeyTokenLinesV2\(key\)/.test(bridge));
ok('后台控制端提醒也带 key', /【会话 key】\$\{key\}（调工具时 key 参数/.test(bridge));
ok('令牌行只剩 sessionKeyTokenLinesV2 一处手写（口径统一）', (() => {
  const hits = bridge.split('【会话令牌】${st.agentToken}').length - 1;
  if (hits !== 1) return false;
  // 拆分后工厂在 bridge-session-key-token-lines-v2.js，薄包装在 stage-02b；锚点认工厂函数。
  const fnAt = bridge.indexOf('function sessionKeyTokenLinesV2');
  const at = bridge.indexOf('【会话令牌】${st.agentToken}');
  return fnAt > 0 && at > fnAt;
})());

console.log('[4] key-hint.js 自身');
ok('模块注释写清事故根因', /格式样例/.test(hintSrc) && /agent token 无效/.test(hintSrc));
ok('key 形状白名单只认 group:/private: + 数字', /\^\(group\|private\):\\d\+\$/.test(hintSrc));

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
