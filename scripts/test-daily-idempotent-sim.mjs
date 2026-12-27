// test-daily-idempotent-sim.mjs —— 两个日报脚本的「时间模拟」检查（2026-12-25）
//
// 为什么存在：日汇总与 W7 日报都改成了「按天幂等 + 一天三个触发点」，
// 但真实世界里要等一天才知道对不对（还得碰上休眠/漏跑才试得到补跑分支）。
// 这里把两个脚本原样复制到临时目录、只把日志路径换成临时路径，
// 然后手写日志内容来扮演「当天首次 / 同日第二次 / 当天只有失败行 / 隔天早上 / 目标脚本搬走」五种时间状态，
// 断言各自该跑还是该跳过。被测脚本本身的逻辑一行不改，改的只有输出落点。
//
// 跑法：node scripts/test-daily-idempotent-sim.mjs（在仓库根）
// 通过输出 PASS n/n，任一断言失败 exit=1。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

// 仓库根按本文件位置解析（不写死本机路径，Linux runner 也能跑）
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// 每轮用独立临时目录，避免固定名目录跨次跑残留上一轮日志导致假红
const SIM = mkdtempSync(join(tmpdir(), 'daily-idem-sim-'));

const utcDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
const TODAY = utcDay(0);
const YESTERDAY = utcDay(-1);
const run = (file) => spawnSync(process.execPath, [file], { encoding: 'utf8', windowsHide: true });
const lines = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
const count = (arr, pred) => arr.filter(pred).length;

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok   ${name}`); } else { fails.push(`${name} | ${detail}`); console.log(`  FAIL ${name} | ${detail}`); }
}

/**
 * 复制生产脚本到临时目录，只把「落点常量」（LOG / FAIL / DIGEST）改指临时文件。
 * 这些 const 有的用单引号、有的用模板字符串，两种都要认；替换没生效就当场抛错，
 * 免得测试悄悄对着真实台账跑（会把真文件写脏，也会让断言变成假绿）。
 */
function fork(srcName, outName, dests, extraRepls = []) {
  let s = readFileSync(join(REPO, 'scripts', srcName), 'utf8');
  s = s.replace(/const (LOG|FAIL|DIGEST) = [`'][^`']+[`'];/g, (whole, name) => {
    const target = dests[name];
    return target ? `const ${name} = '${target.replace(/\\/g, '/')}';` : whole;
  });
  for (const [name, target] of Object.entries(dests)) {
    if (!s.includes(target.replace(/\\/g, '/'))) throw new Error(`${srcName} 的 ${name} 落点没换成临时路径，拒绝开跑`);
  }
  for (const [from, to] of extraRepls) {
    if (!s.includes(from)) throw new Error(`${srcName} 的 extraRepl 未命中：${from}`);
    s = s.split(from).join(to);
  }
  const out = join(SIM, outName);
  writeFileSync(out, s, 'utf8');
  return out;
}

// ---------- W7 日报 ----------
const W7_LOG = join(SIM, 'w7-daily.log');
const W7_FAIL = join(SIM, 'w7-failures.log');
const w7 = fork('cron-w7-daily.mjs', 'w7.mjs', { LOG: W7_LOG, FAIL: W7_FAIL });
console.log('W7 日报：');

// 1. 当天首次（日志为空）→ 必须真跑，落一行 exit=0
rmSync(W7_LOG, { force: true });
ok('当天首次应真跑', run(w7).status === 0 && count(lines(W7_LOG), (l) => l.startsWith(`[${TODAY}T`) && l.endsWith('] exit=0')) === 1,
  `log=${JSON.stringify(lines(W7_LOG))}`);

// 2. 同日第二次 → 只写跳过行，不再多出 exit=0
run(w7);
ok('同日第二次应跳过', count(lines(W7_LOG), (l) => l.endsWith('] exit=0')) === 1 && count(lines(W7_LOG), (l) => l.includes('跳过重复跑')) === 1,
  `log=${JSON.stringify(lines(W7_LOG))}`);

// 3. 当天只有失败行（exit=skip）→ 视为还没出过，必须再跑一次
writeFileSync(W7_LOG, `[${TODAY}T01:07:00.000Z] exit=skip 目标脚本不在（模拟）\n`, 'utf8');
run(w7);
ok('当天只有失败行应重试', count(lines(W7_LOG), (l) => l.endsWith('] exit=0')) === 1,
  `log=${JSON.stringify(lines(W7_LOG))}`);

// 4. 隔天早上（只有昨天成功行）→ 必须跑今天这一次
writeFileSync(W7_LOG, `[${YESTERDAY}T01:07:00.000Z] exit=0\n昨天她没有新发现（模拟）\n`, 'utf8');
run(w7);
ok('隔天早上应重新出日报', count(lines(W7_LOG), (l) => l.startsWith(`[${TODAY}T`) && l.endsWith('] exit=0')) === 1,
  `log=${JSON.stringify(lines(W7_LOG))}`);

// 5. 目标脚本搬走 → exit=4、日志写 skip、失败账落一行（不能静默失败）
const w7miss = fork('cron-w7-daily.mjs', 'w7-miss.mjs', { LOG: W7_LOG, FAIL: W7_FAIL },
  [["const PEEK_FILE = 'w7-curiosity-peek.mjs';", "const PEEK_FILE = 'no-such-script.mjs';"]]);
rmSync(W7_LOG, { force: true });
rmSync(W7_FAIL, { force: true });
const missRun = run(w7miss);
ok('目标脚本缺失应 exit=4 并落失败账', missRun.status === 4 && count(lines(W7_FAIL), () => true) === 1 && count(lines(W7_LOG), (l) => l.includes('exit=skip')) === 1,
  `exit=${missRun.status} log=${JSON.stringify(lines(W7_LOG))} fail=${JSON.stringify(lines(W7_FAIL))}`);

// ---------- 日汇总 ----------
const DG = join(SIM, 'digest.md');
const DGF = join(SIM, 'digest-failures.log');
const dg = fork('cron-dsh-daily-digest.mjs', 'digest.mjs', { DIGEST: DG, FAIL: DGF });
console.log('DSH 日汇总：');

const row = (day) => `${day} 10:17 | real=1MB/1 | probe=1MB/1 | home=1MB | 家会话最近写入=${day} 07:27 | 夜间写入=有\n`;

// 6. 今天已有台账行 → 不再追加（多触发点/补跑幂等）
writeFileSync(DG, row(TODAY), 'utf8');
const r6 = run(dg);
ok('今天已有台账行应跳过', r6.status === 0 && lines(DG).length === 1,
  `status=${r6.status} lines=${JSON.stringify(lines(DG))}`);

// 7. 只有昨天那行 → 必须补今天的行
writeFileSync(DG, row(YESTERDAY), 'utf8');
run(dg);
ok('只有昨天行应补今天', lines(DG).length === 2 && lines(DG).some((l) => l.startsWith(TODAY)),
  `lines=${JSON.stringify(lines(DG))}`);

// 收尾清临时目录：放在 exit(1) 之前，失败路径也不留残渣（mkdtemp 每轮独立，不靠下一轮自清）
rmSync(SIM, { recursive: true, force: true });
console.log(`\n${fails.length ? 'FAILED' : 'PASS'} ${pass}/${pass + fails.length}`);
if (fails.length) { for (const f of fails) console.log(' - ' + f); process.exit(1); }
