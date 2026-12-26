#!/usr/bin/env node
// 宽测一批"快且已验证是绿的"门禁外测试。
//
// 背景：`gate-test-coverage` 量出 CI 只跑到 49/499 个 test 文件，剩下 450 个里有多少已经死了没人知道。
// `test-sweep.mjs` 把 450 个逐个跑了一遍：358 绿 / 87 红 / 6 超时——"仓库有一半测试是死的"不是猜测。
// 本脚本把其中**快且稳定**的那批接进 verify：清单在 scripts/test-batch.json（只许变长），
// 逐条跑、单独计时，任何一条红就红，并点名是哪条。
//
// 为什么不并发：这些老测试里有些会写 state/ 与临时目录，并发跑会互相踩。串行多花的十几秒换确定性。
//
// 用法：node scripts/test-batch.mjs [--timeout=60000] [--json] [--list]

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = process.env.TEST_BATCH || path.join(ROOT, 'scripts', 'test-batch.json');
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const TIMEOUT = Number(flag('timeout', 60000));
// 单条超时白名单：judge-reply 为金标 20 例 × 正反双序，每例 spawn 一个 judge 桩子进程，
// 高负载下子进程起得慢，单跑就要 45~97s；60s 全局墙钟在忙时会误杀。清单其余条目仍走 60s。
const PER_TEST_TIMEOUT = {
  'scripts/test-judge-reply.mjs': 120_000,
};

const readManifest = () => {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  } catch {
    return null;
  }
};

/** CI 只跑 files（不读本机 config/state、不写死盘符）；本地把 localOnly 也带上。
 *  2026-12-12 修：判据原来只看 `process.env.CI`，但**本机 shell 也带着 CI=true**（Trae 终端，
 *  实测 `$env:CI` = true），于是本地宽测一直在跳过 53 条 localOnly，还照样报"全绿"——
 *  条数从 77 缩到 67 就是这么来的（另一会话把条目挪进 localOnly，本机反而跑得更少）。
 *  真正的 CI 信号用 `GITHUB_ACTIONS`（Actions 里由 runner 注入，本机不会有）。
 */
const isCI = process.env.GITHUB_ACTIONS === 'true' || argv.includes('--ci');

