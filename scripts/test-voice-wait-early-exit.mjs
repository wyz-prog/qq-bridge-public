// waitForApi 早退判据 + 就绪签名回归：确认「慢加载不误杀、真失败才早退、探针不可用不猜、
// 端口被别的服务占着时不误判就绪」。纯函数测试，不依赖 GUI / 外部进程。
// node scripts/test-voice-wait-early-exit.mjs
import { earlyFailReason, looksLikeEngine } from '../src/tts-edge.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

console.log('## 早退判据');
// 还没到自拉时间点（25s 前）：spawned=false，无论什么状态都不该早退
ok(earlyFailReason({ spawnPid: null, pidProbe: null, spawnAttempted: false, spawnDenied: false }) === null,
  '等待初期未自拉 → 不早退（看门狗可能正在加载）');
ok(earlyFailReason({ spawnPid: null, pidProbe: null, spawnAttempted: false, spawnDenied: true }) === 'no-service-python',
  '配置没给 python/工作目录 → 立即早退');

// 自拉后进程活着（pidProbe=true）：继续等，哪怕已经等了 100 秒
ok(earlyFailReason({ spawnPid: 1234, pidProbe: true, spawnAttempted: true, spawnDenied: false }) === null,
  '自拉进程存活 → 继续等（这是 11-25 那次慢加载的正确路径）');

// 探针不可用（null）：不能猜，继续等
ok(earlyFailReason({ spawnPid: 1234, pidProbe: null, spawnAttempted: true, spawnDenied: false }) === null,
  'pid 探针不可用 → 不早退（避免把慢加载误判成崩溃）');

// 自拉返回 null：spawn 明确失败
ok(earlyFailReason({ spawnPid: null, pidProbe: false, spawnAttempted: true, spawnDenied: false }) === 'spawn-failed',
  'spawn 抛错返回 null → 立即早退');

// 自拉后进程已死：早退
ok(earlyFailReason({ spawnPid: 1234, pidProbe: false, spawnAttempted: true, spawnDenied: false }) === 'process-exited',
  '进程已退出 → 立即早退（显存不足/模型路径坏，等满也无用）');

// 组合优先级：配置缺失优先于其余
ok(earlyFailReason({ spawnPid: null, pidProbe: false, spawnAttempted: true, spawnDenied: true }) === 'no-service-python',
  '多个失败信号并存 → 返回最根因');

console.log(`\n## 就绪签名（端口通 ≠ 是本引擎）`);
// 真引擎的应答（api_v2.py:454 实测）：400 + command is required
ok(looksLikeEngine(400, { message: 'command is required' }) === true,
  '本引擎应答 → 放行（实测 400 / 7ms / 无副作用）');
// 其他服务占着 9880：路由回了别的东西
ok(looksLikeEngine(200, { status: 'ok' }) === false,
  '别的服务回 200 → 拦住（纯 TCP 探测会在这里误判就绪）');
ok(looksLikeEngine(404, { detail: 'Not Found' }) === false,
  'FastAPI 但没挂 /control 路由 → 拦住（不是 api_v2）');
ok(looksLikeEngine(400, { message: 'bad request' }) === false,
  '同为 400 但文案不符 → 拦住（不靠状态码猜身份）');
ok(looksLikeEngine(400, null) === false, 'HTTP 状态对但 body 不是 JSON → 拦住');
ok(looksLikeEngine(400, 'command is required') === false, 'body 是字符串不是对象 → 拦住');
ok(looksLikeEngine(500, { message: 'command is required' }) === false,
  '状态码是 500 → 拦住（不因为文案巧合同样放行）');

console.log(`\n${fail === 0 ? '✅ ALL PASS' : '❌ FAIL'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
