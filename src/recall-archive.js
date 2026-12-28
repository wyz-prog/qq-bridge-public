// 撤回留档：把 QQ 侧的 group_recall / friend_recall 事件落到本地 jsonl。
//
// 只做本地记录，不做任何自动回复、不外发。原文能不能拿到取决于桥接的消息缓冲里
// 是否还留着那条（social.recentMessages / socialV2.conversations 的最近窗口），
// 拿不到就只记事件本身（found=false），不伪造内容。
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 5 * 1024 * 1024;

export function appendRecallArchive(stateDir, rec) {
  try {
    const file = path.join(stateDir, 'recall-archive.jsonl');
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(stateDir, 'recall-archive.1.jsonl'));
    } catch {}
    fs.mkdirSync(stateDir, { recursive: true });
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function recallArchivePath(stateDir) {
  return path.join(stateDir, 'recall-archive.jsonl');
}
