// 判据：teleai/xing4.1-preview 恢复轮换可用性 + 厂级限流闸防封号
// 背景：天翼官方限速 100 RPM / 200万 TPM，账号共享或滥用会封号。
// 桥接侧 teleai 无厂级闸 + 被静态判缺凭证列入 uncallableTiers → 死循环。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const d = cfg.dsh || {};
const m = d.modelChainPolicy || {};
const rg = m.rotationGuard || {};
const TIER = 'teleai/xing4.1-preview';
// 状态文件可注入（判据用临时夹具，不碰真实 state）；TELEAI_LIVE=1 关掉 SKIP 通道。
const STATE_FILE = process.env.TELEAI_STATE_FILE || path.join(ROOT, 'state', 'quota-monitor.json');
const TRANSPORT_FAIL = /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up|network/i;

let pass = 0, fail = 0, skip = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' — ' + detail); }
};

console.log('=== teleai 安全启用判据 ===');
const gate = d.providerConcurrency && d.providerConcurrency.teleai;
ok('厂级闸 providerConcurrency.teleai 存在', gate !== undefined,
  '缺失=无厂级限流，100RPM 共享池可能被并发打满触发风控');
ok('厂级闸为保守值(<=2)', (gate === undefined ? 99 : gate) <= 2,
  '当前=' + gate + '，桥接并发闸单位是同时在途数，<=2 对 100RPM 足够留余量');
ok('uncallableTiers 不含 teleai', !(rg.uncallableTiers || []).includes(TIER),
  '仍在不可调用名单=轮换不顶=永远证明不了可用的死循环');
ok('housekeepingChain 仍保留 teleai', (d.housekeepingChain || []).some(t => t.provider === 'teleai'),
  '链上消失=误删档位');
let qm = null;
try { qm = (JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).tiers || {})[TIER]; } catch {}
// 离线降级只认传输层失败；额度耗尽/限流等业务错误照常 FAIL，不许被 SKIP 掩盖。
if (qm && qm.kind === 'fail' && TRANSPORT_FAIL.test(String(qm.detail ?? '')) && process.env.TELEAI_LIVE !== '1') {
  skip += 1;
  console.log('  SKIP quota-monitor 探针报 teleai 可用 — 传输层失败，离线降级（设 TELEAI_LIVE=1 强制跑）');
} else {
  ok('quota-monitor 探针报 teleai 可用', qm && qm.kind === 'ok',
    '探针非 ok=' + JSON.stringify(qm));
}
// 判据读到真实 key：KEYMAP 必须有 teleai 映射、refs 里必须有 TELEAI_API_KEY
const allocSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'model-allocation-status.mjs'), 'utf8');
ok('model-allocation-status KEYMAP 含 teleai 映射', /teleai:\s*'TELEAI_API_KEY'/.test(allocSrc),
  '缺映射→hasKey(teleai) 恒 false→doctor 假报缺凭证');
let hasRealKey = false;
try {
  const yaml = (await import('js-yaml')).default;
  // DSH 数据目录已从 /home/user\.dsh 迁到 /srv/agent-data\.dsh（2026-11-20 搬迁）。
  // 旧写法 path.join(process.env.HOME, '.dsh') 会读到空的旧目录 → 假报「key 不存在」。
  // 解析顺序与 bridge.js 同口径：DSH_HOME → 家目录 .dsh → D 盘搬迁后的位置。
  const credCandidates = [
    process.env.DSH_HOME ? path.join(process.env.DSH_HOME, '.credentials.yaml') : '',
    path.join(process.env.HOME || process.env.USERPROFILE || '/c/Users/user', '.dsh', '.credentials.yaml'),
    path.join('D:/agent-data/.dsh', '.credentials.yaml'),
  ].filter(Boolean);
  const credFile = credCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const creds = credFile ? (yaml.load(fs.readFileSync(credFile, 'utf8')) || {}) : {};
  hasRealKey = Boolean(String((creds.refs || {}).TELEAI_API_KEY || '').trim());
} catch {}
ok('credentials refs 里 TELEAI_API_KEY 有值', hasRealKey,
  '真实 key 不存在→判据再准也没用');

console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL / ' + skip + ' SKIP');
process.exit(fail ? 1 : 0);
