#!/usr/bin/env node
// patch-dsh-asar-default-model.mjs — 切断「会话切模型顺手改写部署默认模型」这条副作用（等长字节替换）。
//
// 为什么需要：
//   DSH 的 session-controller 在 selectModel() 里做了两件事——
//     1) agent.model.select(selected)        把会话切到目标档（我们需要的）；
//     2) agentDefaultModel.saveSelection(...) 顺手把**部署级默认模型**也写一遍（fire-and-forget）。
//   而桥接（src/bridge.js）是「模型调度的唯一主人」，每次唤醒都会 selectModel。
//   于是群聊一醒来就把 ~/.dsh/profiles/desktop/cordis.patch.yml 里
//   agent-default-model 的 provider/model 冲成群聊链头档（还会带上 vision-router 的
//   <provider>-vision 孪生 route，那是运行期别名，静态 providers 表里查不到 →
//   scripts/verify-dsh-default-model.mjs 判为坏档，doctor 第 [10] 项转红）。
//   实测 2026-11-15 00:12 改成 codearts/openpangu-2.0-pro，00:19 被冲成
//   zhipu-vision/glm-4-flash，00:25 又被冲成 zhipu-vision/glm-4-flash-250414 —— 改不动。
//
// 补什么：
//   只把 2) 那一次调用换成 resolved promise，**保留 1)**（会话切档照旧）。
//   initializeDefaultModel()（首登时无 provider key 才跑的引导）里的
//   await ...saveSelection(selection) 一字不动 —— 那是正当写入，不是副作用。
//
// 为什么是等长替换：
//   asar 是「header + 定长数据区」，任何长度变化都会让后面所有条目的 offset 失效。
//   本脚本把 69 字节换成 69 字节，header / offset / 文件总长一个字都不动。
//
// 为什么每次升级都要重打：安装包会整个覆盖 resources/app.asar。
//
// 2026-12-02 改造（与 patch-dsh-asar-effort.mjs 一起）：
//   · header 解析与写回收敛到 scripts/lib-asar-patch.mjs（两份漂移过）；
//   · 状态判定加**条目内容哈希**（sha256），能区分「已打」「官方原样」「被覆盖」；
//   · 备份按内容哈希去重 —— 原来每次都 copyFileSync 整个 199MB 的 app.asar，
//     本脚本已被接进 DSH 重启流程，于是每次重启都多一份 199MB 备份（磁盘堆成山）。
//     现在同一份内容只备一次，文件名带内容哈希前缀。
//
// 用法:
//   node scripts/patch-dsh-asar-default-model.mjs --check     # 只报告当前状态
//   node scripts/patch-dsh-asar-default-model.mjs --apply     # 备份 + 打补丁
//   node scripts/patch-dsh-asar-default-model.mjs --apply --restore  # 回滚
// 生效时机：DSH 启动时加载。打完补丁要等 DSH 下次重启才生效（scripts/restart-dsh-when-idle.mjs）。
import fs from 'node:fs';
import { DEFAULT_ASAR, readHeader, readEntryBuffer, contentHash, countOf, backupAsar, writeEntry, syntaxOk, listAsarBackups } from './lib-asar-patch.mjs';
// 2026-12-02：替换规则搬进 lib-asar-patches.mjs（规则唯一真源，
// 与 patch-dsh-asar-effort.mjs 和 restart-dsh-when-idle.mjs 的自检共用一份）。
import { RULES } from './lib-asar-patches.mjs';

const ASAR = DEFAULT_ASAR;
const RULE = RULES.find((r) => r.id === 'defaultmodel');
const ENTRY = RULE.entry;

const CHECK = process.argv.includes('--check');
const APPLY = process.argv.includes('--apply');
const RESTORE = process.argv.includes('--restore');

// 官方原样（69 字节）：selectModel 里那次 fire-and-forget 的默认模型回写
const ORIGINAL = RULE.groups[0].from;

// 打补丁后（同样 69 字节）：只 await 一个已 resolve 的 promise，.catch 链保持可用但不写盘
// （等长补空格的具体构造在 lib-asar-patches.mjs 里，与自检共用，避免两处漂移）。
const PATCHED = RULE.groups[0].to;

