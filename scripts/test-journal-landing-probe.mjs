#!/usr/bin/env node
// "记忆真进人格"行为探针（借鉴社区 mcp-memory-service #530 静默失败教训）。
//
// 社区踩过的坑：hooks 静默失败 → 218+ session 零记忆，日志却一片绿。
// 我们原来的 shared-journal.last 心跳只证明"脚本跑过"，不证明"记忆真进了五处人格"。
// 本探针跑完整链：沙箱 audit.jsonl 注入一条独处事件 → --once 采集分发 → 验证五处人格文件真出现。
//
// 不碰真实数据：SJ_ROOT / SJ_HOME 把采集、日记、分发、心跳全重定向到 os.tmpdir()。
// 跑法：node scripts/test-journal-landing-probe.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./shared-journal.mjs', import.meta.url));
const REPO = path.resolve(path.dirname(SCRIPT), '..');
const T = Date.parse('2026-12-05T21:00:00+08:00');
let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`PASS  ${name}`); }
  catch (e) { fail += 1; console.log(`FAIL  ${name}: ${e.message}`); }
};

// 沙箱：模仿 sync-identity-core 测试的目录布局
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-landing-'));
const root = path.join(tmp, 'bridge');
const home = path.join(tmp, 'home');
for (const d of [
  path.join(root, 'state'),
  path.join(root, 'scripts'),
  path.join(root, 'identity'),
  path.join(root, 'roles'),
  path.join(root, 'state', 'agents'),
  path.join(home, '.dsh', 'worlds', 'default'),
  path.join(home, '.dsh', 'worlds', 'default', 'room'),
  path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace'),
]) fs.mkdirSync(d, { recursive: true });

// 复制真实脚本到沙箱（sync 子脚本、身份内核），让分发链跑真的实现
for (const f of ['sync-identity-core.mjs', 'shared-journal.mjs', 'zstd-frames.mjs']) {
  fs.copyFileSync(path.join(REPO, 'scripts', f), path.join(root, 'scripts', f));
}
fs.copyFileSync(path.join(REPO, 'identity', '小吉-身份内核.md'), path.join(root, 'identity', '小吉-身份内核.md'));

// 五处目标种子（和真实分发目标一致，只是路径换成沙箱）
const targets = {
  '家 persona': path.join(home, '.dsh', 'worlds', 'default', 'persona.md'),
  'QQ 小鲸鱼': path.join(root, 'roles', '小鲸鱼.md'),
  '微信 AGENTS': path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md'),
  'room 记忆': path.join(home, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md'),
  '桥接副本': path.join(root, 'state', 'agents', '我们的记忆.md'),
};
// 种子必须带真实锚点，否则 sync 脚本 NO_ANCHOR 退出（跟 test-identity-core-consistency.mjs 同款）
const seeds = {
  '家 persona': '## 性格\n',
  'QQ 小鲸鱼': '## 二、我偏着老大\n',
  '微信 AGENTS': '## 二、我偏心\n',
  'room 记忆': '# 我们的记忆\n',
  '桥接副本': '# 我们的记忆\n',
};
for (const [k, file] of Object.entries(targets)) {
  fs.writeFileSync(file, seeds[k], 'utf8');
}

// 注入一条独处 EXECUTE 事件到沙箱审计链（用完全真实的结构）
const uniq = '探针便签-' + Date.now();
const auditRow = {
  actor: 'autonomous-agent', event: 'EXECUTE', ts: new Date(T).toISOString(),
  detail: { action: 'write_playground', reason: '内部理由不许进', target: `/srv/\playground\\${uniq}.md` },
  seq: 0, prev_hash: 'GENESIS', hash: 'probe',
};
fs.writeFileSync(path.join(root, 'state', 'audit.jsonl'), JSON.stringify(auditRow) + '\n', 'utf8');

const env = { ...process.env, SJ_ROOT: root, SJ_HOME: home };
const run = spawnSync(process.execPath, [SCRIPT, '--once'], { env, cwd: root, encoding: 'utf8', timeout: 30_000 });
const out = (run.stdout || '') + (run.stderr || '');

// B1 完整链没崩
t('B1 采集分发链退出码 0', () => {
  assert.equal(run.status, 0, `退出码 ${run.status}: ${out.slice(-300)}`);
});

// B2 独处事件被采集（added ≥ 1）
t('B2 独处事件被采集', () => {
  const j = path.join(home, '.dsh', 'worlds', 'default', 'shared-journal.jsonl');
  assert.ok(fs.existsSync(j), '日记没生成');
  const rows = fs.readFileSync(j, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  assert.ok(rows.some((e) => e.source === 'autonomous' && e.text === '在游乐场写了一张便签'));
});

// B3 五处人格文件都真出现独处记录（这是探针的核心：不是"脚本跑过"，是"记忆到了"）
t('B3 五处人格文件都出现 [独处·我方]', () => {
  for (const [k, file] of Object.entries(targets)) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('[独处·我方]'), `${k} 没出现独处记录`);
    assert.ok(text.includes('在游乐场写了一张便签'), `${k} 没出现独处正文`);
  }
});

// B4 隐私红线同时被守住（路径/内部理由没进人格）
t('B4 路径和内部理由没进人格', () => {
  for (const [k, file] of Object.entries(targets)) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(uniq), `${k} 漏了文件名`);
    assert.ok(!text.includes('内部理由不许进'), `${k} 漏了内部理由`);
  }
});

// B5 心跳真的写了（跑过这件事也可观测）
t('B5 心跳文件写了', () => {
  const hb = path.join(root, 'state', 'shared-journal.last');
  assert.ok(fs.existsSync(hb), '心跳没写');
  const j = JSON.parse(fs.readFileSync(hb, 'utf8'));
  assert.equal(j.syncOk, true);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
