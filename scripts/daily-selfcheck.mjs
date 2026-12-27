// daily-selfcheck.mjs — 每天一眼：出口有没有退回、压缩有没有卡、她那一页自己撑起来没有。
// 只读不写。用法：node daily-selfcheck.mjs   输出 5 行以内，没有新情况就直说"没新情况"。
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const STATE = '/srv/\qq-bridge\\state';
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

function readJsonl(path) {
    if (!existsSync(path))
        return [];
    const out = [];
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
        if (!line.trim())
            continue;
        try {
            out.push(JSON.parse(line));
        }
        catch { }
    }
    return out;
}
const fresh = (rows) => rows.filter(r => now - Date.parse(r.at ?? '') <= DAY);

const compaction = fresh(readJsonl(`${STATE}\\compaction-events.jsonl`));
const ok = compaction.filter(r => r.outcome === 'ok').length;
const fail = compaction.filter(r => r.outcome === 'fail').length;
const tokens = compaction.filter(r => r.outcome === 'ok').reduce((sum, r) => sum + (Number(r.tokens) || 0), 0);
const lines = [];

if (!compaction.length)
    lines.push('压缩：24 小时内没触发过（要么没到阈值，要么一直没忙起来）');
else {
    const rate = ok + fail ? Math.round((fail / (ok + fail)) * 100) : 0;
    lines.push(`压缩：24h 成功 ${ok} 次 / 失败 ${fail} 次（失败率 ${rate}%），压掉约 ${Math.round(tokens / 1000)}K tokens`
        + (fail ? `；最近一次失败：${compaction.filter(r => r.outcome === 'fail').at(-1).error?.slice(0, 60) ?? ''}` : ''));
}

const fallback = fresh(readJsonl(`${STATE}\\outbound-fallback.jsonl`));
lines.push(fallback.length
    ? `出口：24h 退回老通道 ${fallback.length} 次；最近一次「${fallback.at(-1).error?.slice(0, 50) ?? ''}」`
    : '出口：24h 没有退回，共用发送层一直在正常发');

const { judge } = await import(pathToFileURL('D:/qq-bridge/scripts/check-scaffold-retire.mjs').href);
const pagePath = '/srv/\agent-data\\.dsh\\worlds\\default\\room\\认识\\我会的本事.md';
const verdict = judge(existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '');
lines.push(verdict.ready
    ? `脚手架：她那一页已经自己撑起来了（条目 ${verdict.entries} / 日期 ${verdict.days} / 字数 ${verdict.chars}），可以撤`
    : `脚手架：还早（条目 ${verdict.entries} / 日期 ${verdict.days} / 字数 ${verdict.chars}）`);

const sentPage = '/srv/\agent-data\\.dsh\\worlds\\default\\room\\认识\\我递出去的东西.md';
if (existsSync(sentPage)) {
    const hours = ((now - statSync(sentPage).mtimeMs) / 3600000).toFixed(1);
    lines.push(`她最近一次递东西：${hours} 小时前`);
}

