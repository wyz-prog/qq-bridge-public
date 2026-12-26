#!/usr/bin/env node
/**
 * .dsh 运行态写入闸（2026-12-18，agent 契约 17/18）。
 *
 * AGENTS.md 有一条一直只能靠人：「改 /home/user/.dsh/ 要先问」。
 * 之前想过做 .dsh 目录快照比对，被否了——那目录顶层全是每分钟都在变的运行时文件
 * （.dshw-usage.json 1.3MB），快照天天报噪，等于给自己造红。
 *
 * 换个切面：不去看「目录变了没」，只看「这一笔有没有**新开**一个写入口子」。
 * 判据：
 *   ① 只看新增文件（git diff --cached --diff-filter=A）——老文件里的历史引用一律不碰，
 *      所以 147 个既有引用不会引发任何误报；
 *   ② 只有「同一行里既出现 .dsh 路径、又出现写动作」（write/append/mkdir/rm/unlink/
 *      rename/copy/truncate/patch）才算写入点，纯读 .dsh 不受影响；
 *   ③ 命中就要交代：COMMIT_BATCH 的 why/how/verify 里提到 dsh / 运行态 / 先问 之一，
 *      或文件登记在 docs/dsh-writes.json 的 allow 里（明知故犯也要留痕）。
 *
 * 明确不做「禁止」：真该写 .dsh 的地方（比如桥接要落状态）拦死只会被 --no-verify 绕过，
 * 留痕比假装不允许有用。
 *
 * 用法：
 *   node scripts/dsh-writes-gate.mjs --staged
 *   node scripts/dsh-writes-gate.mjs --root <dir> --files a.mjs,b.mjs [--batch <json>]
 *   node scripts/dsh-writes-gate.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const SPEC = 'docs/dsh-writes.json';
export const DSH_PATH = /(?:^|[\\/])\.dsh(?:[\\/]|$)/;
export const WRITE_OP = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|truncate|transformFile|patch)\b/;
export const ACK_WORDS = ['dsh', '运行态', '先问', '问了'];

/** 一行是不是「往 .dsh 里写」 */
export function isWriteLine(line) {
  const s = String(line || '');
  if (/^\s*(\/\/|\*|#)/.test(s)) return false; // 注释不算
  return DSH_PATH.test(s) && WRITE_OP.test(s);
}

/** 文件里命中的写入行（行号 + 原文裁剪） */
export function hitsInText(text, file = '') {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((l, i) => {
    if (isWriteLine(l)) out.push({ file, line: i + 1, text: l.trim().slice(0, 160) });
  });
  return out;
}

export function readAllow(root = '.') {
  const p = path.resolve(root, SPEC);
  if (!fs.existsSync(p)) return [];
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(j.allow) ? j.allow : [];
  } catch {
    return [];
  }
}

export function ackedBy(text) {
  const s = String(text || '').toLowerCase();
  return ACK_WORDS.some((w) => s.includes(w.toLowerCase()));
}

/**
 * @param {object} o
 * @param {string[]} o.files  新增文件名（相对仓库根）
 * @param {string} [o.batchText] COMMIT_BATCH 的 why/how/verify 拼起来
 */
export function evaluate({ files = [], root = '.', batchText = '', allow } = {}) {
  const list = allow || readAllow(root);
  const hits = [];
  for (const f of files) {
    const abs = path.resolve(root, f);
    if (!fs.existsSync(abs) || !/\.(m?js|cjs|ts|ps1|sh|bat|cmd|py)$/i.test(abs)) continue;
    hits.push(...hitsInText(fs.readFileSync(abs, 'utf8'), f));
  }
  const acked = ackedBy(batchText);
  const unlisted = hits.filter((h) => !list.some((a) => a === h.file || (a.endsWith('/**') && h.file.startsWith(a.slice(0, -2)))));
  const bad = acked ? [] : unlisted;
  return {
    ok: bad.length === 0,
    acked,
    hits: hits.length,
    needAck: unlisted.length,
    bad,
    note: !hits.length
      ? '这一笔没有新开 .dsh 写入口子'
      : acked
        ? `${hits.length} 处 .dsh 写入，说明里已交代 ✓`
        : `${unlisted.length}/${hits.length} 处 .dsh 写入没交代`,
  };
}

export function stagedAddedFiles(root = '.') {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=A'], {
    cwd: path.resolve(root),
    encoding: 'utf8',
  });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function argOf(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

if (path.basename(process.argv[1] || '') === 'dsh-writes-gate.mjs') {
  const root = argOf('--root', process.cwd());
  const json = process.argv.includes('--json');
  const batchFile = argOf('--batch', null) || process.env.COMMIT_BATCH;
  let batchText = '';
  if (batchFile && fs.existsSync(batchFile)) {
    try {
      const d = JSON.parse(fs.readFileSync(batchFile, 'utf8'));
      batchText = [d.why, d.how, d.verify, d.title].filter(Boolean).join('\n');
    } catch { /* 读不了就当没交代 */ }
  }
  let files = argOf('--files', null);
  files = files ? files.split(',').map((s) => s.trim()).filter(Boolean) : stagedAddedFiles(root);
  const r = evaluate({ files, root, batchText });
  if (json) console.log(JSON.stringify(r, null, 2));
  else if (r.ok) console.log(`[dsh 写入] ✓ ${r.note}`);
  else {
    console.error(`[dsh 写入] ✗ ${r.note}（AGENTS.md：改 .dsh 运行态要先问）`);
    for (const b of r.bad) console.error(`  · ${b.file}:${b.line}  ${b.text}`);
    console.error('  做法：在 COMMIT_BATCH 的 why/how 里写清「为什么写 .dsh、问过谁」，或登记进 docs/dsh-writes.json 的 allow。');
  }
  process.exit(r.ok ? 0 : 1);
}