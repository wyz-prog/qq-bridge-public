#!/usr/bin/env node
/**
 * test-suggestion-gate.mjs —— 建议闸（pre-commit 第 ㉙ 道）的回归。
 *
 * 闸的四种命运都要能复现，否则它不是「拦得住」就是「拦疯了」：
 *   ① 名下没有收中/收高 → 放行
 *   ② 名下收中、没登记、不在基线 → 拦（exit 1）
 *   ③ 同一条已写进基线 → 放行（存量冻结）
 *   ④ 收低不看 / 已登记 fixed 不看 → 放行
 * 铁律：认不出 sid 或没有本机账本时必须放行（宁可漏拦，也不能把别的会话堵死）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'suggestion-gate.mjs');
const node = process.execPath;
let bad = 0;
const ok = (cond, name, extra = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else { bad += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

function world({ suggestions = [], resolved = [], baseline = null, ownSid = '777', ownShas = ['abc1234'] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-'));
  const repo = path.join(dir, 'repo');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(repo, 'state'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(repo, 'state', 'own-commits.jsonl'),
    ownShas.map((s) => JSON.stringify({ sha: s.padEnd(40, '0'), short: s, sid: ownSid, msg: 'x' })).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(home, 'reviews-handoff.jsonl'),
    JSON.stringify({ at: '2026-12-24T00:00:00Z', commit: 'abc1234'.padEnd(40, '0'), sid: '', verdict: 'PASS', suggestions }) + '\n', 'utf8');
  fs.writeFileSync(path.join(home, 'resolved.jsonl'),
    resolved.map((r) => JSON.stringify(r)).join('\n') + (resolved.length ? '\n' : ''), 'utf8');
  if (baseline) fs.writeFileSync(path.join(repo, 'docs', 'suggestion-baseline.json'), JSON.stringify(baseline), 'utf8');
  return { dir, repo, home };
}

function run(w, extraArgs = []) {
  const r = spawnSync(node, [GATE, `--repo=${w.repo}`, `--home=${w.home}`, ...extraArgs], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const sug = (line, reward, what) => ({ file: 'scripts/x.mjs', line: String(line), reward, what, effort: '低' });

// ① 名下没有建议
{
  const w = world({ suggestions: [] });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0, '① 名下无建议 → 放行', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ② 名下收中、未登记、不在基线 → 拦（基线里已有本会话段，属"已过首次建基线"的正常状态）
{
  const w = world({ suggestions: [sug(10, '中', '把 X 包进 try')], baseline: { version: 2, sids: { 777: { at: null, keys: [] } } } });
  const r = run(w, ['--sid=777']);
  ok(r.code === 1 && r.out.includes('闸失败') && r.out.includes('x.mjs:10'), '② 收中未处理 → 拦并点出文件行号', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ③ 同一条已在基线 → 放行
{
  const w = world({ suggestions: [sug(10, '中', '把 X 包进 try')], baseline: { keys: ['abc1234|x.mjs|10'], sid: '777' } });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0 && r.out.includes('都在账上'), '③ 存量已冻结 → 放行', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ④a 收低不看
{
  const w = world({ suggestions: [sug(11, '低', '润色注释')] });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0, '④a 收低不进闸 → 放行', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ④b 已登记 fixed 不看
{
  const w = world({
    suggestions: [sug(12, '高', '补断言')],
    resolved: [{ sha: 'abc1234', file: 'scripts/x.mjs', line: '12', status: 'fixed', note: 'done' }],
  });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0, '④b 已登记 fixed → 放行', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ④c 判定误报 / 收益为负：登记就放行，绝不强制作
{
  const w = world({
    suggestions: [sug(17, '高', '看起来该改，其实会削弱保护')],
    resolved: [{ sha: 'abc1234', file: 'scripts/x.mjs', line: '17', status: 'false-positive', note: '放宽断言会丢掉不重复调用的保护' }],
  });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0, '④c 误报/负收益登记后 → 放行，不强制作', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑤ 不是自己的提交不拦（别的会话的方案归别人）
{
  const w = world({ suggestions: [sug(13, '高', '别人的方案')], ownSid: '888' });
  const r = run(w, ['--sid=777']);
  ok(r.code === 0, '⑤ 别人名下的建议不拦我', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑥ 没有本机账本 → 放行（CI / 新克隆）
{
  const w = world({ suggestions: [sug(14, '高', 'x')], ownShas: [] });
  fs.writeFileSync(path.join(w.repo, 'state', 'own-commits.jsonl'), '', 'utf8');
  const r = run(w, ['--sid=777']);
  ok(r.code === 0 && r.out.includes('跳过'), '⑥ 无账本 → 跳过（不假拦）', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑦ 基线是棘轮：登记掉的从基线里消失，不会变成永久豁免
{
  const w = world({ suggestions: [sug(15, '中', 'A'), sug(16, '中', 'B')] });
  const up = spawnSync(node, [GATE, `--repo=${w.repo}`, `--home=${w.home}`, '--sid=777', '--update-baseline'], { encoding: 'utf8' });
  const file = path.join(w.repo, 'docs', 'suggestion-baseline.json');
  // 2026-12-24 基线改 v2（按 sid 分段），读法跟着改成 sids[<sid>].keys
  const keysOf = (sid) => {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (raw.sids?.[sid]?.keys ?? []).length;
  };
  const first = keysOf('777');
  // 把 A 登记掉，再更新一次基线：只剩 B
  fs.appendFileSync(path.join(w.home, 'resolved.jsonl'),
    JSON.stringify({ sha: 'abc1234', file: 'scripts/x.mjs', line: '15', status: 'fixed' }) + '\n', 'utf8');
  spawnSync(node, [GATE, `--repo=${w.repo}`, `--home=${w.home}`, '--sid=777', '--update-baseline'], { encoding: 'utf8' });
  const second = keysOf('777');
  ok(up.status === 0 && first === 2 && second === 1, '⑦ 基线只减不增：登记掉的那条自动退出基线', `${first}→${second}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑧ v2 分段：别人的基线段不能当我的通行证（v1 那版是共用一份，谁跑 --update-baseline 就把别人覆盖掉）
{
  const w = world({
    suggestions: [sug(20, '中', '我的')],
    baseline: { version: 2, sids: { 777: { at: null, keys: [] }, 888: { at: null, keys: ['abc1234|x.mjs|20'] } } },
  });
  const r = run(w, ['--sid=777']);
  ok(r.code === 1, '⑧ 别人 sid 段里的基线不替我放行', `exit=${r.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑨ 首次自愈：某个会话第一次跑闸时自动建它那一段，不用谁记得先跑 --update-baseline
{
  const w = world({ suggestions: [sug(21, '中', '首次')] });
  const file = path.join(w.repo, 'docs', 'suggestion-baseline.json');
  const r1 = run(w, ['--sid=777']);
  const made = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).sids?.['777']?.keys?.length ?? -1) : -1;
  ok(r1.code === 0 && r1.out.includes('首次建基线') && made === 1, '⑨a 首次运行自动建基线（冻结 1 条当起点）', `exit=${r1.code} keys=${made}`);
  const r2 = run(w, ['--sid=777']);
  ok(r2.code === 0 && r2.out.includes('都在账上'), '⑨b 第二次起按基线放行', r2.out.slice(0, 90));
  // 基线建好之后再冒一条新的：必须拦（说明自愈只冻起点，不变成豁免池）
  fs.appendFileSync(path.join(w.home, 'reviews-handoff.jsonl'),
    `${JSON.stringify({ at: '2026-12-24T01:00:00Z', commit: 'abc1234'.padEnd(40, '0'), sid: '', verdict: 'PASS', suggestions: [sug(22, '高', '新冒出来的')] })}\n`, 'utf8');
  const r3 = run(w, ['--sid=777']);
  ok(r3.code === 1 && r3.out.includes('x.mjs:22'), '⑨c 基线建好后新冒的照样拦', `exit=${r3.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑩ 降额棘轮（2026-12-24 老大批的口径 A）：冻结不等于豁免，之后每笔至少消 1 条
{
  const w = world({
    suggestions: [sug(30, '中', 'A'), sug(31, '中', 'B')],
    baseline: { version: 2, sids: { 777: { at: null, keys: ['abc1234|x.mjs|30', 'abc1234|x.mjs|31'] } } },
  });
  // 一个会话一个文件（审查建议 9fb3866）：state/suggestion-gate-state/<sid>.json
  const stateFile = path.join(w.repo, 'state', 'suggestion-gate-state', '777.json');
  const pendingOf = () => {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).pending; } catch { return undefined; }
  };
  const r1 = run(w, ['--sid=777', '--head=h1']);
  ok(r1.code === 0 && pendingOf() === 2, '⑩a 首次只记起点、不收税（否则上线第一笔就自堵）', `exit=${r1.code} pending=${pendingOf()}`);
  const r1b = run(w, ['--sid=777', '--head=h1']);
  ok(r1b.code === 0, '⑩b 同一笔重复预检（HEAD 没变）不重复收税', `exit=${r1b.code}`);
  const r2 = run(w, ['--sid=777', '--head=h2']);
  ok(r2.code === 1 && r2.out.includes('降额'), '⑩c 上一笔落地后没消账 → 拦', `exit=${r2.code}`);
  fs.appendFileSync(path.join(w.home, 'resolved.jsonl'),
    `${JSON.stringify({ sha: 'abc1234', file: 'scripts/x.mjs', line: '30', status: 'wontfix', note: '收益为负' })}\n`, 'utf8');
  const r3 = run(w, ['--sid=777', '--head=h2']);
  ok(r3.code === 0 && pendingOf() === 1, '⑩d 消掉 1 条 → 放行且计数递减', `exit=${r3.code} pending=${pendingOf()}`);
  fs.appendFileSync(path.join(w.home, 'resolved.jsonl'),
    `${JSON.stringify({ sha: 'abc1234', file: 'scripts/x.mjs', line: '31', status: 'fixed', note: '做了' })}\n`, 'utf8');
  const r4 = run(w, ['--sid=777', '--head=h3']);
  const r5 = run(w, ['--sid=777', '--head=h4']);
  ok(r4.code === 0 && pendingOf() === 0 && r5.code === 0, '⑩e 清空后不再收税（棘轮空转不拦）', `exit=${r4.code}/${r5.code} pending=${pendingOf()}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑪ 收低不许被永久折叠（2026-12-24 老大：「低收益的就不值得做吗」）
//   口径：收低不拦人（不因新冒的收低堵提交），但**计入降额配额**——攒着不清就一直要交。
{
  const w = world({ suggestions: [sug(50, '低', '收低样例')] });
  const stateFile = path.join(w.repo, 'state', 'suggestion-gate-state', '777.json');
  const pendingOf = () => {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).pending; } catch { return undefined; }
  };
  const r1 = run(w, ['--sid=777', '--head=g1']);
  ok(r1.code === 0 && pendingOf() === 1, '⑪a 收低不拦人，但计入棘轮（pending=1）', `exit=${r1.code} pending=${pendingOf()}`);
  const r2 = run(w, ['--sid=777', '--head=g2']);
  ok(r2.code === 1 && r2.out.includes('收低也算'), '⑪b 收低没消 → 下一笔照样拦（不许永久折叠）', `exit=${r2.code}`);
  fs.appendFileSync(path.join(w.home, 'resolved.jsonl'),
    `${JSON.stringify({ sha: 'abc1234', file: 'scripts/x.mjs', line: '50', status: 'wontfix', note: '收益为负' })}\n`, 'utf8');
  const r3 = run(w, ['--sid=777', '--head=g2']);
  ok(r3.code === 0 && pendingOf() === 0, '⑪c 消掉这条收低（判不做也算）→ 放行且清零', `exit=${r3.code} pending=${pendingOf()}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

// ⑫ 触达即负责：本笔改到的文件上挂着无主历史建议 → 并进配额池，不清就一直要交
{
  const w = world({ suggestions: [], baseline: { version: 2, sids: { 777: { at: null, keys: [] } } } });
  fs.appendFileSync(path.join(w.home, 'reviews-handoff.jsonl'),
    `${JSON.stringify({
      at: '2026-12-24T01:00:00Z', commit: 'deadbee'.padEnd(40, '0'), sid: '', verdict: 'PASS',
      suggestions: [{ file: 'scripts/x.mjs', line: '50', reward: '中', what: '无主老建议', effort: '低' }],
    })}\n`, 'utf8');
  const a = run(w, ['--sid=777', '--head=g1', '--staged=scripts/x.mjs']);
  ok(a.code === 0 && a.out.includes('带出 1 条历史建议'), '⑫a 无主建议不堵第一笔（只记账）', `exit=${a.code} ${a.out.trim().split('\n').slice(-1)[0]}`);
  const b = run(w, ['--sid=777', '--head=g2', '--staged=scripts/x.mjs']);
  ok(b.code === 1 && b.out.includes('本笔改到的文件上的历史建议'), '⑫b 下一笔仍未消 → 拦（存量被咬住）', `exit=${b.code}`);
  const c = run(w, ['--sid=777', '--head=g3', '--staged=scripts/other.mjs']);
  ok(c.code === 0, '⑫c 换改别的文件 → 这条不再咬（只在触达时算）', `exit=${c.code}`);
  fs.rmSync(w.dir, { recursive: true, force: true });
}

console.log(`test-suggestion-gate: ${bad === 0 ? '全部通过' : `${bad} 项失败`}`);
process.exit(bad === 0 ? 0 : 1);
