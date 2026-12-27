// test-raccoon-guard.mjs — 判据：小浣熊 200109 四类防风补丁可幂等重放、升级覆盖后自动恢复。
// 咬住 reapply-raccoon-guard.mjs 本体 + autonomous-watchdog.mjs 的自动守护接线。
// 判据先红：watchdog 未接线前 FAIL；补齐后必须全绿。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WATCHDOG = path.join(ROOT, 'scripts', 'autonomous-watchdog.mjs');
const REAPPLY = path.join(ROOT, 'scripts', 'reapply-raccoon-guard.mjs');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
}

console.log('[1] 重放脚本本体：幂等 + 四类措施');
ok('重放脚本存在', fs.existsSync(REAPPLY));
const reapplySrc = fs.existsSync(REAPPLY) ? fs.readFileSync(REAPPLY, 'utf8') : '';
ok('幂等：补丁在位即退出', /补丁已在位，无需重放/.test(reapplySrc));
ok('标记 RACCOON_GUARD_V1', reapplySrc.includes('RACCOON_GUARD_V1'));
ok('①稳定会话 id（sess-0- 形态）', /X-Raccoon-Session-Id/.test(reapplySrc) && /sess-0-/.test(reapplySrc));
ok('②官方头三件套（UA/Version/Device-ID）', /X-Client-Version/.test(reapplySrc) && /X-Client-Device-ID/.test(reapplySrc));
ok('③200109 识别（异常调用/非官方客户端）', /200109/.test(reapplySrc) && /异常调用/.test(reapplySrc) && /非官方客户端/.test(reapplySrc));
ok('④账号级限制不写次日冷却（RACCOON_LOCKED 独立 code）', /RACCOON_LOCKED/.test(reapplySrc) && /不支持提前恢复/.test(reapplySrc));
ok('打在运行实例路径（.pnpm_patches 优先）', /\.pnpm_patches/.test(reapplySrc));
ok('锚点大改时报错退出不盲改', /插件版本可能大改/.test(reapplySrc));
ok('动态发现版本号（不写死 2.8.3，升级不失效）', /discoverPack/.test(reapplySrc) && /dsh-our-free-model@/.test(reapplySrc));
ok('提供 --check 在位检测供 watchdog 调用', /--check/.test(reapplySrc) && /PRESENT/.test(reapplySrc) && /MISSING/.test(reapplySrc));

console.log('[2] 在测试副本上真跑一次：四处注入 + 幂等');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'raccoon-guard-'));
const fixture = path.join(tmp, 'pack.js');
// 用真实 patch 源做夹具（含精确锚点），只取前若干行避免整文件复制成本——不行，锚点分散，直接整份复制
const realPack = 'D:/agent-data/.dsh/profiles/desktop/node_modules/.pnpm_patches/@ebony-vinyl/dsh-our-free-model@2.8.3/vendor/channel-pack/pack.js';
if (fs.existsSync(realPack)) {
  fs.copyFileSync(realPack, fixture);
  const r1 = spawnSync(process.execPath, [REAPPLY, '--target=' + fixture], { encoding: 'utf8', timeout: 30000 });
  const after = fs.readFileSync(fixture, 'utf8');
  ok('注入成功（退出码 0）', r1.status === 0, (r1.stderr || '').slice(0, 160));
  ok('写进会话 id', after.includes('X-Raccoon-Session-Id'));
  ok('写进 200109 识别', after.includes('isRaccoonAccountLocked'));
  ok('写进 RACCOON_LOCKED', after.includes('RACCOON_LOCKED'));
  ok('写进标记', after.includes('RACCOON_GUARD_V1'));
  // 幂等：再跑一次应识别已在位、不重复注入
  const r2 = spawnSync(process.execPath, [REAPPLY, '--target=' + fixture], { encoding: 'utf8', timeout: 30000 });
  const after2 = fs.readFileSync(fixture, 'utf8');
  ok('二次运行报幂等退出', /补丁已在位/.test(r2.stdout || ''));
  ok('二次运行不重复注入', after2.length === after.length);
  // 语法：注入后的 pack.js 必须仍能被 node 解析
  const r3 = spawnSync(process.execPath, ['--check', fixture], { encoding: 'utf8', timeout: 30000 });
  ok('注入后 pack.js 语法合法', r3.status === 0, (r3.stderr || '').slice(0, 160));
} else {
  ok('真实 pack.js 夹具存在（跳过注入测试）', false, realPack);
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

console.log('[3] 自动重放挂进开机常驻守护（不新建定时任务）');
const wd = fs.existsSync(WATCHDOG) ? fs.readFileSync(WATCHDOG, 'utf8') : '';
ok('watchdog 定义 ensureRaccoonGuardPatch', /function\s+ensureRaccoonGuardPatch\s*\(/.test(wd));
ok('每轮循环调用 ensureRaccoonGuardPatch', /ensureRaccoonGuardPatch\(\)/.test(wd));
ok('调用 reapply-raccoon-guard.mjs', /reapply-raccoon-guard\.mjs/.test(wd));
ok('检测走 --check（版本发现只在 reapply 一处）', /'--check'/.test(wd) || /"--check"/.test(wd));
ok('不写死 2\.8\.3 版本路径', !RACCOON_PACK_HARDCODED(wd));
function RACCOON_PACK_HARDCODED(s) { return /dsh-our-free-model@2\.8\.3\/vendor/.test(s); }
ok('识别重放成功输出', /补丁已重新打到/.test(wd));
ok('重放失败有冷却，避免每轮狂试', /[Rr]accoonCooldown|[Cc]ooldown/.test(wd));
ok('成功后触发 restart-dsh-when-idle（空闲重启）', /restart-dsh-when-idle\.mjs/.test(wd));

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
