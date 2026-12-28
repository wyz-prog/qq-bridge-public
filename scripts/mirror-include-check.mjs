#!/usr/bin/env node
/**
 * 镜像边界体检：CI 要用的文件，镜像白名单（scripts/mirror-push.mjs 的 INCLUDE）带了吗？
 *
 * 为什么要有这一条：
 *   2026-12-12 一天内连踩三次同一个形态——本机全绿、CI 红：
 *     ① HANDOFF.md / handoff/ 不在 INCLUDE → verify 2.7「交接单」每轮红
 *     ② data/judge/gold-20.jsonl 不在 INCLUDE → test-judge-reply 直接 exit 1
 *     ③ 未入库的测试写进 test-batch.json → CI 报「找不到文件」
 *   前两次都是**人肉发现**的：先在 CI 上红，再回头看白名单。这条判据把它变成机器话：
 *   把「CI 必需的文件」写成一张清单（scripts/mirror-required.json），
 *   拿 INCLUDE 的匹配规则逐条判，缺谁就点名谁。
 *
 * 判定口径（与 mirror-push.mjs 的 keepPath 一致）：
 *   covered = INCLUDE 里有 i 使 p === i 或 p.startsWith(i + '/')，且 p 不命中 FORBIDDEN。
 *
 * 用法：
 *   node scripts/mirror-include-check.mjs            # 人看
 *   node scripts/mirror-include-check.mjs --json     # 机读
 *   MIRROR_SRC=<file>                                # 自测用：换一份 mirror-push.mjs
 *
 * 退出码：0 全命中；1 有缺口（点名）；2 读不到 INCLUDE（判据自身失效，也要红）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.MIRROR_SRC || path.join(ROOT, 'scripts', 'mirror-push.mjs');
const REQUIRED = path.join(ROOT, 'scripts', 'mirror-required.json');
const JSON_OUT = process.argv.includes('--json');

/** 从源码里抠出 `const INCLUDE = [ ... ];` 与 `const FORBIDDEN = [ ... ];` 的字符串字面量 */
function grabArray(src, name) {
  const at = src.indexOf(`const ${name} = [`);
  if (at < 0) return null;
  const open = src.indexOf('[', at);
  let depth = 0;
  let end = -1;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  const body = src.slice(open + 1, end)
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))          // 去行尾注释
    .join('\n');
  const out = [];
  for (const m of body.matchAll(/'([^']*)'/g)) out.push(m[1]);
  return out;
}

function main() {
  let src;
  try { src = fs.readFileSync(SRC, 'utf8'); } catch (e) {
    return finish({ ok: false, reason: `读不到 ${SRC}：${e.message}` });
  }
  const include = grabArray(src, 'INCLUDE');
  const forbidden = grabArray(src, 'FORBIDDEN');
  if (!include) return finish({ ok: false, reason: `在 ${SRC} 里找不到 const INCLUDE = [...]（判据自身失效）` });

  // FORBIDDEN 在源码里是正则字面量，这里只取其中 .bak-/.env$ 这类"路径片段"式规则足够；
  // 判据只需要知道"INCLUDE 命中了但会被 FORBIDDEN 再踢掉"这种情况，所以用简单片段匹配。
  const forbidFrag = (forbidden || [])
    .map((f) => f.replace(/^\^/, '').replace(/\$$/, ''))
    .filter((f) => !f.includes('(') && !f.includes('.*') && !f.includes('['));

  let req;
  try { req = JSON.parse(fs.readFileSync(REQUIRED, 'utf8')); } catch (e) {
    return finish({ ok: false, reason: `读不到 ${REQUIRED}：${e.message}` });
  }
  const items = Array.isArray(req) ? req : req.required || [];
  if (!items.length) return finish({ ok: false, reason: `${REQUIRED} 里没有 required 项` });

  const rows = items.map((it) => {
    const p = typeof it === 'string' ? it : it.path;
    const why = typeof it === 'string' ? '' : it.why || '';
    const hit = include.find((i) => p === i || p.startsWith(`${i}/`)) || null;
    const killed = hit ? forbidFrag.find((f) => p.includes(f)) : null;
    return { path: p, why, include: hit, covered: Boolean(hit) && !killed, forbiddenBy: killed || null };
  });

  const missing = rows.filter((r) => !r.covered);
  finish({ ok: missing.length === 0, include, rows, missing });
}

function finish(res) {
  if (JSON_OUT) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return process.exit(res.ok ? 0 : res.ok === false && res.reason ? 2 : 1);
  }
  if (res.reason) {
    console.log(`✗ 镜像边界体检跑不起来：${res.reason}`);
    return process.exit(2);
  }
  console.log(`【镜像边界】白名单 ${res.include.length} 条 · CI 必需 ${res.rows.length} 条`);
  for (const r of res.rows) {
    const mark = r.covered ? '✓' : '✗';
    const via = r.covered ? `（由 ${r.include} 覆盖）` : r.forbiddenBy ? `（被 FORBIDDEN 的 ${r.forbiddenBy} 踢掉）` : '（INCLUDE 里没有覆盖它的条目）';
    console.log(`  ${mark} ${r.path} ${via}`);
  }
  if (res.missing.length) {
    console.log(`\n✗ ${res.missing.length} 条 CI 必需要用的文件不在镜像里——这会在 CI 上变红，本机看不出来：`);
    for (const r of res.missing) console.log(`   · ${r.path}${r.why ? `　${r.why}` : ''}`);
    console.log('\n修法：在 scripts/mirror-push.mjs 的 INCLUDE 里加覆盖它的条目（别整目录塞 data/，7.9 MB）。');
    return process.exit(1);
  }
  console.log('\n✓ CI 要用的文件都在镜像边界内');
  return process.exit(0);
}

main();