// 会话残留清理脚本的闸（2026-12-27 重写脚本时同批建）
//
// 为什么需要：老版脚本把靶子写死成 ~/.dsh/sessions 的目录形态，DSH 0.3 换成
// storages/session_projcache 单文件之后 dry-run 恒命中 0，日志却照旧每天说跑过了，
// 于是 2524 个文件 / 327MB 一直堆着，反过来把 DSH 启动拖到 100 秒量级。
// 这条闸逐条钉住新判据，任一条退化就红。
//
// 零污染：全部在临时 DSH_HOME 里造样本，真实 ~/.dsh 只读不写。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'prune-dsh-sessions.mjs');
const NODE = process.execPath;

let pass = 0;
let fail = 0;
const results = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; results.push(`  ✓ ${name}`); }
  else { fail += 1; results.push(`  ✗ ${name}${detail ? `：${detail}` : ''}`); }
}

const DAY = 86400000;

function makeHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-prune-test-'));
  const home = path.join(root, '.dsh');
  const newRoot = path.join(home, 'storages', 'session_projcache', 'sessions');
  const oldRoot = path.join(home, 'sessions', '--D-qq-bridge-state-agents--');
  fs.mkdirSync(newRoot, { recursive: true });
  fs.mkdirSync(oldRoot, { recursive: true });
  return { root, home, newRoot, oldRoot };
}

function writeSession(dir, id, { ageDays = 0, pad = 200 } = {}) {
  const file = path.join(dir, `${id}.json`);
  // 造一个够大的假会话文件，体积断言才有意义。
  fs.writeFileSync(file, JSON.stringify({ version: 7, record: { identity: { createdAt: Date.now() - ageDays * DAY }, blob: 'x'.repeat(pad) } }), 'utf8');
  const when = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(file, when, when);
  return file;
}

function run(args, dshHome, extraEnv = {}) {
  // 默认把 state 指到一个空目录：不这样的话每个用例都会读到仓库真实的 state/*.json，
  // 里面的 UUID 会意外命中引用集保护，用例就变成「靠真实数据碰巧通过」而不是被断言证明。
  // 需要引用集的用例（用例 8）自己显式传 --state=<含引用的目录> 覆盖。
  let finalArgs = args;
  if (!args.some((a) => a.startsWith('--state='))) {
    const emptyState = path.join(path.dirname(dshHome), 'state-empty');
    fs.mkdirSync(emptyState, { recursive: true });
    finalArgs = [...args, `--state=${emptyState}`];
  }
  return execFileSync(NODE, [SCRIPT, ...finalArgs], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: dshHome, ...extraEnv },
    timeout: 60000,
  });
}

const UUID = (n) => `session-${String(n).padStart(8, '0')}-1111-2222-3333-444444444444`;

