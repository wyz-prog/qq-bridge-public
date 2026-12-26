// 她的日记摘要 → 注入 QQ 私聊（2026-11-17；2026-12-01 改为「只有一本」）
//
// 为什么：家和 QQ 各用一个会话，人会感觉"不是同一个人"。日记（worlds/default/diary/*.md）
// 是她自己这一天真实经历的事，节选进 QQ 私聊，两边才知道彼此过的是什么日子。
// 12-01 起家 / 私聊 / 群聊写的是同一本（老大定调：日记只写一份、由总的她来写），
// 所以这里读到的不再只是「家里那半」，文案也不能再写「在家里写的」。
// 社区里多通道共用同一角色的做法（Mem0 的 user 级记忆域、whale-maid 的共享记忆文件）
// 都是"记忆存一份、入口只做适配"，这里就是那个入口适配。
//
// 边界：
//   - 只给 owner 私聊注入（群聊不注入，避免私生活进群）；
//   - 只读不改，单次 ≤ maxChars，按文件 mtime 缓存 5 分钟；
//   - cfg.socialV2.homeDiary === false 可一键关。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function worldDir(worldId = 'default') {
  // 2026-12-16：测试要造日记，但不能往真实 ~/.dsh/worlds 里写——DSH 的 world watcher 会立刻
  // 持有目录句柄，Windows 上 rmSync 报 ENOTEMPTY / "The handle is invalid"，实测已留下 112 个
  // 残留 test-homelife-* 目录。加环境变量覆盖根目录，只给测试用；线上不设该变量，行为不变。
  const root = process.env.QQBRIDGE_WORLDS_ROOT || path.join(os.homedir(), '.dsh', 'worlds');
  return path.join(root, String(worldId));
}

let cache = null;
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * @param {{worldId?:string, days?:number, maxChars?:number, now?:number}} opts
 * @returns {string} 可直接拼进 prompt 的段落；没有内容时返回空串
 */
export function buildHomeLifeBlock(opts = {}) {
  const dir = worldDir(opts.worldId);
  const days = Math.max(1, Math.min(7, Math.round(Number(opts.days) || 2)));
  const maxChars = Math.max(120, Math.min(2000, Math.round(Number(opts.maxChars) || 600)));
  const diaryDir = path.join(dir, 'diary');

  let files = [];
  try {
    files = fs.readdirSync(diaryDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse()
      .slice(0, days);
  } catch {
    return '';
  }
  if (!files.length) return '';

  const stamp = files.map((f) => {
    try { return `${f}:${fs.statSync(path.join(diaryDir, f)).mtimeMs}`; } catch { return `${f}:0`; }
  }).join('|');
  const now = Number(opts.now) || Date.now();
  if (cache && cache.dir === diaryDir && cache.stamp === stamp && now - cache.at < CACHE_TTL_MS) return cache.text;

  const parts = [];
  let used = 0;
  for (const f of files) {
    let raw = '';
    try { raw = fs.readFileSync(path.join(diaryDir, f), 'utf8'); } catch { continue; }
    const body = raw
      .split('\n')
      .filter((l) => !/^\s*#/.test(l)) // 去掉标题行，只留正文
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!body) continue;
    const slice = body.slice(0, Math.min(280, maxChars - used));
    if (!slice) break;
    parts.push(`· ${f.slice(5, 10)}：${slice}${slice.length < body.length ? '…' : ''}`);
    used += slice.length;
  }
  if (!parts.length) return '';
  const text = `【她写的日记（同一个我，家/私聊/群聊都在这一本）】最近 ${parts.length} 天，节选：\n${parts.join('\n')}`;
  cache = { dir: diaryDir, stamp, at: now, text };
  return text;
}

export function resetHomeLifeCache() {
  cache = null;
}
