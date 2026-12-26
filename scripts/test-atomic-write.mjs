#!/usr/bin/env node
/**
 * test-atomic-write.mjs — 宿主级原子写服务的判据（先红后绿 + 反向验证）。
 *
 * 三条判据：
 *   P1 原子性      —— 读到的永远是完整的旧内容或完整的新内容，没有半截文件；
 *                     写成功后目录里不留随机后缀临时文件。
 *   P2 并发串行    —— 多个写者用 withFileLock 包住 read-modify-write，
 *                     N 次累加后恰好 = N，不丢更新。
 *   P3 锁互斥      —— 两进程同时抢同一把锁，临界区室内最多 1 个写者
 *                     （用 counter 文件验证：无锁会丢，有锁不丢）。
 *
 * 运行：node scripts/test-atomic-write.mjs
 * 反向验证：临时把 src/atomic-write.js 改名，本脚本必须 FAIL（红）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MODULE = path.resolve('src/atomic-write.js');
const URL = pathToFileURL(MODULE).href;

let pass = 0;
const results = [];
function ok(name) { pass++; results.push(['PASS', name]); }
function fail(name, err) { results.push(['FAIL', name + ' :: ' + (err?.message ?? err)]); }

async function main() {
  assert.ok(fs.existsSync(MODULE), 'src/atomic-write.js 不存在（宿主服务未扶正）');
  const { writeFileAtomic, withFileLock } = await import(URL);
  assert.equal(typeof writeFileAtomic, 'function', 'writeFileAtomic 未导出');
  assert.equal(typeof withFileLock, 'function', 'withFileLock 未导出');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-test-'));

  // P1 原子性 + 无临时残留
  try {
    const target = path.join(dir, 'state.json');
    fs.writeFileSync(target, '{"v":0}');
    const payload = '{"v":1,"big":"' + 'x'.repeat(5000) + '"}';
    await writeFileAtomic(target, payload, {});
    const read = fs.readFileSync(target, 'utf8');
    assert.equal(read, payload, '读到的内容不等于写入内容');
    const leftovers = fs.readdirSync(dir).filter(f => f !== 'state.json' && !f.endsWith('.lock'));
    assert.equal(leftovers.length, 0, '留下临时文件: ' + leftovers.join(','));
    ok('P1 原子写：内容完整 + 无临时残留');
  } catch (e) { fail('P1 原子写', e); }

  // P2 并发串行：10 个写者各 +1，锁内 read-modify-write
  try {
    const counter = path.join(dir, 'counter.json');
    fs.writeFileSync(counter, '0');
    const N = 10;
    const writers = Array.from({ length: N }, () => withFileLock(counter, async () => {
      const cur = Number(fs.readFileSync(counter, 'utf8'));
      await writeFileAtomic(counter, String(cur + 1), {});
    }));
    await Promise.all(writers);
    const final = Number(fs.readFileSync(counter, 'utf8'));
    assert.equal(final, N, `并发累加结果 ${final} != ${N}（丢失更新）`);
    ok(`P2 并发串行：${N} 写者无丢失更新`);
  } catch (e) { fail('P2 并发串行', e); }

  // P3 两进程争锁（同进程两个独立 withFileLock 调用，验证互斥）
  try {
    const guard = path.join(dir, 'guard.json');
    fs.writeFileSync(guard, '0');
    let inside = 0, maxInside = 0;
    const worker = () => withFileLock(guard, async () => {
      inside++; maxInside = Math.max(maxInside, inside);
      await new Promise(r => setTimeout(r, 5));
      inside--;
    });
    await Promise.all([worker(), worker(), worker()]);
    assert.equal(maxInside, 1, `临界区内最多应为1，实测 ${maxInside}`);
    ok('P3 锁互斥：临界区最多 1 个写者');
  } catch (e) { fail('P3 锁互斥', e); }

  fs.rmSync(dir, { recursive: true, force: true });
}

main().then(() => {
  console.log('\n=== 判据结果 ===');
  for (const [s, n] of results) console.log(`${s}  ${n}`);
  const failed = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${pass}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
}).catch(e => {
  console.error('判据脚本自身异常：', e.message);
  process.exit(2);
});
