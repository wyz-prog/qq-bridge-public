#!/usr/bin/env node
// test-busy-gate.mjs — 空闲闸（在途判定）回归（2026-12-02 建）。
//
// 起因是一次真事故：老大正在「小吉的家」跑一个查「图书馆」的任务，
// 我执行 ops dsh-restart --force --idle-minutes 0 把它打断了。
// 根因两���：
//   1. 空闲闸只扫 ~/.dsh/sessions 下名字含 'qq-bridge' 的目录 →
//      家会话（DSH 桌面版自己的 home session，目录名由工作目录路径编码）完全不在探测范围。
//      实测 13 个会话目录只有 4 个在闸内；被打断那条 0.2 分钟前还在写，闸门却说「空闲」。
//   2. 我用 --idle-minutes 0 强行绕过等待 —— 把「看不见」当成「不存在」。
//
// 这里锁住第 1 条（探测范围），第 2 条是操作纪律，脚本管不了。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newestSessionMtime } from './lib-busy.mjs';

let pass = 0;
const fails = [];
function check(name, fn) {
  try { fn(); pass += 1; console.log('  \u2713 ' + name); }
  catch (e) { fails.push(name + '\n    ' + e.message); console.log('  \u2717 ' + name + '\n    ' + e.message); }
}

const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');

// 1. 判定必须覆盖**所有**会话目录，不能靠目录名猜。
check('判定覆盖所有 DSH 会话目录（不再只认 qq-bridge）', () => {
  const src = fs.readFileSync(new URL('./lib-busy.mjs', import.meta.url), 'utf8');
  assert.ok(!/includes\('qq-bridge'\)/.test(src),
    "lib-busy.mjs 里还有 qq-bridge 目录名过滤 → 家会话又漏了");
});

// 2. restart-dsh-when-idle.mjs 那份副本也要同步（两份判定漂移过很多次）。
check('restart-dsh-when-idle.mjs 的副本判定同步修了', () => {
  const p = new URL('./restart-dsh-when-idle.mjs', import.meta.url);
  const src = fs.readFileSync(p, 'utf8');
  assert.ok(!/!d\.isDirectory\(\) \|\| !d\.name\.includes\('qq-bridge'\)/.test(src),
    "restart 脚本里还有 qq-bridge 过滤 → 那条路仍会打断家会话");
});

// 3. 用**离线临时夹具**验证「全量覆盖 ≥ 旧口径」，不读实时会话目录。
//    2026-12-05 根修：原来对 ~/.dsh/sessions 做三次独立遍历（all / bridgeOnly / 实现），
//    全套并发时 qq-bridge 会话在两次遍历之间被写入 → t2 的旧口径反超 t1 的全量，偶发假红
//    （实测差 20.8 秒）。比较的不是同一份快照。现在造固定夹具：一条 qq-bridge 老会话 +
//    一条家会话新 60 秒，在同一份快照上比较，彻底消除实时写入竞态。
check('全量口径不小于旧口径，且能看见家会话目录', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'busy-gate-fixture-'));
  try {
    const OLD = 1700000000000;
    const HOME = OLD + 60000;
    const mk = (name, ms) => {
      const f = path.join(fixture, name, 's1', 'session.v4.jsonl.zstd');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'fixture');
      fs.utimesSync(f, new Date(ms), new Date(ms));
    };
    mk('D-qq-bridge-old', OLD);
    mk('C-Users-user-default-room', HOME); // 家会话：名字里没有 qq-bridge
    const newestOf = (pred) => {
      let newest = 0;
      for (const d of fs.readdirSync(fixture, { withFileTypes: true }).filter(x => x.isDirectory())) {
        if (!pred(d.name)) continue;
        const top = path.join(fixture, d.name);
        for (const s of fs.readdirSync(top, { withFileTypes: true }).filter(x => x.isDirectory())) {
          try {
            const m = fs.statSync(path.join(top, s.name, 'session.v4.jsonl.zstd')).mtimeMs;
            if (m > newest) newest = m;
          } catch { /* 还没建或刚轮转 */ }
        }
      }
      return newest;
    };
    const all = newestOf(() => true);
    const bridgeOnly = newestOf((n) => n.includes('qq-bridge'));
    assert.ok(all >= bridgeOnly, `全量 ${all} < 旧口径 ${bridgeOnly}`);
    assert.ok(all > bridgeOnly, '家会话更新，全量必须能看到它');
    const impl = newestSessionMtime(fixture);
    assert.ok(impl >= all, `实现 ${impl} < 实测全量 ${all}`);
    assert.equal(impl, HOME, '实现必须读到家会话那条');
    console.log(`    （夹具：家会话比旧口径新 1.0 分钟 —— 正是旧实现漏掉的目录）`);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

// 4. 2026-12-25：ops dsh-restart 连等 5 分钟等不到，--diagnose 抓出元凶是
//    「[bridge] [history] 静默巡检补历史：没有需要补的消息」每 2 分钟一条，
//    把 idle 窗口永远压在 2 分钟内。这里锁住「它算噪音」+「红线不算噪音」两面。
const { NOISE_LINE } = await import('./dsh-idle-noise.mjs');

check('历史巡检的「没有需要补的消息」算噪音，不再清零 idle 窗口', () => {
  assert.ok(NOISE_LINE.test('[bridge] [history] 静默巡检补历史：没有需要补的消息'),
    '这条没被滤掉 → ops dsh-restart 会永远等不到 5 分钟空闲');
});

check('同族的「补历史失败」也算噪音（同一个 2 分钟巡检，写的是「已跳过」）', () => {
  assert.ok(NOISE_LINE.test('[bridge] [history] private:<qq-id> 补历史失败（已跳过）：fetch failed'),
    '滤掉第一条后它接棒把窗口压到 1.6 分钟 → 照样等不到空闲');
});

check('补历史重试进行中不算噪音（宽前缀会把重试中行误滤成空闲）', () => {
  assert.ok(!NOISE_LINE.test('[bridge] [history] private:1 补历史失败，第 2 次重试中'),
    '重试进行中被滤 → 以为空闲把正在跑的补历史砍掉');
});

check('红线仍在：会话繁忙 / 已设置会话模型 不算噪音', () => {
  assert.ok(!NOISE_LINE.test('[reserved2] 会话繁忙，暂存唤醒原因'),
    '「会话繁忙」被滤 → 会以为空闲，把正在跑的回合砍掉');
  assert.ok(!NOISE_LINE.test('[bridge] 已设置会话模型 session-abc -> glm-4'),
    '「已设置会话模型」被滤 → 回合刚起就被判空闲');
});

console.log('\n\u7ed3\u8bba\uff1a' + pass + ' \u901a\u8fc7 / ' + fails.length + ' \u5931\u8d25');
process.exit(fails.length === 0 ? 0 : 1);
