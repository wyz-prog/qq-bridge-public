#!/usr/bin/env node
/**
 * recon-record.mjs — 开工调研记录落盘器（2026-12-22；2026-12-24 加"真抓 + 摘原文"）
 *
 * 替代"手写 state/recon/*.json"。recon-gate 只校验不生成，本脚本是唯一合法入口。
 *
 * 2026-12-24 为什么加严（老大问「为什么每轮还是不去查社区」）：
 *   旧口径只要求 --source 有字。实测手打一句「MDN 说该走外部 src」就能过闸，
 *   而那页根本没这句话 —— 闸拦得住「忘写」，拦不住「编」。社区口径一致：
 *   DEV.to「never let the model write a reference it did not get from a tool」/
 *   olostep 三层校验 ID→Quote→Support / framers 的 citation-check「words stand on its page」。
 *   所以现在：来源必须真抓一次、正文落盘、quote 必须能在正文里找到，闸再自己 grep 复核。
 *
 * 口径：
 *   · --source 支持 http(s) URL（真 fetch，要求 2xx）或本地文件路径（离线用）
 *   · --quote 必填，≥20 字，必须能在抓下来的正文（剥掉 HTML 标签后）里找到
 *   · 正文落 state/recon/<同名>.body.txt（截断 500KB），闸据此复核，不必联网
 *   · 记录落 state/recon/<日期>-<slug>-<ms>.json，2h 新鲜窗由 recon-gate 判
 *
 * 用法：
 *   node scripts/recon-record.mjs --files=scripts/a.mjs \
 *     --task="fix(x): 一句话" \
 *     --local="本机查到：…" \
 *     --community="社区口径：…" \
 *     --source="https://developer.mozilla.org/..." \
 *     --quote="从那一页原样摘下来的一句话，至少二十个字"
 *   --print  只打印不落盘
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECON_DIR, MIN_QUOTE, needsRecon } from './recon-gate.mjs';
import { atomicWriteJsonSync } from '../src/atomic-write-sync.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODY_LIMIT = 500 * 1024;
const FETCH_TIMEOUT_MS = Number(process.env.RECON_FETCH_TIMEOUT_MS || 15000);

function arg(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p ? p.slice(name.length + 3) : '';
}

const fail = (m) => { console.error('✘ ' + m); process.exit(2); };

/** 归一：剥 HTML 标签、压空白、转小写。两边都用它，避免大小写/换行导致假阴性。 */
export function norm(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function grabSource(src) {
  if (/^https?:\/\//i.test(src)) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(src, {
        redirect: 'follow',
        signal: ac.signal,
        headers: { 'user-agent': 'recon-record/2.0 (local verification)' },
      });
      const raw = await res.text();
      return { kind: 'http', status: res.status, finalUrl: res.url || src, title: (raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1].trim(), body: raw };
    } finally { clearTimeout(timer); }
  }
  const abs = path.isAbsolute(src) ? src : path.join(ROOT, src);
  if (!fs.existsSync(abs)) fail(`--source=${src} 既不是 http(s) URL，也不是存在的本地文件。社区口径要能回溯，本机文档就写相对路径`);
  return { kind: 'file', status: 200, finalUrl: src, title: path.basename(abs), body: fs.readFileSync(abs, 'utf8') };
}