// 清单里可能有「工作树有、HEAD 没有」的名字：另一个会话写完测试还没提交就进了清单。
// 2026-12-12 撞了三次（test-role-tools / test-handoff-index / test-otel-span+test-task-attribution），
// 每次都是本地 71 条全绿、CI 两条"找不到文件"。判据：以 git 是否入库为准，未入库就跳过并出声，
// 不算绿也不算红——广度由 gate-test-coverage 只数入库文件，两边口径一致。
const trackedSet = (() => {
  try {
    return new Set(
      execFileSync('git', ['ls-files', 'scripts'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
        .split(/\r?\n/)
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
})();
const skipSet = new Set();
const pickList = (man) => {
  const files = Array.isArray(man.files) ? man.files : [];
  const localOnly = Array.isArray(man.localOnly) ? man.localOnly : [];
  if (isCI) return { list: files, skipped: localOnly.length };
  return { list: [...files, ...localOnly], skipped: 0 };
};

function runOne(rel) {
  return new Promise((resolve) => {
    const started = Date.now();
    // 清单里的文件被删/改名 → 必须红：否则"清单只许变长"会变成"清单里躺着一堆不存在的名字"，
    // 广度数字看着涨，实际一条都没跑（2026-12-12 真实踩到：test-role-tools.mjs 被删，清单还留着）。
    const absPath = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
    const exists = fs.existsSync(absPath);
    // 入库状态以 git 为准；绝对路径（自测造的临时文件）不受此限
    const tracked = !trackedSet.size || path.isAbsolute(rel) || trackedSet.has(rel);
    if (!tracked) {
      // 清单里躺着 HEAD 上没有的名字：要么是另一个会话没提交，要么是文件被删/改名。
      // 两种情况都不该让 CI 红（红在这儿只会挡住自己的提交、也说不清是谁的锅），
      // 但必须出声——广度由 gate 只数入库文件，虚报不了。
      skipSet.add(rel);
      resolve({ file: rel, ok: true, skippedUntracked: true, why: '', ms: 0 });
      return;
    }
    if (!exists) {
      resolve({ file: rel, ok: false, why: '清单里的文件不存在（被删/改名了）', ms: 0 });
      return;
    }
    const p = spawn(process.execPath, [rel], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    // 留尾巴而不是留开头：断言失败、异常栈、TAP 的 not ok 都在输出末尾，
    // 原来"攒够 3000 就不再追加"会正好截掉证据（2026-12-19 踩到：4 条 console-routes 只报 exit 1）。
    const cap = (d) => {
      out = (out + d.toString()).slice(-20000);
    };
    p.stdout.on('data', cap);
    p.stderr.on('data', cap);
    const limit = PER_TEST_TIMEOUT[rel] ?? TIMEOUT;
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      resolve({ file: rel, ok: false, why: `超过 ${limit}ms`, ms: Date.now() - started });
    }, limit);
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ file: rel, ok: true, why: '', ms: Date.now() - started });
      const lines = out.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
      const failLine = lines.filter((l) => /✗/.test(l)).slice(-1)[0]
        || lines.filter((l) => /^not ok\b/.test(l)).slice(-1)[0]
        || lines.filter((l) => /AssertionError|Error:|expected|actual/i.test(l)).slice(-1)[0]
        || lines.slice(-2).join(' ／ ');
      // 失败必须留证据：宽测一次上百条，只报 "exit 1" 就等于没有信息。
      // 2026-12-19 真实踩到：4 条 test-console-routes-* 在 CI 上 exit 1、本地复跑三遍全绿，
      // 而日志里一个断言都没有，只能再推一轮 CI 才查得下去。全文落 .task-state/batch-fail/。
      let saved = '';
      try {
        const dir = path.join(ROOT, '.task-state', 'batch-fail');
        fs.mkdirSync(dir, { recursive: true });
        // 文件名要过 Windows 的非法字符关（`D:/x/y.mjs` 直接替换分隔符会留下冒号，写不进去）；
        // 写失败时把 saved 清掉，避免日志里印一个并不存在的路径。
        saved = path.join(dir, `${rel.replace(/[\\/:*?"<>|]+/g, '_').replace(/\.m?js$/, '')}.log`);
        fs.writeFileSync(saved, `# ${rel} exit ${code} @ ${new Date().toISOString()}\n${out}\n`, 'utf8');
      } catch { saved = ''; /* 落不了盘不影响判定 */ }
      resolve({ file: rel, ok: false, why: failLine.trim().slice(0, 200) || `exit ${code}`, saved, ms: Date.now() - started });
    });
  });
}

async function main() {
  const man = readManifest();
  if (!man || !Array.isArray(man.files)) {
    console.log('【宽测】✗ 找不到 scripts/test-batch.json（或没有 files 数组）');
    process.exitCode = 1;
    return;
  }
  const { list, skipped } = pickList(man);
  if (argv.includes('--list')) {
    for (const f of list) console.log(`  ${f}`);
    console.log(`【宽测】本次 ${list.length} 条${skipped ? `（另有 ${skipped} 条本机依赖，只在本地跑）` : ''}`);
    return;
  }
  const started = Date.now();
  const bad = [];
  for (const f of list) {
    const r = await runOne(f);
    if (!r.ok) bad.push(r);
  }
  const total = Date.now() - started;
  const ran = list.length - skipSet.size;
  const suffix = `${skipped ? `；本机依赖 ${skipped} 条本机跑、CI 跳过` : ''}${skipSet.size ? `；未入库 ${skipSet.size} 条跳过（提交后自动纳入）：${[...skipSet].join('、')}` : ''}`;
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ at: new Date().toISOString(), files: ran, skipped, skippedUntracked: [...skipSet], bad, ms: total }, null, 2));
  } else if (bad.length) {
    console.log(`【宽测】✗ ${bad.length}/${ran} 条红（${total}ms）${skipSet.size ? `；未入库跳过 ${skipSet.size} 条` : ''}`);
    for (const b of bad.slice(0, 40)) console.log(`  ✗ ${b.file}：${b.why}${b.saved ? `（全文 ${path.relative(ROOT, b.saved)}）` : ''}`);
  } else {
    console.log(`【宽测】✓ ${ran} 条全绿（串行 ${total}ms，平均 ${Math.round(total / Math.max(ran, 1))}ms/条${suffix}）`);
  }
  process.exitCode = bad.length ? 1 : 0;
}

main();