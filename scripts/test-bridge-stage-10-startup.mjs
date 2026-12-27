// 直测 bridge-stage-10 的「启动副作用」这一段（2026-12-21）。
//
// 为什么补：runStage10 共 737 行、只被 src/bridge.js 启动时调一次，过去没有任何直测，
// 覆盖率全靠集成顺带覆盖；它的子进程块都是「ROOT 下脚本在 → execFile → 把结论写进
// state/*.log」，脚本不在就跳过——测试沙箱里永远走不到，覆盖率一长就跌破地板。
// 这里用假 scope + 临时 ROOT 把「脚本在 → 起子进程 → 结论落盘」整条链真跑一遍，
// 顺带真触发一次 config.json 热重载的去抖回调。
// 姊妹判据：scripts/test-startup-root-scripts.mjs 测的是同一批脚本「不在 → 跳过」那一半。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStage10 } from '../src/bridge-stage-10.js';

const STUB_SCRIPTS = [
  'doctor.mjs',
  'chain-rotation.mjs',
  'owner-remind-dispatch.mjs',
  'loomy-balance-drive.mjs',
  'patch-dsh-world-qq.mjs',
  'restart-dsh-when-idle.mjs',
];

function makeScope(root, stateDir) {
  const base = {
    ROOT: root,
    STATE_DIR: stateDir,
    cfg: {},
    // 投递队列：openQueue 抛错 → 走「投递队列启动失败不影响主链」那条 catch
    deliveryQueue: {
      openQueue() { throw new Error('stub-queue-down'); },
      recover() { return 0; },
    },
    reloadCount: 0,
    reloadConfigIntoMemory() { base.reloadCount += 1; },
  };
  // 其余成员一律是「异步空函数」：这段代码对未知依赖只做调用、不读返回值。
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      return async () => undefined;
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

async function waitUntil(predicate, timeoutMs = 8000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

test('runStage10 启动副作用：ROOT 下脚本在就真起子进程，结论写进 state/*.log', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage10-startup-'));
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const name of STUB_SCRIPTS) {
    fs.writeFileSync(path.join(root, 'scripts', name), "console.log('stub-ok');\n", 'utf8');
  }
  fs.writeFileSync(path.join(root, 'config.json'), '{"stub":true}\n', 'utf8');
  const scope = makeScope(root, stateDir);
  const readLog = (name) => {
    const p = path.join(stateDir, name);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  try {
    // 后面的段落（情绪/好感/表情包…）依赖真实桥状态，这里只验启动副作用这一段；
    // 它抛错不算这条测试失败——日志能不能落盘才是判据。
    await runStage10(scope).catch((error) => {
      console.log('[stage-10] 后续段落跳过：', error?.message ?? error);
    });
    await waitUntil(() => readLog('doctor.log').includes('stub-ok'));
    await waitUntil(() => readLog('chain-rotation.log').includes('stub-ok'));
    await waitUntil(() => readLog('loomy-balance-drive.log').includes('stub-ok'));
    assert.match(readLog('doctor.log'), /stub-ok/, 'doctor 启动补检要写进 state/doctor.log');
    assert.match(readLog('chain-rotation.log'), /stub-ok/, 'chain-rotation 要写进 state/chain-rotation.log');
    assert.match(readLog('loomy-balance-drive.log'), /stub-ok/, 'loomy 驱动要写进 state/loomy-balance-drive.log');

    // config.json 热重载：改文件 → 300ms 去抖 → 回调刷内存
    const reloadedBefore = scope.reloadCount;
    fs.writeFileSync(path.join(root, 'config.json'), '{"stub":2}\n', 'utf8');
    const reloaded = await waitUntil(() => scope.reloadCount > reloadedBefore);
    assert.ok(reloaded, '配置热重载没触发：改文件后去抖回调没跑到');
  } finally {
    fs.unwatchFile(path.join(root, 'config.json'));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
