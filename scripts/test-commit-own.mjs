#!/usr/bin/env node
// commit-own v2 的集成测试（2026-12-12）：证明"提交是临界区事务"不是口号
//   ① 隔离：共享 index 里有别人的暂存时，本单提交只含本单文件，别人的暂存原封不动
//   ② 不回退：别人先提交推进了 HEAD，本单提交仍基于最新 HEAD（旧索引回退别人改动 = 事故）
//   ③ 不丢单：两个 commit-own 并发提交，两单都在 log 里（v1 会静默丢一单）
//   ④ 封死裸提交：整索引提交代码文件 → 钩子拒绝；带 COMMIT_BATCH 声明 → 放行
// 用临时 git 仓库跑，不碰真实仓库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMMIT_OWN = path.join(ROOT, 'scripts', 'commit-own.mjs');
const GATE_SRC = path.join(ROOT, 'scripts', 'lease-commit-gate.mjs');
// 2026-12-22 修：以前这里调裸 `git`。本机 git 不在 PATH（只有 /srv/tools\Git2\cmd\git.exe），
// spawnSync 直接 ENOENT，返回对象连 stdout 都没有 → 第 79 行 `.stdout.split` 抛 TypeError，
// 整套用例一行断言都没跑就崩了（等于「测试绿不绿」没人知道）。现在先试裸 git，不行退回已知路径。
const GIT_BIN = (() => {
  if (!spawnSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }).error) return 'git';
  for (const p of ['/srv/\tools\\Git2\\cmd\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe']) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('找不到 git：装一个或把 git 放进 PATH');
})();
let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

