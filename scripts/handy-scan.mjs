#!/usr/bin/env node
/**
 * handy-scan.mjs — 小吉「顺手小修」巡检（2026-12-14）
 *
 * 老大要的真人相：她偶尔自己看见一个简单小毛病，用一句话问要不要她顺手弄掉；
 * 她不擅自改仓库，补丁只出草稿，白名单外连草稿都不往深处写。
 *
 * 做什么：
 *   1. 只读扫 logs/*.log 尾部 200 行 + state/audit.jsonl 最近 200 条，
 *      用 classifyBug 收候选，按 fixable 排序；
 *   2. --dry（默认）只打印，不写任何东西；
 *   3. --offer 才写 state/autonomous/handy-offer.json，并追加 state/autonomous/handy.jsonl
 *      一行留痕（做过什么、有没有被采纳）；
 *   4. 白名单内的可修项才把补丁草稿写到 state/autonomous/handy/<时间戳>.patch，
 *      只写 unified diff 文本，绝不 apply。
 *
 * 健壮性：这脚本跑在定时任务里，任何异常都 try/catch 住，缺文件打印提示后退出码 0，
 * 不能把循环搞崩。
 *
 * 用法：
 *   node scripts/handy-scan.mjs            # 只读打印
 *   node scripts/handy-scan.mjs --dry      # 同上
 *   node scripts/handy-scan.mjs --offer     # 节流通过才发问并留痕
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyBug,
  composeOffer,
  shouldOffer,
  planSmallFix,
  KIND_ORDER
} from '../src/autonomous/autonomous-handy-lib.js';

// HANDY_ROOT 仅供测试注入临时根目录；正式运行从脚本位置推仓库根。
const ROOT = process.env.HANDY_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGS_DIR = path.join(ROOT, 'logs');
const AUDIT_FILE = path.join(ROOT, 'state', 'audit.jsonl');
const AUTO_DIR = path.join(ROOT, 'state', 'autonomous');
const OFFER_FILE = path.join(AUTO_DIR, 'handy-offer.json');
const LEDGER_FILE = path.join(AUTO_DIR, 'handy.jsonl');
const PATCH_DIR = path.join(AUTO_DIR, 'handy');

const args = process.argv.slice(2);
const OFFER = args.includes('--offer');

function readTailLines(file, maxLines) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return raw.split(/\r?\n/).filter((l) => l.trim()).slice(-maxLines);
  } catch {
    return [];
  }
}

function collectCandidates() {
  const out = [];
  const seen = new Set();
  let logLines = 0;

  const push = (text, source, action = '') => {
    if (!text) return;
    const bug = classifyBug({ text, source, action });
    const key = `${bug.kind}:${bug.snippet}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(bug);
  };

  // 1) logs/*.log 尾部 200 行（只读）
  try {
    if (fs.existsSync(LOGS_DIR)) {
      for (const name of fs.readdirSync(LOGS_DIR).filter((n) => n.endsWith('.log'))) {
        const lines = readTailLines(path.join(LOGS_DIR, name), 200);
        logLines += lines.length;
        for (const line of lines) push(line, `logs/${name}`);
      }
    } else {
      console.log(`· logs 目录不存在（${LOGS_DIR}），跳过`);
    }
  } catch (e) {
    console.log(`· 读 logs 出错，跳过：${e.message}`);
  }

  // 2) state/audit.jsonl 最近 200 条（只读）
  try {
    if (fs.existsSync(AUDIT_FILE)) {
      for (const line of readTailLines(AUDIT_FILE, 200)) {
        try {
          const obj = JSON.parse(line);
          const text = [obj.event, obj.detail?.action, obj.detail?.error, obj.detail?.reason]
            .filter(Boolean).join(' | ');
          push(text, 'state/audit.jsonl', obj.detail?.action || '');
        } catch {
          // 坏行跳过，不影响整轮
        }
      }
    } else {
      console.log('· state/audit.jsonl 不存在，跳过');
    }
  } catch (e) {
    console.log(`· 读 audit.jsonl 出错，跳过：${e.message}`);
  }

  out.sort((a, b) =>
    Number(b.fixable) - Number(a.fixable) ||
    Number(b.offerable) - Number(a.offerable) ||
    (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)
  );
  return { candidates: out, logLines };
}

function buildPatch(bug, plan) {
  if (bug.kind === 'path-missing') {
    const bad = bug.hints?.[0]?.bad || '?';
    const fix = bug.hints?.[0]?.fix || '?';
    return [
      `--- a/${plan.target}`,
      `+++ b/${plan.target}`,
      '@@ 草稿（未 apply，等老大点头）@@',
      `-${bad}`,
      `+${fix}`,
      ''
    ].join('\n');
  }
  return [
    '--- a/config.json（草稿，未 apply，等老大点头）',
    '+++ b/config.json',
    `@@ 删掉多余的键 ${bug.target} @@`,
    `-"${bug.target}": ...`,
    '+(已删除)',
    ''
  ].join('\n');
}

function printDry({ candidates, logLines }) {
  console.log(`handy-scan：扫了 logs 尾部 200 行 + audit.jsonl 最近 200 条（日志行 ${logLines}）`);
  if (!candidates.length) {
    console.log('· 没扫到像样的小毛病');
    return;
  }
  for (const b of candidates.slice(0, 10)) {
    const mark = b.fixable ? '可问' : (b.offerable ? '可开口' : '她不敢');
    console.log(`· [${b.kind}·${mark}] ${b.target || b.snippet}`);
  }
}

function doOffer(candidates) {
  let lastOfferAt = null;
  try {
    if (fs.existsSync(OFFER_FILE)) {
      lastOfferAt = JSON.parse(fs.readFileSync(OFFER_FILE, 'utf8')).at;
    }
  } catch {
    // 旧文件坏了就当没发过，别卡死
  }

  const now = Date.now();
  if (!shouldOffer({ lastOfferAt, at: now })) {
    console.log('· 离上次发问还不到一天，今天先不吵你');
    return;
  }

  // fixable 是能顺手代劳的；offerable（如 permission）是修不了但该开口求助的，都能进发问
  const eligible = candidates.filter((b) => b.fixable || b.offerable);
  if (!eligible.length) {
    console.log('· 没有她敢伸手或该开口的项，不问了');
    return;
  }

  const pick = eligible[0];
  const text = composeOffer({ bugs: [pick], at: now, presence: pick.source.split('/')[0] });
  const plan = planSmallFix({ bug: pick });

  try {
    fs.mkdirSync(AUTO_DIR, { recursive: true });
    fs.writeFileSync(OFFER_FILE, JSON.stringify({ text, at: now, bug: pick, target: plan.target }, null, 2));
    fs.appendFileSync(LEDGER_FILE, JSON.stringify({
      ts: new Date().toISOString(),
      action: 'offer',
      text,
      bugKind: pick.kind,
      target: plan.target,
      allowed: plan.allowed,
      adopted: null
    }) + '\n');

    if (plan.allowed) {
      fs.mkdirSync(PATCH_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const patchPath = path.join(PATCH_DIR, `${stamp}.patch`);
      fs.writeFileSync(patchPath, buildPatch(pick, plan));
      console.log(`· 补丁草稿已写：${path.relative(ROOT, patchPath)}（未 apply）`);
    }
    console.log(`· 发问已留痕：${path.relative(ROOT, OFFER_FILE)}`);
    console.log(`· ${text}`);
  } catch (e) {
    console.log(`· 写留痕出错，这轮不算数：${e.message}`);
  }
}

function main() {
  try {
    const { candidates, logLines } = collectCandidates();
    if (OFFER) {
      doOffer(candidates);
    } else {
      printDry({ candidates, logLines });
    }
  } catch (e) {
    // 定时任务里跑：任何异常都不能让循环崩，退出码保持 0
    console.log(`· handy-scan 出了点事但不崩：${e.message}`);
  } finally {
    process.exitCode = 0;
  }
}

main();