function main() {
  if (!fs.existsSync(ASAR)) {
    console.error('找不到 app.asar: ' + ASAR);
    process.exit(2);
  }
  if (Buffer.byteLength(PATCHED) !== Buffer.byteLength(ORIGINAL)) {
    console.error('✗ 替换对不等长 (' + Buffer.byteLength(ORIGINAL) + ' vs ' + Buffer.byteLength(PATCHED) + ')，拒绝执行');
    process.exit(2);
  }

  const fd = fs.openSync(ASAR, 'r');
  let json; let baseOffset; let abs; let buf;
  try {
    ({ json, baseOffset } = readHeader(fd));
    const r = readEntryBuffer(fd, json, baseOffset, ENTRY);
    abs = r.abs; buf = r.buf;
  } finally {
    fs.closeSync(fd);
  }

  const src = buf.toString('utf8');
  const hash = contentHash(buf);
  const nOrig = countOf(src, ORIGINAL);
  const nPatched = countOf(src, PATCHED);

  console.log('条目: ' + ENTRY.join('/'));
  console.log('  offset=' + (abs - baseOffset) + ' (abs ' + abs + ')  size=' + buf.length);
  console.log('  官方原样片段 ×' + nOrig + ' / 已打补丁片段 ×' + nPatched);
  console.log('  内容哈希 sha256=' + hash.slice(0, 16) + '…');

  const state = nPatched === 1 ? 'patched' : nOrig === 1 ? 'official' : 'unknown';
  console.log('  当前状态: ' + (state === 'patched' ? '已打补丁' : state === 'official' ? '官方原样' : '未知（两种片段都不唯一命中）'));

  if (state === 'unknown') {
    console.error('✗ 无法判定状态，可能是换了 DSH 版本、这段代码被改写。请重新定位调用点后再改脚本。');
    process.exit(2);
  }

  if (CHECK || (!APPLY && !RESTORE)) {
    console.log('（只检查，未改动）');
    return;
  }

  // 幂等判定要**按方向**分：--restore 是往官方版走，--apply 是往补丁版走。
  // 旧版只判「已是 patched 就不动」，于是 --restore 打在已打补丁的 asar 上会短路返回，
  // 看着像「回滚成功」，其实什么都没做 —— 回滚按钮失灵是最难查的一类静默失效。
  if (RESTORE && state === 'official') { console.log('无需改动（已是官方原样）'); return; }
  // --restore 优先于 --apply（文档用法是 `--apply --restore` 表示回滚）。
  // 旧版这条没排除 RESTORE：两个开关同时给时，APPLY 的短路先命中 →
  // 回滚在「已打补丁」的 asar 上直接返回，看着像成功、其实什么都没做。
  if (APPLY && !RESTORE && state === 'patched') { console.log('无需改动（已打过补丁）'); return; }

  const out = RESTORE ? src.split(PATCHED).join(ORIGINAL) : src.split(ORIGINAL).join(PATCHED);
  if (out.length !== src.length) {
    console.error('✗ 替换后长度变了 (' + src.length + ' -> ' + out.length + ')，拒绝写回');
    process.exit(2);
  }

  const syn = syntaxOk(out);
  if (!syn.ok) {
    console.error('✗ 替换后语法检查不通过，拒绝写回: ' + syn.err);
    process.exit(1);
  }

  // 备份按内容哈希去重：同一份内容不重复备 199MB。
  const bak = backupAsar(ASAR, 'defaultmodel');
  console.log((bak.reused ? '备份（复用已有）: ' : '备份: ') + bak.path);

  writeEntry(ASAR, abs, out);

  // 复核：重新从磁盘读回，确认片段命中且文件大小未变
  const vfd = fs.openSync(ASAR, 'r');
  const vbuf = Buffer.alloc(buf.length);
  fs.readSync(vfd, vbuf, 0, vbuf.length, abs);
  fs.closeSync(vfd);
  const vsrc = vbuf.toString('utf8');
  const ok = RESTORE ? countOf(vsrc, ORIGINAL) === 1 : countOf(vsrc, PATCHED) === 1;
  console.log(ok ? '✓ 写回并复核通过（文件大小未变）' : '✗ 复核失败');
  if (!ok) process.exit(1);
  console.log('提醒：asar 是 DSH 启动时加载的，需 DSH 重启后才生效（用 scripts/restart-dsh-when-idle.mjs）。');
  // 备份体检：同内容的备份只留一份，多余的报出来（不自动删 —— 删除要走 mavis-trash）。
  const dups = listAsarBackups(ASAR).filter((b) => b.dupOf);
  if (dups.length) {
    console.log('提示：asar 备份里有 ' + dups.length + ' 份内容重复（每份 ' + (dups[0].mb) + 'MB）：');
    for (const d of dups) console.log('  ' + d.name + ' 与 ' + d.dupOf + ' 相同');
    console.log('  确认后可自行清理（删除请走 mavis-trash，勿用永久删除命令）。');
  }
}

main();
