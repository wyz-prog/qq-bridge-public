// 部署默认模型的「钉值」与「切断回写」两条链路（2026-11-15）
//
// 为什么单独立一个用例：
//   这两件事都靠**字节级/行级**操作完成，肉眼看不出来，一旦有人改了原文案
//   （改错别字、换 provider 名、DSH 升级换了压缩后的写法），脚本会静默失去作用，
//   而现场表现只是「默认模型过一会儿又变回群聊链头档」—— 排查成本极高。
//   所以把三条不变量钉住：
//     ① pin 只改 agent-default-model 块，绝不误伤同文件里别的插件的 provider/model；
//     ② asar 补丁的原文/替换**严格等长**（不等长会让 asar 里后面所有条目 offset 失效）；
//     ③ 重启脚本里「钉默认模型」必须排在 profile 守卫**之后**（守卫会从快照补写
//        cordis.patch.yml，先钉会被它盖掉）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const PIN = path.join(ROOT, 'scripts', 'pin-dsh-default-model.mjs');
const ASAR_PATCH = path.join(ROOT, 'scripts', 'patch-dsh-asar-default-model.mjs');
const RESTART = path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs');
// 2026-12-18：restart-dsh-when-idle.mjs 过体量线后按域切出，空闲噪音判定住在 dsh-idle-noise.mjs。
const NOISE = path.join(ROOT, 'scripts', 'dsh-idle-noise.mjs');

function run(script, args) {
  return execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
}

// ── ① pin 的作用域 ────────────────────────────────────────────────────────────
console.log('pin-dsh-default-model 只动自己的块：');
const fixture = [
  '- id: llm-pi-ai',
  "  name: '@deepseek-ai/dsh-llm-pi-ai'",
  '  config:',
  '    provider: bailian',
  '    model: deepseek-v4.1-flash',
  '',
  '- id: agent-default-model',
  "  name: '@deepseek-ai/dsh-agent-default-model'",
  '  config:',
  '    provider: zhipu-vision',
  '    model: glm-4-flash-250414',
  '    reasoningEffort: low',
  '',
  '- id: ui-settings-account',
  "  name: '@deepseek-ai/dsh-client-ui-settings-account'",
  '  config:',
  '    provider: untouched',
  '    model: untouched',
  '',
].join('\n');

const tmp = path.join(os.tmpdir(), `pin-fixture-${process.pid}.yml`);
fs.writeFileSync(tmp, fixture);
try {
  run(PIN, ['--file', tmp, '--check']);
  check('--check 不改文件', fs.readFileSync(tmp, 'utf8') === fixture);

  const out = run(PIN, ['--file', tmp, '--provider', 'codearts', '--model', 'openpangu-2.0-pro', '--effort', 'low']);
  const after = fs.readFileSync(tmp, 'utf8');
  // 每次调用都重新读盘：后面还有会改文件的操作，闭包钉住旧快照会导致断言永远看到第一次的结果
  const block = (id) => {
    const lines = fs.readFileSync(tmp, 'utf8').split('\n');
    const s = lines.findIndex((l) => l.trimEnd() === `- id: ${id}`);
    let e = lines.length;
    for (let i = s + 1; i < lines.length; i += 1) if (/^- /.test(lines[i])) { e = i; break; }
    return lines.slice(s, e).join('\n');
  };
  check('目标块 provider/model 已改', /provider: codearts/.test(block('agent-default-model')) && /model: openpangu-2.0-pro/.test(block('agent-default-model')), out.trim().split('\n').slice(-1)[0]);
  check('同文件别的块 provider 未被误伤', /provider: bailian/.test(block('llm-pi-ai')));
  check('同文件别的块 model 未被误伤', /model: deepseek-v4.1-flash/.test(block('llm-pi-ai')));
  check('第三个块也未被误伤', /provider: untouched/.test(block('ui-settings-account')) && /model: untouched/.test(block('ui-settings-account')));
  check('reasoningEffort 保留', /reasoningEffort: low/.test(block('agent-default-model')));
  check('行数不变（原地替换，不新增行）', after.split('\n').length === fixture.split('\n').length, `${fixture.split('\n').length} -> ${after.split('\n').length}`);

  // --no-effort 删行
  run(PIN, ['--file', tmp, '--provider', 'codearts', '--model', 'openpangu-2.0-pro', '--no-effort']);
  check('--no-effort = 删掉该行', !/reasoningEffort/.test(block('agent-default-model')));
} finally {
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
}