// ⑥ 模式串冻结（2026-12-24，审查建议 machine-rules.mjs:37 抽公共片段后补的保险）：
// privacy-scan 的存量豁免按「规则名 + 模式串」登记指纹，模式串差一个字符就把 394 处老命中
// 全判成"新增"、整条推送链被挡（实测过）。所以抽片段可以，拼出来的串必须逐字节等于原字面量。
{
  const { machineRules } = await import('./lib/machine-rules.mjs');
  const me = String(os.userInfo().username || '').trim();
  const rules = machineRules();
  // 2026-12-24：按 id 取（与 machineRuleSet 同一口径）。原来按 name 里的中文子串找，
  // 谁把名字改顺口这条就误红/误绿；name 只给人看，机器取用一律走 id。
  const win = rules.find((r) => r.id === 'dir');
  const gb = rules.find((r) => r.id === 'dir-gitbash');
  const esc = me.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  ok('两条目录规则都还在（按 id 取，改名不会在这里误红）', Boolean(win && gb), `win=${!!win} gb=${!!gb}`);
  ok('盘符形态模式串仍是冻结字面量',
    win?.pattern === `[A-Za-z]:[\\\\/]+Users[\\\\/]+${esc}(?![0-9A-Za-z_])`, win?.pattern ?? '');
  ok('Git Bash 变体模式串未被改动',
    gb?.pattern === `[\\\\/][A-Za-z][\\\\/]+Users[\\\\/]+${esc}(?![0-9A-Za-z_])`, gb?.pattern ?? '');
  ok('裸 /Users/<名> 故意不收（避免 macOS 文档整片误报）',
    !rules.some((r) => String(r.pattern).startsWith('[\\\\/]+Users')),
    rules.map((r) => r.pattern).join(' | '));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-own-'));
const repo = path.join(tmp, 'repo');
const w = (rel, text) => {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, {
  cwd: repo,
  encoding: 'utf8',
  // 身份走环境变量，省两次 git config 进程（宽测 SLO 按秒算）
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  ...opts,
});
const git = (args, opts) => run(GIT_BIN, args, opts);
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;

try {
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'handoff', 'batches'), { recursive: true });
  git(['init', '-q']);
  git(['config', 'core.hooksPath', '.githooks']);
  fs.copyFileSync(GATE_SRC, path.join(repo, 'scripts', 'lease-commit-gate.mjs'));
  // 前三个用例验证的是提交事务本身，钩子先放行（省掉每单一次 node 启动）；
  // 第 ④ 个用例要验"裸提交被封"，到那时再把真钩子装上。
  w('.githooks/pre-commit', '#!/bin/sh\nexit 0\n');

  w('scripts/a.mjs', 'a1\n');
  w('scripts/b.mjs', 'b1\n');
  w('scripts/c.mjs', 'c1\n');
  w('scripts/foreign.mjs', 'f1\n');
  git(['add', '-A']);
  git(['commit', '-q', '--no-verify', '-m', 'init']);

  const leases = path.join(tmp, 'leases.json');
  fs.writeFileSync(leases, JSON.stringify({
    leases: [{ files: ['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs', 'scripts/foreign.mjs'].map((f) => path.join(repo, f)) }],
  }));
  const env = {
    ...process.env,
    COORD_LEASES: leases,
    COMMIT_ROOT: repo,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const batch = (name, files) => {
    fs.writeFileSync(path.join(repo, 'handoff', 'batches', `${name}.json`),
      JSON.stringify({ batch: name, owner: 'test', date: '2026-12-12', theme: 't', files }, null, 2));
  };
  const commitOwn = (name, msg, extraEnv = {}) =>
    spawnSync(process.execPath, [COMMIT_OWN, '--batch', `handoff/batches/${name}.json`, '-m', msg], { cwd: repo, encoding: 'utf8', env: { ...env, ...extraEnv } });

  // ① 隔离：别人的暂存不被带走
  batch('batch-a', ['scripts/a.mjs']);
  w('scripts/a.mjs', 'a2\n');
  w('scripts/foreign.mjs', 'f2\n');
  git(['add', 'scripts/foreign.mjs']);          // 模拟另一会话的暂存
  const r1 = commitOwn('batch-a', 'feat(a): only a');
  const lastFiles = git(['show', '--name-only', '--format=', 'HEAD']).stdout.split('\n').filter(Boolean);
  ok('本单提交成功', r1.status === 0, out(r1).slice(-400));
  // 断言跟着 12-23 的口径改：清单现在**随本笔一起入库**（commit-own 把它写进 manifest.files 并加进 todo），
  // 所以本笔正确内容是「a.mjs + 它自己的清单」两个文件。老断言要的是恰好 1 个，从那天起就一直是红的
  // ——不是本单引入（HEAD 上 commit-own 与这条断言同时存在，跑起来就是红的）。
  const okIso = lastFiles.length === 2
    && lastFiles.includes('scripts/a.mjs')
    && lastFiles.every((f) => f === 'scripts/a.mjs' || f === 'handoff/batches/batch-a.json');
  ok('提交只含本单文件 + 自己的清单', okIso, JSON.stringify(lastFiles));
  const leftStaged = git(['diff', '--cached', '--name-only']).stdout.split('\n').filter(Boolean);
  ok('别人的暂存原封不动', leftStaged.length === 1 && leftStaged[0] === 'scripts/foreign.mjs', JSON.stringify(leftStaged));

  // ② 不回退：别人先提交推进 HEAD 后，本单仍基于最新 HEAD
  fs.writeFileSync(path.join(repo, 'handoff', 'batches', 'batch-b.json'),
    JSON.stringify({ batch: 'batch-b', owner: 'test', date: '2026-12-12', theme: 't', files: ['scripts/b.mjs'] }, null, 2));
  w('scripts/b.mjs', 'b2\n');
  git(['commit', '--no-verify', '-q', '-m', 'fix(b): someone else', '--', 'scripts/b.mjs']);
  w('scripts/a.mjs', 'a3\n');
  const r2 = commitOwn('batch-a', 'fix(a): after head moved');
  const bInHead = git(['show', 'HEAD:scripts/b.mjs']).stdout.trim();
  ok('HEAD 推进后的本单提交成功', r2.status === 0, out(r2).slice(-400));
  ok('没有回退别人已提交的 b.mjs', bInHead === 'b2', bInHead);

  // ③ 并发：两单都活下来
  batch('batch-b2', ['scripts/b.mjs']);
  batch('batch-c', ['scripts/c.mjs']);
  w('scripts/b.mjs', 'b3\n');
  w('scripts/c.mjs', 'c3\n');
  const spawnOwn = (name, msg) => spawn(process.execPath, [COMMIT_OWN, '--batch', `handoff/batches/${name}.json`, '-m', msg], { cwd: repo, env, windowsHide: true });
  const exits = await Promise.all([spawnOwn('batch-b2', 'feat(b): concurrent b'), spawnOwn('batch-c', 'feat(c): concurrent c')]
    .map((p) => new Promise((res) => p.on('exit', (code) => res(code)))));
  const subjects = git(['log', '--format=%s', '-6']).stdout;
  ok('并发两单退出码都是 0', exits.every((c) => c === 0), JSON.stringify(exits));
  ok('并发两单都没丢', /concurrent b/.test(subjects) && /concurrent c/.test(subjects), subjects);

  // ④ 封死整索引提交（先把 foreign 的陈旧暂存清掉，只留本单）
  w('.githooks/pre-commit', '#!/bin/sh\nexec node scripts/lease-commit-gate.mjs --staged --batches-dir handoff/batches\n');
  git(['reset', '-q', '--', 'scripts/foreign.mjs']);
  w('scripts/c.mjs', 'c4\n');
  git(['add', 'scripts/c.mjs']);
  const bare = git(['commit', '-m', 'chore(c): bare commit'], { env });
  // 2026-12-24 修：断言原本写死「整索引提交」，可是钩子现在挂了两道闸（批次清单闸在前、整索引闸在后），
  // 裸提交会先被清单闸拦下，文案变成「代码/配置提交必须挂清单」。闸序不该由测试钉死，这里只断言
  // 两件确定的事：① 裸提交被拒；② 拒绝理由指向清单机制（两种文案都含「清单」）。
  ok('裸 git commit 代码文件 → 钩子拒绝', bare.status !== 0 && /清单/.test(out(bare)), out(bare).slice(-300));
  batch('batch-c2', ['scripts/c.mjs']);
  const declared = git(['commit', '-m', 'chore(c): declared batch'], { env: { ...env, COMMIT_BATCH: 'handoff/batches/batch-c2.json' } });
  ok('带 COMMIT_BATCH 声明 → 放行', declared.status === 0, out(declared).slice(-300));

  // ⑤ 批次档案里的本机家目录，提交前就地脱敏（2026-12-24）
  //    事由：出口闸要到镜像推送那一刻才拦，一拦全仓都推不上去；所以在入库口把它换成占位符。
  fs.writeFileSync(leases, JSON.stringify({
    leases: [{ files: ['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs', 'scripts/foreign.mjs', 'scripts/d.mjs'].map((f) => path.join(repo, f)) }],
  }));
  w('scripts/d.mjs', 'd1\n');
  // 夹具必须用**真用户名**：脱敏只认运行环境推算出的那个名字（别人家的路径不是本机私料，不能乱改）
  const me = String(os.userInfo().username || '');
  fs.writeFileSync(path.join(repo, 'handoff', 'batches', 'batch-d.json'), JSON.stringify({
    batch: 'batch-d', owner: 'test', date: '2026-12-24', theme: 't', files: ['scripts/d.mjs'],
    verify: `扫 /home/user/.workbuddy 与 /home/user\\x 零命中；又扫 ${me} 也零命中`,
  }, null, 2));
  const r5 = commitOwn('batch-d', 'chore(d): leaky text');
  const dInHead = git(['show', 'HEAD:handoff/batches/batch-d.json']).stdout;
  ok('含家目录的批次档案也能提交', r5.status === 0, out(r5).slice(-300));
  const rePath = new RegExp(`Users[\\\\/]+${me.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  ok('入库后档案里不再有本机家目录（正/反斜杠那处）', me.length >= 3 ? !rePath.test(dInHead) : true, dInHead.slice(0, 300));
  ok('家目录都换成了占位符（两处）', (dInHead.match(/<用户目录>/g) || []).length >= 2, dInHead.slice(0, 300));
  ok('入库后档案里不再有裸用户名', me.length >= 3 ? !dInHead.includes(me) && /<本机用户名>/.test(dInHead) : true, dInHead.slice(0, 300));
  ok('脱敏时打印了一行说明（不静默改文件）', /已换成占位符/.test(out(r5)), out(r5).slice(-200));

  // ⑥ docs/ 也走同一套脱敏（2026-12-24 扩范围）：镜像出口闸会扫整棵树，
  //    docs/archive 那篇 IMPROVEMENT_REPORT 就带着旧路径把推送挡过一次。
  //    注：`*.patch` 故意不在范围里（改了字就不能 git apply），所以这里不测 patch。
  fs.writeFileSync(leases, JSON.stringify({
    leases: [{ files: ['scripts/a.mjs', 'scripts/d.mjs', 'docs/x.md'].map((f) => path.join(repo, f)) }],
  }));
  w('scripts/d.mjs', 'd2\n');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'x.md'), `报告写在 /home/user/notes 里，作者 ${me}\n`, 'utf8');
  fs.writeFileSync(path.join(repo, 'handoff', 'batches', 'batch-e.json'), JSON.stringify({
    batch: 'batch-e', owner: 'test', date: '2026-12-24', theme: 't', files: ['scripts/d.mjs', 'docs/x.md'], verify: 'x',
  }, null, 2));
  const r6 = commitOwn('batch-e', 'chore(e): docs leak');
  const docsInHead = git(['show', 'HEAD:docs/x.md']).stdout;
  ok('docs/ 里的家目录也换成占位符', me.length >= 3 ? /<用户目录>/.test(docsInHead) && !docsInHead.includes(`${me}/notes`) : true, docsInHead.slice(0, 200));
  ok('docs/ 里的裸用户名也换掉', me.length >= 3 ? !docsInHead.includes(me) : true, docsInHead.slice(0, 200));
  ok('docs 那笔也提交成功', r6.status === 0, out(r6).slice(-300));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} commit-own 事务 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