// ── 用例 1：新形态目录里的老文件能被命中，新文件不被命中
{
  const { root, home, newRoot } = makeHome();
  writeSession(newRoot, UUID(1), { ageDays: 40 });
  writeSession(newRoot, UUID(2), { ageDays: 1 });
  const out = run(['--days=14'], home);
  check('新形态目录：40 天前的会话被判为候选', out.includes('命中 1 个可清项'), out.split('\n')[0]);
  check('新形态目录：1 天前的会话不碰', /太新1/.test(out), out);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 2：旧形态目录（<proj>/<id>/session.v4.jsonl.zstd）仍能命中
{
  const { root, home, oldRoot } = makeHome();
  const dir = path.join(oldRoot, UUID(3).replace(/^session-/, ''));
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(f, 'old');
  const when = new Date(Date.now() - 40 * DAY);
  fs.utimesSync(f, when, when);
  const out = run(['--days=14'], home);
  check('旧形态目录：40 天前的会话目录被判为候选', out.includes('命中 1 个可清项'), out.split('\n')[0]);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 3：白名单命中一律不搬（这是「DSH 认不认」的真值闸）
{
  const { root, home, newRoot } = makeHome();
  const keep = UUID(4);
  writeSession(newRoot, keep, { ageDays: 60 });
  const idsFile = path.join(root, 'ids.json');
  fs.writeFileSync(idsFile, JSON.stringify({ at: Date.now(), ids: [keep] }), 'utf8');
  const out = run(['--days=14', `--ids=${idsFile}`], home);
  check('白名单：清单里的会话不搬（命中 0）', out.includes('命中 0 个可清项'), out.split('\n')[0]);
  check('白名单：计数落在「白名单」列而不是「太新」列', /白名单1/.test(out), out);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 4：五个主会话前缀硬保护（即使没有白名单、没有引用也不能搬）
{
  const { root, home, newRoot } = makeHome();
  writeSession(newRoot, 'session-25fb1c0a-a5a4-4c83-bbec-7293d4f54242', { ageDays: 90 });
  writeSession(newRoot, 'session-4d1ec5a6-fc01-4130-b537-6b51d260487d', { ageDays: 90 });
  // 用一个空 state 目录，把引用集这道更强的闸摘掉，才能单独证明主会话前缀保护自己生效。
  const emptyState = path.join(root, 'state-empty');
  fs.mkdirSync(emptyState, { recursive: true });
  const out = run(['--days=14', `--state=${emptyState}`], home);
  check('主会话保护：私聊/家会话即使 90 天没写也不搬', out.includes('命中 0 个可清项'), out.split('\n')[0]);
  check('主会话保护：计数落在「主会话」列', /主会话2/.test(out), out);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 5：--apply 真的搬走文件，且原位置不再存在
{
  const { root, home, newRoot } = makeHome();
  const id = UUID(5);
  const file = writeSession(newRoot, id, { ageDays: 45 });
  const out = run(['--days=14', '--apply'], home);
  check('--apply：判定为搬入隔离区', out.includes('已搬入隔离区：1 个'), out.trim().split('\n').pop());
  check('--apply：原文件已不在原位', !fs.existsSync(file), file);
  const trash = path.join(home, '_session-trash');
  const batches = fs.existsSync(trash) ? fs.readdirSync(trash) : [];
  check('--apply：隔离区建了日期批次', batches.length === 1, batches.join(','));
  const moved = batches.length ? fs.readdirSync(path.join(trash, batches[0])) : [];
  check('--apply：被搬的文件在隔离区里能找回来', moved.some((n) => n.startsWith(id)), moved.join(','));
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 6：--empty-trash 只清超期批次，没到期的留着
{
  const { root, home } = makeHome();
  const trash = path.join(home, '_session-trash');
  const oldBatch = path.join(trash, '2026-01-01');
  const newBatch = path.join(trash, '2099-01-01');
  fs.mkdirSync(oldBatch, { recursive: true });
  fs.mkdirSync(newBatch, { recursive: true });
  fs.writeFileSync(path.join(oldBatch, 'a.json'), 'x'.repeat(100));
  fs.writeFileSync(path.join(newBatch, 'b.json'), 'y'.repeat(100));
  const oldWhen = new Date(Date.now() - 30 * DAY);
  fs.utimesSync(oldBatch, oldWhen, oldWhen);
  const out = run(['--empty-trash'], home);
  check('--empty-trash：只删了 1 个超期批次', out.includes('删了 1 个日期批次'), out.trim());
  check('--empty-trash：超期批次目录已删', !fs.existsSync(oldBatch));
  check('--empty-trash：未到期批次保留', fs.existsSync(newBatch));
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 7：脚本不再写死新目录名 —— 换个 DSH 存储层级也必须还能扫到
// 这条是「架构闸」：老版把 ~/.dsh/sessions 写死，DSH 换形态就静默失效。
// 现在只认两个已知根，且新根不存在时不报错、直接少一类统计。
{
  const { root, home } = makeHome();
  // 把新形态目录整段挪走，只留一个空 DSH_HOME。
  fs.rmSync(path.join(home, 'storages'), { recursive: true, force: true });
  const out = run(['--days=14'], home);
  check('目录不在时不崩：仍打印演练结论', out.includes('演练（dry-run）'), out.trim().split('\n')[0]);
  check('目录不在时命中 0 而不是报错', out.includes('命中 0 个可清项'), out.trim().split('\n')[0]);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 8：被 state/*.json 引用的会话永不搬（2026-12-27 审查抓到的失效闸，现在第一次真测到）
// 关键：state 里存的是裸 UUID，judge 手里的 id 带 session- 前缀 —— 两种形态必须都能命中。
{
  const { root, home, newRoot } = makeHome();
  const id = UUID(8);
  writeSession(newRoot, id, { ageDays: 80 });
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  // 存裸 UUID（state/sessions.json 的真实写法就是裸 UUID）
  fs.writeFileSync(path.join(stateDir, 'sessions.json'), JSON.stringify({ 'private:x': id.replace(/^session-/, '') }), 'utf8');
  const out = run(['--days=14', `--state=${stateDir}`], home);
  check('引用集：state 里存裸 UUID 的会话不搬（命中 0）', out.includes('命中 0 个可清项'), out.split('\n')[0]);
  check('引用集：计数落在「引用」列', /引用1/.test(out), out);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 9：白名单给裸 UUID 时也要生效（宿主给哪种形态目前没有实证，不能赌）
{
  const { root, home, newRoot } = makeHome();
  const id = UUID(9);
  writeSession(newRoot, id, { ageDays: 60 });
  const idsFile = path.join(root, 'ids-bare.json');
  fs.writeFileSync(idsFile, JSON.stringify({ at: Date.now(), ids: [id.replace(/^session-/, '')] }), 'utf8');
  const out = run(['--days=14', `--ids=${idsFile}`], home);
  check('白名单：清单给裸 UUID 也能挡住带前缀的会话', out.includes('命中 0 个可清项'), out.split('\n')[0]);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 10：旧形态根里不属于桥接的项目目录一律不碰（越界删别人的会话是不可逆事故）
{
  const { root, home, oldRoot } = makeHome();
  const otherProj = path.join(home, 'sessions', '--D-someone-else-workspace--');
  const otherDir = path.join(otherProj, 'abc12345-1111-2222-3333-444444444444');
  fs.mkdirSync(otherDir, { recursive: true });
  const f = path.join(otherDir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(f, 'other');
  const when = new Date(Date.now() - 90 * DAY);
  fs.utimesSync(f, when, when);
  // 同时放一个桥接自己的老会话，证明「只排除了别人的、没把该清的也一起排除」
  const mineDir = path.join(oldRoot, '55555555-1111-2222-3333-444444444444');
  fs.mkdirSync(mineDir, { recursive: true });
  const mf = path.join(mineDir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(mf, 'mine');
  fs.utimesSync(mf, when, when);
  const out = run(['--days=14'], home);
  check('旧形态：别的工作区项目不纳入（命中只有桥接自己那 1 个）', out.includes('命中 1 个可清项'), out.split('\n')[0]);
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 11：旧形态搬进隔离区时保留项目层级（否则同名会话互相覆盖、还原找不到路径）
{
  const { root, home, oldRoot } = makeHome();
  const dir = path.join(oldRoot, '77777777-1111-2222-3333-444444444444');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(f, 'old');
  const when = new Date(Date.now() - 40 * DAY);
  fs.utimesSync(f, when, when);
  run(['--days=14', '--apply'], home);
  const trash = path.join(home, '_session-trash');
  const batches = fs.existsSync(trash) ? fs.readdirSync(trash) : [];
  const keptLayers = batches.length
    ? fs.existsSync(path.join(trash, batches[0], '--D-qq-bridge-state-agents--', '77777777-1111-2222-3333-444444444444'))
    : false;
  check('--apply：旧形态目录在隔离区里保留了项目层级', keptLayers, batches.join(','));
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 用例 12：源码结构闸
{
  const src = fs.readFileSync(SCRIPT, 'utf8');
  check('源码里同时认新旧两个根', /session_projcache/.test(src) && /'sessions'/.test(src), '缺一个根');
  check('源码里支持 --ids 白名单', /IDS_FILE/.test(src) && /whitelist/.test(src), '缺 --ids');
  check('源码里支持 DSH_HOME 注入（测试零污染）', /process\.env\.DSH_HOME/.test(src), '缺 DSH_HOME');
  check('源码里支持 --state 注入（引用集闸可测）', /strOf\('--state'\)|--state=/.test(src), '缺 --state');
  check('旧形态根限定在 OLD_PROJECT_ALLOW，不裸扫全目录', /OLD_PROJECT_ALLOW\.some/.test(src), '缺项目前缀白名单');
  check('引用集/白名单统一走 addIdVariants（两种形态都收）', /addIdVariants/.test(src) && /session-\$\{s\}/.test(src), '缺 id 形态归一');
}

console.log(results.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
