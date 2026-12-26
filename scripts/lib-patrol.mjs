#!/usr/bin/env node
/**
 * lib-patrol.mjs — 棘轮闸每日巡逻共用骨架（2026-12-20 抽）
 *
 * 为什么抽：file-cap / truth-source 两道巡逻各自复制了同一套四段分支
 * （OK 删告警 / WARN 写告警 / 闸跑不动当红 / 尾部留痕）。再给 size、module 各
 * 抄一份就是把骨架复制四份——正是要反的补丁堆积。这里把骨架收一处，各包装
 * 只声明「哪道闸、失败怎么列、人看到该干什么」。
 *
 * 判活口径（照 file-cap-patrol / truth-source-patrol）：
 *   · exit 0 → OK，追加日志，删报警文件；
 *   · exit 1 → 有失败，WARN/RED，追加日志尾部明细，写告警文件；
 *   · 闸自己跑不动（非 0/1）或 json 抠不出来 → 当红报，不许显示「一切正常」。
 *
 * 只读：巡逻包装不写闸基线、不释放租约、不重启进程。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');

const pad = (n) => String(n).padStart(2, '0');
function stampNow() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
    + `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/**
 * 跑一道闸并把结果落盘。
 * @param {object} o
 * @param {string} o.gateRel        闸脚本相对 scripts/ 的路径，如 'size-gate.mjs'
 * @param {string} o.logRel         巡逻日志相对 state/ 的路径，如 'size-patrol.log'
 * @param {string} o.alertRel        告警文件相对 state/ 的路径，如 'SIZE-ALERT.md'
 * @param {string} o.title          告警标题
 * @param {string} [o.okNote]       OK 行一句话
 * @param {string} o.meaning         告警含义（给人看的白话）
 * @param {string} o.action          告警处置建议
 * @param {(parsed:any)=>any[]} o.extract  从闸 json 抠失败清单
 * @param {(f:any)=>string} o.render       单条失败渲染成一行 markdown
 * @param {string} [o.stateDir]            覆盖 state 目录（测试隔离用）
 * @param {string} [o.gatePath]            覆盖闸脚本绝对路径（测试隔离用）
 */
export function runPatrol(o) {
  const stateDir = o.stateDir || STATE;
  fs.mkdirSync(stateDir, { recursive: true });
  const LOG = path.join(stateDir, o.logRel);
  const ALERT = path.join(stateDir, o.alertRel);
  const GATE = o.gatePath || path.join(ROOT, 'scripts', o.gateRel);
  const stamp = stampNow();

  const r = spawnSync(process.execPath, [GATE, '--json'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();

  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }

  const broken = r.status !== 0 && r.status !== 1;
  const parseFail = !parsed;
  const failures = parsed ? (o.extract(parsed) || []) : [];
  const tail = out.split(/\r?\n/).filter(Boolean).slice(-14).join('\n');

  if (!broken && !parseFail && r.status === 0) {
    fs.appendFileSync(LOG, `${stamp}  OK ${o.okNote ? ' ' + o.okNote : ''}\n`, 'utf8');
    fs.rmSync(ALERT, { force: true });
    console.log(`[patrol] ${stamp} OK —— ${o.okNote || '闸通过'}`);
    process.exit(0);
  }

  const level = (broken || parseFail) ? 'RED' : 'WARN';
  const reason = broken
    ? `闸跑不动（exit ${r.status}，json 解析=${parsed ? 'ok' : '失败'}）`
    : parseFail
      ? `exit 0 但 stdout 抠不出 JSON（闸 --json 格式漂移、为空或夹杂非 JSON 文本）`
      : '基线外出现新增违规';
  fs.appendFileSync(LOG, `${stamp}  ${level}  exit=${r.status}\n${tail}\n`, 'utf8');

  fs.writeFileSync(ALERT, [
    `# ${o.title}`,
    '',
    `- 时间：${stamp}`,
    `- 结论：${reason}`,
    `- 含义：${o.meaning}`,
    `- 处置：${o.action}`,
    '- 恢复：处理完手动跑一次对应 patrol，绿了这个文件会自动删掉。',
    '',
    `## 失败清单（${failures.length} 个）`,
    '',
    ...(failures.length
      ? failures.map(o.render)
      : ['_闸判失败，但 json 里抠不出清单：多半是闸输出格式变了，去修对应 gate 脚本。_']),
    '',
    '## 原始输出（尾部 14 行）',
    '',
    '```',
    tail || '(没有任何输出)',
    '```',
    '',
  ].join('\n'), 'utf8');

  console.error(`[patrol] ${stamp} ${level} exit=${r.status} —— ${reason}`);
  for (const f of failures) console.error(`  · ${o.render(f)}`);
  process.exit(1);
}