// —— 会话清理：体积 / 搬家模式 / 上次清理距今（2026-12-17 增）——
// 为什么：这三层以前只有日志可看，配置被手改成 dry、或清理 job 掉线，肉眼发现不了。
function lastLine(p) {
    if (!existsSync(p))
        return '';
    return readFileSync(p, 'utf8').trim().split(/\r?\n/).at(-1) ?? '';
}
const sgLine = lastLine('/srv/\qq-bridge\\logs\\dsh-session-size-guard.log');
const sg = /(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+ok .*?n=(\d+).*?total=([\d.]+)MB/.exec(sgLine);
let moveMode = '?';
try {
    moveMode = JSON.parse(readFileSync('/srv/\qq-bridge\\state\\dsh-auto-move-config.json', 'utf8')).mode ?? '?';
}
catch { }
if (sg) {
    const sgHours = ((now - Date.parse(sg[1])) / 3600000).toFixed(1);
    const mvLine = lastLine('/srv/\qq-bridge\\logs\\dsh-session-auto-move.log');
    const mvNote = /没有会话到软线/.test(mvLine) ? '没到软线' : /搬/.test(mvLine) ? '有动作' : '无记录';
    lines.push(`会话：${sg[2]} 个 / ${sg[3]}MB（体积观测 ${sgHours} 小时前）；搬家模式=${moveMode}，最近一次判断：${mvNote}`);
}
else {
    lines.push('会话：还没读到体积台账（size-guard 没跑过？）');
}

// 配置漂移：期望值写死在这里，被改成 dry/off 就是漂移（手改一次没人发现，就会「以为在清、其实只看」）。
const EXPECT_MOVE_MODE = 'exec';
if (moveMode !== EXPECT_MOVE_MODE)
    lines.push(`搬家：⚠ 模式=${moveMode}，期望 ${EXPECT_MOVE_MODE} —— 配置漂移，去 state\\dsh-auto-move-config.json 改回`);

// 归档区保留：只报数、不删。社区常规做法是 age 分层 + 体积上限 + 删之前先看得见，本机先走到「看得见 + 阈值」这一步。
function dirStat(root) {
    let files = 0;
    let bytes = 0;
    const walk = (d) => {
        let ents = [];
        try {
            ents = readdirSync(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of ents) {
            const p = `${d}\\${e.name}`;
            if (e.isDirectory())
                walk(p);
            else {
                files++;
                try {
                    bytes += statSync(p).size;
                }
                catch { }
            }
        }
    };
    walk(root);
    return { files, mb: bytes / 1048576 };
}
const ARC_HOME = '/home/user\\.dsh';
let buckets = [];
try {
    buckets = readdirSync(ARC_HOME, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^_archive-sessions-\d{6}$/.test(e.name))
        .map((e) => ({ name: e.name.slice(-6), ...dirStat(`${ARC_HOME}\\${e.name}`) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}
catch { }
const arcMb = buckets.reduce((s, b) => s + b.mb, 0);
lines.push(`归档：${arcMb.toFixed(0)}MB / ${buckets.reduce((s, b) => s + b.files, 0)} 个文件`
    + (buckets.length ? `（${buckets.map((b) => `${b.name} ${b.mb.toFixed(0)}MB`).join('、')}）` : '（还没有归档桶）')
    + (arcMb > 1024 ? '；⚠ 超 1GB，该定保留期：先压缩最老月份，别直接删' : '；未到 1GB，只报数不删'));

const cleans = readJsonl('/srv/\qq-bridge\\state\\session-clean.log');
const lastClean = cleans.at(-1);
if (!lastClean) {
    lines.push('清理：一次都没跑过');
}
else {
    const ch = ((now - Date.parse(lastClean.at)) / 3600000).toFixed(1);
    const moved = (lastClean.movedExpired || 0) + (lastClean.movedArchived || 0);
    lines.push(`清理：最近一次 ${ch} 小时前 ok=${lastClean.ok} fail=${lastClean.fail}，挪走 ${moved} 个，还剩 ${lastClean.remainingSessionDirs} 个目录`
        + (lastClean.days ? `（口径 ${lastClean.days}）` : '')
        + (ch > 30 ? '；⚠ 超 30 小时没跑，去查 session-auto-clean 这个 job' : ''));
}

// —— 闪窗：计划任务里有没有直跑控制台程序的（2026-12-19 增）——
// 为什么：以登录用户跑的计划任务直跑 powershell/node 必然闪一次黑窗，且不报错不写日志，
// 只能靠判据兜住。判据本体在 scripts/check-task-windows.ps1（COM 枚举，0 个才 exit 0）。
// 只报数不改任何任务；这条永远不抛错，查不到就说查不到。
try {
  const pwsh = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File',
    'D:/qq-bridge/scripts/check-task-windows.ps1', '-Json'],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const raw = String(pwsh.stdout || '').trim();
  const arr = raw ? JSON.parse(raw) : [];
  const list = Array.isArray(arr) ? arr : [arr];
  lines.push(list.length
    ? `闪窗：${list.length} 个计划任务直跑控制台程序（会闪黑窗）：${list.map((t) => t.name).slice(0, 4).join('、')}；改 wscript 隐藏包装`
    : '闪窗：计划任务全部走隐藏包装，没有直跑控制台的');
} catch (e) {
  lines.push(`闪窗：巡检没跑成（${String(e?.message ?? e).slice(0, 40)}），不影响其它项`);
}

// —— 回归绑定：图书馆 regress 有没有「声明了但脚本找不到」的（2026-12-19 增）——
// 为什么：25 条「脚本不存在」假红挂了很久没人看见，因为 regress 只在人手动跑。
// 只报数不修；120s 超时，跑不成也只说没跑成，不抛错。
try {
  const kb = spawnSync('node', ['/home/user/.workbuddy/kb/kb-library.mjs', 'regress'],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  const out = String(kb.stdout || '');
  const bad = (out.match(/✗/g) || []).length;
  lines.push(bad
    ? `回归绑定：${bad} 条声明了回归却找不到脚本（node ~/.workbuddy/kb/kb-library.mjs regress 看清单）`
    : '回归绑定：全部有效（脚本都在；只查存在性，真跑要 --run）');
} catch (e) {
  lines.push(`回归绑定：没跑成（${String(e?.message ?? e).slice(0, 40)}），不影响其它项`);
}

console.log(lines.join('\n'));
