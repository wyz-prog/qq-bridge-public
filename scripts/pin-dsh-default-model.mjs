#!/usr/bin/env node
// pin-dsh-default-model.mjs — 把 profile 里 `agent-default-model` 的 provider/model 钉成指定值。
//
// 为什么单独一个脚本：这段配置有两个容易踩的点。
//   ① 它在 `cordis.patch.yml` 里的位置是「`- id: agent-default-model` 块」，
//      同一份文件里还有几十个别的插件块，reggae 式全文替换很容易连带改到别处。
//   ② 它是 DSH **启动时**读的，所以「什么时候写」比「怎么写」更要紧：
//      桥接每次唤醒都会 selectModel 顺手把全局默认写回群聊链头档，
//      所以必须挑「进程已死、还没拉起」的窗口写 —— 见 scripts/restart-dsh-when-idle.mjs
//      里杀掉之后、launch() 之前那段守卫块。
//      （2026-11-15 起 asar 里那次回写已被 patch-dsh-asar-default-model.mjs 切断，
//       但「启动时读」这一点没变，仍然要在拉起前写。）
//
// 用法:
//   node scripts/pin-dsh-default-model.mjs --provider codearts --model openpangu-2.0-pro --effort low
//   node scripts/pin-dsh-default-model.mjs --check          # 只打印当前值
//   node scripts/pin-dsh-default-model.mjs --provider X --model Y --no-effort   # 删掉 reasoningEffort 行
//   --file <path> 可覆盖默认的 cordis.patch.yml 路径（测试用）。
// 为什么用 --no-effort 而不是 `--effort ''`：Windows 上 execFileSync 传空字符串实参
// 会被吞掉或被当成缺值，实测不可靠；显式开关才稳。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
};
const CHECK = argv.includes('--check');
const NO_EFFORT = argv.includes('--no-effort');
const provider = argOf('--provider');
const model = argOf('--model');
// --no-effort 与 --effort '' 等价（后者在 Windows 上传参不可靠，只留作兼容）
const effortArg = NO_EFFORT ? '' : argOf('--effort');
const FILE = argOf('--file')
  || path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

const ENTRY_ID = '- id: agent-default-model';

/** 定位该插件的配置块：[start, end) 行号区间。 */
function locate(lines) {
  const start = lines.findIndex((l) => l.trimEnd() === ENTRY_ID);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^- /.test(lines[i])) { end = i; break; }
  }
  return { start, end };
}

function readCurrent(lines, span) {
  const get = (key) => {
    for (let i = span.start; i < span.end; i += 1) {
      const m = lines[i].match(new RegExp(`^\\s+${key}:\\s*(.*)$`));
      if (m) return m[1].trim();
    }
    return undefined;
  };
  return { provider: get('provider'), model: get('model'), reasoningEffort: get('reasoningEffort') };
}

function main() {
  if (!fs.existsSync(FILE)) {
    console.error(`找不到配置文件: ${FILE}`);
    process.exit(2);
  }
  const text = fs.readFileSync(FILE, 'utf8');
  const lines = text.split('\n');
  const span = locate(lines);
  if (!span) {
    console.error(`文件里找不到 "${ENTRY_ID}" 块: ${FILE}`);
    process.exit(2);
  }
  const cur = readCurrent(lines, span);
  console.log(`配置文件: ${FILE}`);
  console.log(`  当前 agent-default-model: ${cur.provider}/${cur.model}${cur.reasoningEffort ? ` (${cur.reasoningEffort})` : ''}`);

  if (CHECK || (!provider && !model)) {
    console.log('（只读，未改动）');
    return;
  }
  if (!provider || !model) {
    console.error('--provider 与 --model 必须同时给出');
    process.exit(2);
  }

  // 只在该块内改，绝不全文替换
  const want = { provider, model, reasoningEffort: effortArg };
  for (const [key, val] of Object.entries(want)) {
    if (val === undefined) continue;
    const indent = '    ';
    const idx = lines.slice(span.start, span.end).findIndex((l) => new RegExp(`^\\s+${key}:`).test(l));
    if (idx < 0) {
      if (val === '') continue; // 原本就没有这行，删也无需删
      // 行不存在：插在 reason 之前的位置——放进块尾之前一行
      lines.splice(span.end - 1, 0, `${indent}${key}: ${val}`);
      span.end += 1;
      continue;
    }
    const at = span.start + idx;
    if (val === '') lines.splice(at, 1), span.end -= 1; // 空串 = 删掉这行
    else lines[at] = `${indent}${key}: ${val}`;
  }

  const out = lines.join('\n');
  const after = readCurrent(lines, locate(lines));
  if (after.provider !== provider || after.model !== model) {
    console.error(`✗ 写后复核不一致: ${after.provider}/${after.model}`);
    process.exit(1);
  }
  if (out === text) {
    console.log('无需改动（已是目标值）');
    return;
  }
  fs.writeFileSync(FILE, out);
  console.log(`✓ 已钉为 ${after.provider}/${after.model}${after.reasoningEffort ? ` (${after.reasoningEffort})` : ''}`);
}

main();
