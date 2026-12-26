// cron-memory-daily-check.mjs —— 原豆包定时任务「桥接记忆库日检（M1 记忆架构）」（23 11 * * *）的本地替代（2026-12-22）
//
// 为什么搬走：豆包定时任务每跑一次就在客户端会话里留一条汇报，7 个任务攒出几十条未读。
// 这条任务的动作是「按固定顺序跑 ~20 条只读/自修脚本 + 按阈值报结论」，判据全写在原 query 里，
// 不需要模型临场发挥，所以改成计划任务 + 脚本：
//   · 每条命令的 exit 与末行输出 → logs/memory-daily-check.log（只追加）
//   · 需要人看的（exit 非 0、或命中阈值）→ logs/cron-failures.log
// 语义完全照搬原 query，不新增判据；原 query 里禁止的（revive --apply、memory-abs-bench --freeze/--sem、
// 改 config、重启桥接、提交代码）这里一律不做。
//
// 计划任务名：QQBridge-MemoryDailyCheck（每天 11:23）
// 手工验：node /srv/qq-bridge\scripts\cron-memory-daily-check.mjs
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ROOT = 'D:/qq-bridge';
const NODE = 'D:/tools/node/node.exe';
const LOG = `${ROOT}/logs/memory-daily-check.log`;
const FAIL = `${ROOT}/logs/cron-failures.log`;
mkdirSync(dirname(LOG), { recursive: true });

const rows = [];
const need = [];   // 需要人看的
let spawnErrCount = 0;
const run = (id, args, opts = {}) => {
  const timeoutMs = opts.timeoutMs || 240000;
  const r = spawnSync(NODE, args, {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: timeoutMs,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const lines = out.split('\n').filter(Boolean);
  const tail = (lines[lines.length - 1] || '').slice(0, 200) || '（无输出）';
  // spawn 层失败（node 被挪走/无权限）与「跑太久被杀」是两回事，必须分开记。
  // 注意：spawnSync 超时时同样带 r.error（code=ETIMEDOUT、status=null、signal=SIGTERM），
  // 所以要先判超时，否则 timeout 分支永远走不到、超时还会混进 spawn 失败计数。
  const isTimeout = r.error?.code === 'ETIMEDOUT' || (r.status === null && r.signal === 'SIGTERM');
  if (!isTimeout && r.error) spawnErrCount++;
  const exit = isTimeout ? `timeout(${timeoutMs}ms)`
    : r.error ? `spawn-error(${r.error.code || r.error.message || 'spawn-failed'})`
      : r.status;
  rows.push(`${id} exit=${exit} | ${tail}`);
  // 白名单：这几条 exit=1 属「有告警」，本身就是要报出来的结论，不算脚本崩
  const warnOk = opts.warnOnExit1 && exit === 1;
  if (exit !== 0) need.push(`${id} exit=${exit}（${tail.slice(0, 120)}）${warnOk ? ' ←告警类，按结论看' : ''}`);
  return { out, exit, tail, lines };
};

// 1 体检 + 自修（exit=1 是「面板有告警」，属要报出来的结论；exit=2 才是自修写盘失败）
run('memory-upkeep --fix', ['scripts/memory-upkeep.mjs', '--fix'], { warnOnExit1: true });
// 2 注入延迟（取 recallLatency 概要；同样 exit=1 = 有告警）
run('memory-upkeep --json', ['scripts/memory-upkeep.mjs', '--json'], { warnOnExit1: true });
// 3 WAL 回收（busy 跳过属正常）
run('wal-maintain --apply', ['scripts/wal-maintain.mjs', '--apply']);
// 4~7 经验图
run('graph-extract --source=case', ['scripts/graph-extract.mjs', '--source=case', '--limit=5'], { warnOnExit1: true });
run('graph-extract --body-only', ['scripts/graph-extract.mjs', '--body-only']);
run('graph-shadow', ['scripts/graph-shadow.mjs', '--sample=5']);
const dedup = run('graph-dedup --check', ['scripts/graph-dedup.mjs', '--check'], { warnOnExit1: true });
if (/待消歧|pending/i.test(dedup.out)) {
  run('graph-dedup --apply', ['scripts/graph-dedup.mjs', '--apply']);   // 原 query 明确要求 --check 不过就 apply 一次
  run('graph-dedup --check(2)', ['scripts/graph-dedup.mjs', '--check'], { warnOnExit1: true });
}
// 8~10 池子与成分
run('tech-sync', ['scripts/tech-sync.mjs']);
run('observe-audit', ['scripts/observe-audit.mjs', '--show=0']);
run('memory-metrics', ['scripts/memory-metrics.mjs']);
// 11~15 episode（doctor / prune / stats / 影子 / 真流量影子）
run('episode --doctor', ['scripts/memory-episode-store.mjs', '--doctor'], { warnOnExit1: true });
run('episode --prune', ['scripts/memory-episode-store.mjs', '--prune']);
run('episode --stats', ['scripts/memory-episode-store.mjs', '--stats']);
run('episode-shadow', ['scripts/memory-episode-shadow.mjs'], { timeoutMs: 300000 });
run('episode --shadow-stats', ['scripts/memory-episode-store.mjs', '--shadow-stats']);
// 16~21 分布/查重/复活/兴趣/契约/拒答
run('origin-dist', ['scripts/origin-dist.mjs'], { warnOnExit1: true });
run('write-clash-audit', ['scripts/write-clash-audit.mjs', '--check'], { warnOnExit1: true });
run('revive-shadow', ['scripts/revive-shadow.mjs']);            // 只 dryRun，绝不 --apply
run('derive-interest-seeds', ['scripts/derive-interest-seeds.mjs']);
run('envelope-audit', ['scripts/envelope-audit.mjs'], { warnOnExit1: true });
run('memory-abs-bench', ['scripts/memory-abs-bench.mjs']);       // 纯字面、不联网；不跑 --freeze/--sem
// 22~23 闸口日巡（self-growth / memory-scale；体积那项由 cron-dsh-daily-digest 覆盖）
run('self-growth-report', ['scripts/self-growth-report.mjs']);
run('memory-scale', ['scripts/memory-scale.mjs']);

const stamp = new Date().toISOString();
appendFileSync(LOG, `\n===== ${stamp} 日检 ${rows.length} 项 =====\n${rows.join('\n')}\n`, 'utf8');
if (need.length) appendFileSync(FAIL, `${stamp} memory-daily-check：${need.length} 项需看 → ${need.join('；')}\n`, 'utf8');
// 正常也给一行收口，便于 grep
appendFileSync(LOG, `${stamp} 结论：${need.length ? `${need.length} 项需看（见 cron-failures.log）` : '全部 exit=0'}\n`, 'utf8');
// 23 项全部起不来（node 路径失效等）＝脚本本身没干活，不能给计划任务报 0 装成功
process.exit(spawnErrCount && spawnErrCount === rows.length ? 1 : 0);
