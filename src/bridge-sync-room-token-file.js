// 整函数搬出：syncRoomTokenFile（37 行，原 src/bridge.js L15545~L15581）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSyncRoomTokenFile(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const log = deps.log;
  const roomTokenKeys = deps.roomTokenKeys;
  const roomTokenBlock = deps.roomTokenBlock;
  const socialV2 = deps.socialV2;
  const setPublishedRoomSignature = deps.setPublishedRoomSignature;
  const TOKEN_AGENTS_FILES = deps.TOKEN_AGENTS_FILES;
  const ROOM_TOKEN_BEGIN = deps.ROOM_TOKEN_BEGIN;
  const ROOM_TOKEN_END = deps.ROOM_TOKEN_END;
  const ROOM_AGENTS_FILE = deps.ROOM_AGENTS_FILE;

  const getPublishedRoomSignature = deps.getPublishedRoomSignature;
  function syncRoomTokenFile(force = false) {
    const entries = [];
    for (const key of roomTokenKeys()) {
      const token = socialV2.conversations.get(key)?.agentToken;
      if (token) entries.push({ key, token });
    }
    if (!entries.length) return;
    const signature = entries.map(e => `${e.key}=${e.token}`).join('|');
    if (!force && signature === getPublishedRoomSignature()) return;
    const block = roomTokenBlock(entries);
    const written = [];
    for (const target of TOKEN_AGENTS_FILES) {
      try {
        let existing = '';
        try { existing = fs.readFileSync(target, 'utf8'); } catch {}
        const begin = existing.indexOf(ROOM_TOKEN_BEGIN);
        const end = existing.indexOf(ROOM_TOKEN_END);
        let next;
        if (begin !== -1 && end > begin) {
          next = existing.slice(0, begin) + block + existing.slice(end + ROOM_TOKEN_END.length);
        } else if (existing.trim()) {
          next = `${existing.trimEnd()}\n\n${block}\n`;
        } else {
          next = target === ROOM_AGENTS_FILE ? `# 小吉的房间\n\n${block}\n` : `${block}\n`;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, next, 'utf8');
        written.push(target);
      } catch (error) {
        log(`房间钥匙同步失败（${target}）:`, error?.message ?? error);
      }
    }
    if (!written.length) return;
    setPublishedRoomSignature(signature);
    // 指令文件是每次请求重读的（DSH 文档：已改变的文件会替换其内容），所以不用重开会话。
    log(`房间钥匙已同步：${entries.map(e => e.key).join('、')} → ${written.join(' ； ')}（下一次请求即生效）`);
  }

  return syncRoomTokenFile;
}
