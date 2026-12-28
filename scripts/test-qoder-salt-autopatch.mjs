// test-qoder-salt-autopatch.mjs — 判据：DSH 升级冲掉指纹补丁后必须自动重放、自动生效。
// 咬住 autonomous-watchdog.mjs 里的自动守护接线；退回备份后这些判据必须 FAIL。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WATCHDOG = path.join(ROOT, 'scripts', 'autonomous-watchdog.mjs');
const REAPPLY = path.join(ROOT, 'scripts', 'reapply-qoder-salt-patch.mjs');
const src = fs.readFileSync(WATCHDOG, 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
}

console.log('[1] 自动重放挂进开机常驻守护（不新建定时任务）');
ok('watchdog 定义 ensureQoderSaltPatch', /function\s+ensureQoderSaltPatch\s*\(/.test(src));
const loopAt = src.indexOf('for (;;)');
const callAt = src.indexOf('ensureQoderSaltPatch()', loopAt);
const schedAt = src.indexOf('schedulerPid()', loopAt);
ok('每轮循环开头先检查补丁，再判调度器存活', callAt > -1 && schedAt > -1 && callAt < schedAt,
   `callAt=${callAt} schedAt=${schedAt}`);

console.log('[2] 补丁丢失检测');
ok('用 credentialSalt 标记判断在位', src.includes('this.credentialSalt(credential)'));
ok('只扫 host-heartbeat-*.js', /host-heartbeat-.*\.js/.test(src));
ok('目录读不到时不误报（返回 false）', /catch\s*\{\s*return\s+false\s*\}/.test(src));

console.log('[3] 丢失后自动重放（无需人工记着跑）');
ok('调用 reapply-qoder-salt-patch.mjs', src.includes('reapply-qoder-salt-patch.mjs'));
ok('识别重放成功输出', src.includes('补丁已重新打到'));
ok('重放失败有冷却，避免每轮狂试', /[Cc]ooldown/.test(src));

console.log('[4] 重放后让新代码真正生效');
ok('成功后触发 restart-dsh-when-idle', src.includes('restart-dsh-when-idle.mjs'));
ok('用空闲重启，不硬打断会话', /--idle-minutes/.test(src));
ok('重启挂在成功分支内（失败不重启）',
   /if \(out\.includes\('补丁已重新打到'\)\)[\s\S]{0,700}QODER_RESTART/.test(src));

console.log('[5] 可观测与重放脚本本体');
ok('独立自动重放日志', /qoder-salt-autopatch\.log/.test(src));
ok('重放脚本存在', fs.existsSync(REAPPLY));
const reapplySrc = fs.existsSync(REAPPLY) ? fs.readFileSync(REAPPLY, 'utf8') : '';
ok('重放脚本幂等（补丁在位即退出）', /补丁已在位，无需重放/.test(reapplySrc));
ok('重放脚本按凭证查账号 salt', /credentialSalt\(credential\)/.test(reapplySrc));

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
