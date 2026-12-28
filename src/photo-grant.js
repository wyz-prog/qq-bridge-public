// 相册授权名单：把"当前活着的 QQ 会话"写成文件，给 her-world 读。
//
// 为什么不直接写 life.json：
//   life.json 由 DSH 进程内存持有、整体覆盖写。桥接从外部改，下一次 DSH 写闹钟/收图
//   就会把外部改动冲掉，名单会莫名其妙消失。所以桥接只写自己的 state 目录，
//   her-world 反过来读这个文件，两边谁都不覆盖谁。
//
// 为什么用"整体同步内存映射"而不是逐点 grant/revoke：
//   state.sessions 已经是桥接里唯一可信的"QQ key → DSH sessionId"映射。
//   每次同步整体覆盖，会话换掉/归档/重置都会自然反映，不会漏钩子、不会残留。

import fs from 'node:fs';
import path from 'node:path';

export function createPhotoGrant(stateDir, { log = () => {} } = {}) {
  const file = path.join(stateDir, 'photo-sessions.json');
  // 2026-12-28 修：原来拿整个 body 比 lastBody 去重，而 body 里带 updatedAt（每次调用的新时间戳），
  // 等于永远比不上 → 去重完全失效。接线到 saveState（每回合都调）后会变成热写盘。
  // 现在只比 ids 本身；时间戳只在真的要写的时候生成。
  let lastKey = null;

  function sync(sessions) {
    const ids = [...new Set(
      Object.values(sessions ?? {})
        .filter(v => typeof v === 'string' && v.startsWith('session-')),
    )].sort();

    const key = ids.join('\u0000');
    if (key === lastKey) return false; // 没变化不写盘

    const body = JSON.stringify({ sessions: ids, updatedAt: new Date().toISOString() });
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, body, 'utf8');
      fs.renameSync(tmp, file);   // 原子替换，读方永远看不到半个 JSON
      lastKey = key;
      log(`相册名单已同步：${ids.length} 个会话`);
      return true;
    } catch (error) {
      log(`相册名单写入失败：${error.message}`);
      return false;
    }
  }

  return { sync, file };
}