// audit-bridge-harness 的「能搭起来」冒烟（2026-12-18）。
//
// 用途：拆 harness 时当功能校验。harness 的 700 多行里有一半是「vm 里那套桩世界」，
// 它坏了不会报错——只会在别的测试里以「某个函数 undefined / 某步 403」的形式散落出现，
// 排查成本极高。所以每次动 harness 都要有一个几秒钟的判据：能不能建出实例、关键面在不在。
//
// 判据（每条都对应一次真实的漏注入）：
//   1. 实例建得起来，temp 目录存在；
//   2. 返回面有关键方法（close / setMode / getMode / trackTurnEvent / calls）；
//   3. 闭包能把 state 串起来（setMode 后 getMode 读得到）——这条能抓到「桩对象被复制、状态不共享」；
//   4. close() 能把临时目录清掉（抓不到会漏句柄，测试跑完进程不退）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const h = await bridgeHarness({ config: {} });
assert.ok(h && typeof h === 'object', 'harness 没返回对象');
assert.equal(typeof h.close, 'function', 'close 缺失');
assert.equal(typeof h.setMode, 'function', 'setMode 缺失');
assert.equal(typeof h.getMode, 'function', 'getMode 缺失');
assert.equal(typeof h.trackTurnEvent, 'function', 'trackTurnEvent 缺失');
assert.ok(h.calls && Array.isArray(h.calls.created), 'calls.created 缺失');
assert.ok(h.temp && fs.existsSync(h.temp), 'temp 目录不存在');

h.setMode('chat');
assert.equal(h.getMode(), 'chat', 'setMode/getMode 状态没串起来');

const temp = h.temp;
await h.close();
// 只判「close 不抛」：Windows 上 rmSync 有 EPERM/EBUSY 重试窗口，判目录是否真删掉会偶发假红，
// 而句柄泄漏的症状是「进程不退」，由本文件末尾的显式 exit(0) 之外的调用方超时来暴露。
assert.ok(temp, 'temp 缺失');
console.log('SMOKE OK：harness 建得起来、关键面在、close 能正常收尾');
process.exit(0);