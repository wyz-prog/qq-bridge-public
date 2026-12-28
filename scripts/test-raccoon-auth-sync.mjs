// test-raccoon-auth-sync — 登录态续命同步器的判据（2026-12-24）。
// 全在临时目录跑，不碰真实账号池；一律 --no-verify，避免测试打线上接口。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tokenClaims, matchAccount, replaceRefLine, readRefJson, fingerprint, scanProfiles, resolveProfileRoot } from './raccoon-auth-sync.mjs';

const root = mkdtempSync(join(tmpdir(), 'raccoon-sync-'));
const profiles = join(root, 'profiles');
const credFile = join(root, '.credentials.yaml');
const stateFile = join(root, 'state.json');

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass += 1; console.log(`  [PASS] ${name}`); } else { fail += 1; console.log(`  [FAIL] ${name}${extra ? ` — ${extra}` : ''}`); }
}

const DAY = 86400_000;

function jwt(expMs, iatMs = Date.now()) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ exp: Math.floor(expMs / 1000), iat: Math.floor(iatMs / 1000), sub: 'pu-test' })}.sig`;
}

function makeProfile(name, token) {
  const dir = join(profiles, name, 'agent', 'config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ access_token: token, office_identity: 'personal' }), 'utf8');
}

function writePool(accounts, refs) {
  writeFileSync(stateFile, JSON.stringify({ accounts, disabledModels: [], providerOrder: ['raccoon'] }, null, 2), 'utf8');
  const lines = ['version: 1', 'records:', '  rec_1:', '    kind: grant', 'refs:'];
  for (const [k, v] of Object.entries(refs)) lines.push(`  ${k} : '${JSON.stringify(v)}'`);
  writeFileSync(credFile, `${lines.join('\n')}\n`, 'utf8');
}

function acc(expMs, extra = {}) {
  return { id: 'a1', provider: 'raccoon', nickname: 'RaccoonJoshua (8212)', enabled: true, credentialRef: 'RACCOON_ACCOUNT_J', refreshable: true, expiresAt: expMs, ...extra };
}

function run(extra = [], opts = {}) {
  const env = { ...process.env, RACCOON_PROFILE_ROOT: profiles, RACCOON_STATE_FILE: stateFile, RACCOON_CRED_FILE: credFile, ...(opts.env || {}) };
  const r = spawnSync(process.execPath, ['scripts/raccoon-auth-sync.mjs', '--no-verify', ...extra], { encoding: 'utf8', env });
  return { code: r.status ?? -1, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const credNow = () => readFileSync(credFile, 'utf8');
const refNow = () => readRefJson(credNow(), 'RACCOON_ACCOUNT_J');
const stateNow = () => JSON.parse(readFileSync(stateFile, 'utf8')).accounts[0];

console.log('raccoon-auth-sync 判据');

// [1] token 载荷解析
ok(tokenClaims(jwt(10_000, 5_000)).exp === 10_000, '[1a] exp 解得出');
ok(tokenClaims(jwt(10_000, 5_000)).iat === 5_000, '[1a2] iat 解得出');
ok(tokenClaims(jwt(Date.now() + 9 * DAY)).iat > 0, '[1b] iat 也在');
ok(tokenClaims('not-a-jwt').exp === 0, '[1c] 坏 token → 0');
ok(tokenClaims('').iat === 0, '[1d] 空串 → 0');

// [2] 昵称匹配
const list = [{ id: 'a1', provider: 'raccoon', nickname: 'RaccoonJoshua (8212)', credentialRef: 'RACCOON_ACCOUNT_J' }];
ok(matchAccount(list, 'RaccoonJoshua')?.id === 'a1', '[2a] 目录名命中「RaccoonJoshua (8212)」');
ok(matchAccount(list, 'RaccoonNobody') === null, '[2b] 不相关不硬配');

// [3] 扫 profile（跳过 auth 快照目录）
makeProfile('RaccoonJoshua', jwt(Date.now() + 30 * DAY));
mkdirSync(join(profiles, 'auth'), { recursive: true });
writeFileSync(join(profiles, 'auth', 'snapshot.json'), '{"access_token":"x"}', 'utf8');
ok(scanProfiles(profiles).length === 1, '[3a] 只认活 profile');
ok(!scanProfiles(profiles).some((p) => p.name === 'auth'), '[3b] auth 快照目录跳过');

// [4] 行内替换
ok(replaceRefLine("refs:\n  A : '{}'\n", 'B', '{"x":1}').ok === false, '[4a] 找不到 ref → 拒绝');
ok(replaceRefLine("refs:\n  A : '{}'\n  A : '{}'\n", 'A', '{"x":1}').ok === false, '[4b] ref 重复 → 拒绝');
const r4 = replaceRefLine("refs:\n  A : '{\"a\":1}'\n", 'A', '{"a":2}');
ok(r4.ok && readRefJson(r4.text, 'A')?.a === 2, '[4c] 唯一命中 → 换掉且能读回');

// [5] dry-run 不写盘
const sooner = Date.now() + 5 * DAY;
const later = Date.now() + 30 * DAY;
writePool([acc(sooner)], { RACCOON_ACCOUNT_J: { access_token: jwt(sooner, Date.now() - 3 * DAY), expires_at: sooner } });
const before = credNow();
const dry = run([]);
ok(dry.code === 0, '[5a] dry-run 退出 0', dry.out);
ok(dry.out.includes('dry-run'), '[5b] 输出标了 dry-run');
ok(credNow() === before, '[5c] dry-run 没改文件');

// [6] --apply 真写：token / expires_at / 池 expiresAt 全同步，且备份
const app = run(['--apply']);
const after = refNow();
ok(app.code === 0, '[6a] apply 退出 0', app.out);
ok(after?.expires_at === Math.floor(later / 1000) * 1000, '[6b] refs 的 expires_at 换成桌面端值', JSON.stringify(after?.expires_at));
ok(stateNow().expiresAt === Math.floor(later / 1000) * 1000, '[6c] 账号池 expiresAt 同步');
ok(readdirSync(root).some((f) => f.includes('.bak-')), '[6d] 留了备份');
ok(!app.out.includes(after.access_token.slice(0, 24)), '[6e] 输出不打印 token 明文');
ok(fingerprint(after.access_token).length === 12, '[6f] 只给 12 位指纹');
ok(after.iat > 0, '[6g] 写入时带上 iat，供下次判新旧');

// [7] 池里更新 → 不回退
writePool([acc(later)], { RACCOON_ACCOUNT_J: { access_token: jwt(later), expires_at: later } });
run(['--apply']);
ok(refNow().expires_at === later, '[7a] 池里不旧时不覆盖');

// [8] 过期停用的账号，导入新 token 后自动恢复 enabled
writePool([acc(Date.now() - DAY, { enabled: false })], { RACCOON_ACCOUNT_J: { access_token: jwt(Date.now() - DAY, Date.now() - 5 * DAY), expires_at: Date.now() - DAY } });
run(['--apply']);
ok(stateNow().enabled === true, '[8a] 过期停用 → 导入后恢复启用');

// [9] 真实踩到的坑：桌面端到期更晚但签发更早（已吊销的旧登录态）→ 不许覆盖
writePool([acc(sooner)], { RACCOON_ACCOUNT_J: { access_token: jwt(sooner, Date.now()), expires_at: sooner } });
makeProfile('RaccoonJoshua', jwt(later, Date.now() - 10 * DAY));
const stale = run(['--apply']);
ok(refNow().expires_at === sooner, '[9a] 签发更早的旧 token 不覆盖池里');
ok(stale.out.includes('不'), '[9b] 输出说明为什么不动');

// [10] 刷新线判定（dry-run 不真调接口）
writePool([acc(Date.now() + 1 * DAY)], { RACCOON_ACCOUNT_J: { access_token: jwt(Date.now() + 1 * DAY), expires_at: Date.now() + 1 * DAY, refresh_token: 'r1' } });
const due = run([]);
ok(due.out.includes('would-refresh'), '[10a] 剩 1 天 → 标 would-refresh', due.out);
ok(credNow().includes('r1'), '[10b] dry-run 没动 refresh_token');

writePool([acc(later)], { RACCOON_ACCOUNT_J: { access_token: jwt(later), expires_at: later, refresh_token: 'r1' } });
const notDue = run([]);
ok(!notDue.out.includes('would-refresh'), '[10c] 剩 30 天 → 不到刷新线');
ok(notDue.out.includes('未到刷新线'), '[10d] 明说按刷新线跳过');

writePool([acc(Date.now() + 1 * DAY)], { RACCOON_ACCOUNT_J: { access_token: jwt(Date.now() + 1 * DAY), expires_at: Date.now() + 1 * DAY } });
const noRefresh = run([]);
ok(noRefresh.out.includes('没有 refresh_token'), '[10e] 无 refresh_token → 说明只能重登');

// [11] 账号池为空 → 退 3
writeFileSync(stateFile, JSON.stringify({ accounts: [] }, null, 2), 'utf8');
const empty = run([]);
ok(empty.code === 3, '[11a] 没有 raccoon 账号 → 退出 3', `实际 ${empty.code}`);

// [12] --json 可解析、不带 token 明文
writePool([acc(sooner)], { RACCOON_ACCOUNT_J: { access_token: jwt(sooner, Date.now() - 3 * DAY), expires_at: sooner } });
makeProfile('RaccoonJoshua', jwt(later, Date.now()));
const js = run(['--json']);
let parsed = null;
try { parsed = JSON.parse(js.out.trim()); } catch { /* 下面判 */ }
ok(parsed && Array.isArray(parsed.rows) && parsed.rows.length >= 2, '[12a] --json 给 rows', js.out.slice(0, 100));
ok(parsed && !js.out.includes('.sig'), '[12b] --json 不带 token 正文');

// [13] 数据根解析：显式参数 > 环境变量 > 盘符探测（不写死本机路径）
// 这里刻意不用任何盘符字面量：测试只验「谁优先」，具体盘符由 resolveProfileRoot 自己找。
ok(resolveProfileRoot('explicit-root') === 'explicit-root', '[13a] 显式参数优先');
const savedEnv = process.env.RACCOON_PROFILE_ROOT;
process.env.RACCOON_PROFILE_ROOT = 'env-root';
ok(resolveProfileRoot() === 'env-root', '[13b] 环境变量其次');
// [13c] 回落场景要求 env 未设；先删掉临时变量再断言，断言后才恢复原值，避免非默认 env 下误红。
delete process.env.RACCOON_PROFILE_ROOT;
ok(/RaccoonWork-profiles$/.test(resolveProfileRoot()), '[13c] 都没配时回落到数据目录名');
if (savedEnv !== undefined) process.env.RACCOON_PROFILE_ROOT = savedEnv;

rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} 通过 ${fail} 失败`);
process.exit(fail ? 1 : 0);
