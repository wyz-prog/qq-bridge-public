#!/usr/bin/env node
// patch-dsh-world-album-qq.mjs — 把相册工具（keep_photo/list_photos/forget_photo）挂到 QQ 通道，可重复执行。
//
// 背景（2026-12-13）：
//   上游 dsh-world 0.8.9 的 photoTools 只注册在 life runtime（家会话），且 inside 要求
//   agent.id === state.homeSessionId。结果是她在 QQ 私聊/群聊里看得见图、却收不了图，
//   问「相册」也说没找到。用户要的是「一个她」——在家能收，在外面也能收。
//
// 改动（两处，均幂等）：
//   1. lib/index.js：createQqNativeModule 的 deps 补 photos（photoStore 工厂）。
//   2. lib/ecosystem/qq-native/index.js：attach 时把 photoTools 拼进 qq tool 组，
//      import photoTools；inside 用 QQ 自己的 inside(agent)，不锁 homeSessionId。
//
// 为什么走 patch：dsh-world 是装出来的包，DSH 升级/重装会整份覆盖 node_modules。
// 由 restart-dsh-when-idle.mjs 的补丁链在拉起前调用；手动可 --dry-run 看命中。
//
// 用法：node scripts/patch-dsh-world-album-qq.mjs [--dry-run] [--profile-dir <目录>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MARK = '[album-qq-patch]';
const DRY = process.argv.includes('--dry-run');

function readIf(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
function writeChecked(file, text) {
  if (DRY) return;
  const tmp = `${file}.albumpatch.tmp.js`;
  fs.writeFileSync(tmp, text);
  try {
    execFileSync(process.execPath, ['--check', tmp], { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: 'pipe' });
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`改完语法没过 node --check，不落盘：${String(error?.stderr ?? error?.message ?? error).slice(0, 300)}`);
  }
  fs.renameSync(tmp, file);
}

function patchLibIndex(file) {
  const text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 lib/index.js' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过相册→QQ' };
  const anchor = `                        bindHomeSession: q.bindHomeSession ?? 'owner',\n                    }),\n                });`;
  const replacement = `                        bindHomeSession: q.bindHomeSession ?? 'owner',\n                    }),\n                    // ${MARK} 相册也交给 QQ 侧\n                    photos,\n                });`;
  if (!text.includes(anchor)) return { state: 'fail', note: '锚点没找到（上游改版）：createQqNativeModule deps 尾部' };
  writeChecked(file, text.replace(anchor, replacement));
  return { state: 'patched', note: 'createQqNativeModule deps 补 photos' };
}

function patchQqNative(file) {
  let text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 qq-native/index.js' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过相册→QQ' };
  const importAnchor = `import { createQqTools } from "./tools.js";`;
  const importNew = `${importAnchor}\nimport { photoTools } from "../../life/photoTools.js"; // ${MARK}`;
  const toolsAnchor = `const tools = createQqTools({`;
  const toolsNew = `const tools = [...createQqTools({`;
  const tailAnchor = `            activeReplyTarget: () => home.replyTarget(agent),\n        });\n        attached.set(agent, offerToolGroup(deps.toolCatalog, agent, 'qq', tools, () => !stopped && inside(agent), () => detach(agent)));`;
  const tailNew = `            activeReplyTarget: () => home.replyTarget(agent),\n        })];\n\n        // ${MARK} 相册独立成 photos 组：open_tool_group 目录里会直接出现「photos: Album photos」\n        let disposePhotos = null;\n        if (deps.photos) {\n            disposePhotos = offerToolGroup(deps.toolCatalog, agent, 'photos', photoTools({\n                agent,\n                store: deps.photos,\n                attachments: () => deps.ctx.get('attachments'),\n                inside: () => !stopped,\n            }), () => !stopped, () => detach(agent));\n        }\n        const disposeQq = offerToolGroup(deps.toolCatalog, agent, 'qq', tools, () => !stopped && inside(agent), () => detach(agent));\n        attached.set(agent, () => {\n            try { disposeQq(); } catch { /* ignore */ }\n            if (disposePhotos) { try { disposePhotos(); } catch { /* ignore */ } }\n        });`;
  for (const [label, a] of [['import', importAnchor], ['tools', toolsAnchor], ['tail', tailAnchor]])
    if (!text.includes(a)) return { state: 'fail', note: `锚点没找到（上游改版）：${label}` };
  text = text.replace(importAnchor, importNew).replace(toolsAnchor, toolsNew).replace(tailAnchor, tailNew);
  if (!text.includes(MARK)) return { state: 'fail', note: '注入后标记缺失，拒绝落盘' };
  writeChecked(file, text);
  return { state: 'patched', note: 'qq attach 拼上 photoTools' };
}

const argOf = (name) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : ''; };
let profiles = [];
const one = argOf('--profile-dir');
if (one) profiles = [path.resolve(one)];
else {
  const roots = [path.join(process.env.USERPROFILE || os.homedir(), '.dsh', 'profiles'), 'D:/agent-data/.dsh/profiles'];
  const found = [];
  for (const root of roots) {
    try {
      found.push(...fs.readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== 'node_modules')
        .map((e) => path.join(root, e.name))
        .filter((dir) => fs.existsSync(path.join(dir, 'node_modules', 'dsh-world', 'lib', 'life', 'photoTools.js'))));
    } catch { /* 路径不存在就跳过 */ }
  }
  profiles = [...new Set(found)];
}
if (!profiles.length) { console.log('[album-qq-patch] 没找到装 dsh-world 的 profile，跳过'); process.exit(0); }

let failed = 0;
for (const profile of profiles) {
  const base = path.join(profile, 'node_modules', 'dsh-world', 'lib');
  const name = path.basename(profile);
  for (const [label, fn, file] of [['index.js', patchLibIndex, path.join(base, 'index.js')], ['qq-native/index.js', patchQqNative, path.join(base, 'ecosystem', 'qq-native', 'index.js')]]) {
    try {
      const r = fn(file);
      if (r.state === 'fail') { failed += 1; console.log(`[album-qq-patch] ✗ ${name}/${label}：${r.note}`); }
      else console.log(`[album-qq-patch] ${r.state === 'already' ? '·' : '✓'} ${name}/${label}：${r.note}${DRY && r.state !== 'already' ? '（dry-run 未写入）' : ''}`);
    } catch (error) {
      failed += 1;
      console.log(`[album-qq-patch] ✗ ${name}/${label}：${String(error?.message ?? error).slice(0, 300)}`);
    }
  }
}
process.exit(failed ? 1 : 0);