// ── ② asar 补丁严格等长 ───────────────────────────────────────────────────────
console.log('patch-dsh-asar-default-model 的替换必须等长：');
{
  const src = fs.readFileSync(ASAR_PATCH, 'utf8');
  // 2026-12-03 修断言口径：asar 补丁规则已搬进 scripts/lib-asar-patches.mjs（规则唯一真源，
  // 两个 apply 脚本与 restart-dsh-when-idle.mjs 自检共用），原来这里抓的是
  // 「const ORIGINAL = '…' / HEAD / TAIL / COMMENT」四段本地常量 → 2026-12-02 改造后
  // 本地常量没了，断言恒红（假红：等长这个真正的护栏还在，脚本第 65 行仍硬拦不等长）。
  // 现在直接拿规则表本身来验：等长、.catch 链、不再写 saveSelection，三条都是真源码。
  const { RULES } = await import('./lib-asar-patches.mjs');
  const dm = RULES.find((r) => r.id === 'defaultmodel');
  check('规则清单里有 defaultmodel 规则', Boolean(dm));
  if (dm) {
    const original = dm.groups[0].from;
    const patched = dm.groups[0].to;
    check('替换对严格等长（规则表是唯一真源）',
      Buffer.byteLength(patched) === Buffer.byteLength(original),
      `${Buffer.byteLength(original)} vs ${Buffer.byteLength(patched)}`);
    check('替换串仍保留 .catch 链（避免 undefined.catch 抛错）', patched.endsWith('.catch((error) => {'));
    check('替换串不再调用 saveSelection', !patched.includes('saveSelection'));
  }
  check('补丁脚本从规则表取原文/替换（不再自带副本常量）',
    /RULE\.groups\[0\]\.from/.test(src) && /RULE\.groups\[0\]\.to/.test(src));
  check('补丁脚本保留「不等长拒绝执行」硬闸',
    /Buffer\.byteLength\(PATCHED\) !== Buffer\.byteLength\(ORIGINAL\)/.test(src));
}