async function main() {
  const files = arg('files').split(',').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean);
  const task = arg('task').trim();
  const local = arg('local').trim();
  const community = arg('community').trim();
  const source = arg('source').trim();
  const quote = arg('quote').trim();
  const printOnly = process.argv.includes('--print');

  if (!files.length) fail('缺 --files=，要写本单改的代码文件（逗号分隔，相对仓库根）');
  if (!local) fail('缺 --local=，写"本机查到什么"（既往结论/本机实现/现网状态）');
  if (!community) fail('缺 --community=，写"社区口径是什么"');
  if (!source) fail('缺 --source=，社区依据要能回溯（http(s) URL 或本机文档路径）');
  if (!quote) fail(`缺 --quote=，必须从来源里原样摘一句（≥${MIN_QUOTE} 字）。闸会拿它去抓下来的正文里核对——编的话对不上`);
  const normQuote = norm(quote);
  if (normQuote.length < MIN_QUOTE) fail(`--quote 剥掉标签/实体后只剩 ${normQuote.length} 字，至少 ${MIN_QUOTE} 字（原始 ${quote.length} 字），只塞 HTML 标签/实体不算引文`);

  const codeFiles = files.filter(needsRecon);
  const ignored = files.filter((f) => !needsRecon(f));
  if (!codeFiles.length) fail(`--files 里没有代码/脚本文件（这些不算：${ignored.join(', ') || '空'}），本单其实不需要调研记录`);

  const grabbed = await grabSource(source);
  if (grabbed.kind === 'http' && (grabbed.status < 200 || grabbed.status >= 300)) {
    fail(`--source 取回 HTTP ${grabbed.status}（${grabbed.finalUrl}）。取不到就不算查到，换一个能打开的页面或写「未查实」并把结论降级`);
  }
  const body = grabbed.body.slice(0, BODY_LIMIT);
  if (!norm(body).includes(normQuote)) {
    fail(`--quote 在来源正文里找不到（来源 ${grabbed.finalUrl}，正文 ${body.length} 字）。\n  要么摘的是别处的话，要么来源不对。原文前 200 字供对照：\n  ${norm(body).slice(0, 200)}`);
  }

  const at = (arg('now') || '').trim() || new Date().toISOString();
  const slugSrc = arg('slug') || task || 'recon';
  const slug = slugSrc.replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'recon';
  const stamp = at.slice(11, 23).replace(/[:.]/g, '');
  const baseRel = `${RECON_DIR}/${at.slice(0, 10)}-${slug}-${stamp}`;
  let rel = `${baseRel}.json`;
  for (let i = 2; fs.existsSync(path.join(ROOT, rel)); i += 1) rel = `${baseRel}-${i}.json`;
  const bodyRel = rel.replace(/\.json$/, '.body.txt');

  const record = {
    at,
    ...(task ? { task } : {}),
    files: codeFiles,
    local: { finding: local },
    community: {
      finding: community,
      source,
      quote,
      fetched: {
        kind: grabbed.kind,
        status: grabbed.status,
        finalUrl: grabbed.finalUrl,
        title: grabbed.title,
        bytes: Buffer.byteLength(body, 'utf8'),
        at,
      },
      bodyFile: bodyRel,
    },
  };

  if (printOnly) {
    console.log(JSON.stringify(record, null, 2));
    console.log(`\n（--print 模式，未落盘；去掉 --print 会写到 ${rel} 与 ${bodyRel}）`);
    return;
  }

  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  // 先落正文再落 JSON：JSON 是「指针」，指针一旦在盘上，它指向的正文必须已经在了。
  // 反过来（旧序）中途崩/断电会留下一条记录，evidenceOk 去读 body 却读不到 → 闸报"证据缺失"，
  // 而人看到的是"记录明明写了"。顺序反了才有这个缺口，跟代码量无关。
  fs.writeFileSync(path.join(ROOT, bodyRel), body);
  // 记录本身也走原子写：这份 JSON 是闸唯一读的东西，半截 JSON 会让 retrouver 整窗失效，
  // 而 record 比 body 小得多、写坏概率低但后果重（闸会对整批记录报解析失败）。
  atomicWriteJsonSync(abs, record);
  console.log(`✔ 已写 ${rel}`);
  console.log(`  来源 ${grabbed.finalUrl}（${grabbed.kind} ${grabbed.status}，${record.community.fetched.bytes} 字节）`);
  console.log(`  正文 ${bodyRel}；quote ${quote.length} 字（剥标签后 ${normQuote.length}）已在正文中核对通过`);
  console.log(`  files: ${codeFiles.join(', ')}`);
  if (ignored.length) console.log(`  （忽略非代码文件：${ignored.join(', ')}）`);
  console.log('  下一步：正常走 node scripts/commit-own.mjs …（2 小时内有效）');
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