// ── ③ 重启脚本里的顺序 ────────────────────────────────────────────────────────
console.log('restart-dsh-when-idle 的钉值时机：');
{
  const src = fs.readFileSync(RESTART, 'utf8');
  // 2026-12-20：profile-guard 等同构作业搬进 dsh-restart-scripts.mjs 的清单（pre/post 分组），
  // 守卫在 pre 组；主流程仍是 pre → post → 钉值 → launch()。断言改从清单读分组，不再在主文件里找脚本名。
  const { DEAD_WINDOW_JOBS } = await import('./dsh-restart-scripts.mjs');
  const guardJob = DEAD_WINDOW_JOBS.find((j) => j.node === 'dsh-profile-guard.mjs');
  const iPre = src.indexOf("group: 'pre'");
  const iPost = src.indexOf("group: 'post'");
  const iPin = src.indexOf('pin-dsh-default-model.mjs');
  const iLaunch = src.indexOf('launch();', iPin);
  check('存在钉值调用', iPin > 0);
  check('profile 守卫登记在 pre 组', guardJob?.group === 'pre');
  check('钉值排在 profile 守卫之后', !!guardJob && iPre > 0 && iPin > iPre, `pre@${iPre} pin@${iPin}`);
  check('post 组夹在 pre 与钉值之间', iPost > iPre && iPost < iPin, `pre@${iPre} post@${iPost} pin@${iPin}`);
  check('钉值排在 launch() 之前', iLaunch > iPin, `pin@${iPin} launch@${iLaunch}`);
  check('命令行为 pin 默认模型', src.includes('--pin-default-model'));
  // 2026-12-03 修断言口径：2026-12-02 改造后 asar **不再**走 hotFiles 的 mtime 判据——
  // mtime 只在「文件被换过」时变，看不见补丁还在不在，于是 DSH 升级后「补丁没打上 +
  // asar 比进程旧」会判成不需要重启 → 补丁永远补不上（现场 12-02 两个补丁都是官方原样）。
  // 现在改为独立判据：读 asar 条目按片段组判 patched/official/mixed（asarPatchStatus + allRuleStatus）。
  // 所以原断言「asar 已纳入热文件判据」方向已经反了，改成守新机制。
  check('asar 不再走 hotFiles 的 mtime 判据（12-02 改造：改判补丁在不在）',
    !/HOT_FTIMES\.push\(\{\s*/srv/s*asar/.test(src)
    && !/HOT_FTIMES\.push\(\{\s*/srv/s*asar/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'dsh-hot-files.mjs'), 'utf8')));
  check('asar 改由补丁状态判定（allRuleStatus + patchMissing）',
    /allRuleStatus\(asar\)/.test(src) && /patchMissing/.test(src));
}

// ── ④ 空闲判据不能被群成员的 chatBoost 噪音骗过 ──────────────────────────────
// 2026-11-15 踩到：群成员每十几秒聊天就会写一行 `[情绪·人] … chatBoost(...)`，
// 那是别人的消息在记账。原来按 bridge.log 的 mtime 判空闲 → mtime 永远只差
// 0.1~0.3 分钟，`--idle-minutes 5` 的窗口永远等不到，白等 4 分钟被杀掉。
console.log('restart-dsh-when-idle 的 bridge.log 判据：');
{
  // 2026-12-18：噪声表与 lastMeaningfulLineMs/newestActivityMs 一起搬到 dsh-idle-noise.mjs（按域切分），
  // 文本锚点跟着实现走（锚点漂移，不是产品退化）；断言口径不变。
  const src = fs.readFileSync(NOISE, 'utf8');
  // 2026-11-24：噪音表从 BOOST_LINE 扩成了 NOISE_LINE（9 类记账行都滤）。用例不再硬编码
  // 一份正则副本 —— 那样实现一扩表就红，且测的是副本不是实现。这里从源码里**抓真声明**。
  const noiseStart = src.indexOf('const NOISE_LINE =');
  const noiseEnd = noiseStart < 0 ? -1 : src.indexOf(".join('|'));", noiseStart);
  const noiseDecl = noiseStart < 0 || noiseEnd < 0
    ? ''
    : src.slice(noiseStart, noiseEnd + ".join('|'));".length);
  check('存在 lastMeaningfulLineMs（按行判定）', /function lastMeaningfulLineMs\(/.test(src));
  check('噪音表存在且收录 chatBoost', !!noiseDecl && noiseDecl.includes('chatBoost'));
  check('噪音表收录 [性情] 记账行（2026-11-24 扩表，本轮真因）', !!noiseDecl && noiseDecl.includes('性情'));
  check('newestActivityMs 改用行时间戳', src.includes('const logTs = lastMeaningfulLineMs();'));
  check('不再直接拿 bridge.log 的 mtime 当信号', !src.includes('touch(BRIDGE_LOG)'));
  // 2026-12-19：会话文件信号随 lib 抽取搬到了 scripts/lib-busy.mjs 的 newestSessionMtime()，
  // dsh-idle-noise.mjs 只剩注释在讲这件事。断言改为「两份拼起来必须还能看到 session.v4.jsonl.zstd
  // 这个真实文件名字面量」——守的是「还拿会话文件当忙信号」，不守它写在哪个文件。
  check('仍保留会话文件 mtime 信号',
    (src + fs.readFileSync(path.join(ROOT, 'scripts', 'lib-busy.mjs'), 'utf8')).includes("session.v4.jsonl.zstd'"));

  // 行为验算：造一份「一条 7 分钟前的真活动 + 满屏刚写的 chatBoost」的假日志。
  // 按 mtime 判会得出 ≈0 分钟（永远忙），按行判应得出 ≈7 分钟（早该重启了）。
  const fnSrc = src.slice(src.indexOf('function lastMeaningfulLineMs()'), src.indexOf('function newestActivityMs()'));
  if (!fnSrc.trim()) {
    check('能取出 lastMeaningfulLineMs 函数体', false, '切片为空，函数被改名/挪位了？');
  } else {
    const tmpLog = path.join(os.tmpdir(), `qq-bridge-fakelog-${Date.now()}.log`);
    const hms = (d) => [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0')).join(':');
    const old = new Date(Date.now() - 7 * 60000);
    // 2026-12-18 修夹具：旧夹具行「[reserved2] 唤醒 group:x（question）prompt 1 字」在 12-17 扩表后
    // 被 `唤醒 group:.*prompt` 判成纯记账噪音（不是产品退化——那行确实只是唤醒注入前的字数记账）。
    // 改用红线信号「已设置会话模型」当「7 分钟前的真活动」行（红线＝不能滤，滤掉会打断回合）。
    const rows = [`${hms(old)} [bridge] 已设置会话模型 session-abc123 -> codearts/xxx`];
    for (let i = 0; i < 20; i += 1) {
      rows.push(`${hms(new Date())} [bridge] [情绪·人] group:x 「某人」#1 chatBoost(joy+0.1)`);
    }
    // 2026-11-24 加：本轮真正把 gapMin 压死的其实是这行（每来一条消息写一次），
    // 老表只滤 chatBoost( 时它会让「已空闲」永远等不到。
    for (let i = 0; i < 20; i += 1) {
      rows.push(`${hms(new Date())} [bridge] [性情] group:x 沉淀 0 处：`);
    }
    // 2026-12-23 加：配额探针跑完回执 / 离线空流重探凭据 / 探针被上游限流，
    // 三条都是后台探针/重连记账，与回合无关；刚写也不能把空闲窗口清零。
    for (let i = 0; i < 10; i += 1) {
      rows.push(`${hms(new Date())} [bridge] [quota] 本轮探测完成：今日 12/480 次`);
      rows.push(`${hms(new Date())} [bridge] [mux] 连续 2 次空流，已丢弃旧凭据并重新探查签名密钥（下一轮重连生效）`);
      rows.push(`${hms(new Date())} [bridge] [quota] zhipu 探针被限流（不算额度问题，不隔离）：{"error":{"code":"1305"}}`);
      rows.push(`${hms(new Date())} [bridge] 自动清扫跳过：DSH 当前不可达（归档要走 DSH API，连上了下一轮会自动补上）`);
    }
    // 反向对照：这条只要一出现就代表回合在跑，绝不能被当噪音滤掉。
    // 注意**不放进假日志**——放了它就成了最新一条非噪音行，≈7 分钟就测不出来了。
    const busyLine = `${hms(new Date())} [bridge] [reserved2] 会话繁忙，暂存唤醒原因 group:x（replyCheck@seq1，原因=turnAlive）`;
    const probeLine = `${hms(new Date())} [bridge] [quota] 本轮探测完成：今日 12/480 次`;
    fs.writeFileSync(tmpLog, `${rows.join('\n')}\n`, 'utf8');
    const harness = [
      "const fs = require('fs');",
      `const BRIDGE_LOG = ${JSON.stringify(tmpLog)};`,
      noiseDecl,
      'const LOG_WINDOW = 512 * 1024;',
      fnSrc,
      `process.stdout.write(JSON.stringify({ ts: lastMeaningfulLineMs(), busy: NOISE_LINE.test(${JSON.stringify(busyLine)}), probe: NOISE_LINE.test(${JSON.stringify(probeLine)}) }));`,
    ].join('\n');
    let out = null;
    try { out = JSON.parse(execFileSync(process.execPath, ['-e', harness], { encoding: 'utf8' }).trim()); } catch { out = null; }
    const got = Number(out?.ts ?? NaN);
    const gapMin = (Date.now() - got) / 60000;
    const mtimeGap = (Date.now() - fs.statSync(tmpLog).mtimeMs) / 60000;
    check('噪音被跳过：得出 ≈7 分钟而不是 ≈0', Math.abs(gapMin - 7) < 1,
      `实测 ${gapMin.toFixed(2)} 分（mtime 口径 ${mtimeGap.toFixed(2)} 分）`);
    check('忙碌信号「会话繁忙」没被误滤', out?.busy === false, '被判成噪音了 → 会打断正在跑的回合');
    check('配额探针回执被滤为噪音', out?.probe === true, '探针记账没进噪音表 → 又会把空闲窗口清零');
    try { fs.unlinkSync(tmpLog); } catch { /* 临时文件，删不掉无所谓 */ }
  }
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
