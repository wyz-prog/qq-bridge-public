/**
 * 「这句到底是不是她自己说的」——桥接发出的消息指纹。
 *
 * 背景（2026-10-31 老大）：「他账号有一些话是我用它账号发的，不要乱加记忆」。
 *
 * 小吉的 QQ 号偶尔是老大本人在用。那些话在 QQ 历史里跟 AI 发的完全一样（同一个号、
 * 同一条气泡），补历史一捞回来就被当成「她说过的话」，于是她的记忆里多出一堆
 * 自己从没说过的事 —— 下次聊天她会照着这些人造记忆往下讲。
 *
 * 唯一可靠的区分依据是**桥接到底发没发过这句**。所以每次真正发出去一条，
 * 就记一枚指纹（会话 + 文本 + 时间）；补历史时对不上指纹的自述消息，
 * 一律标成「人手打的」，不往她的记忆里灌。
 *
 * 指纹落盘（state/ai-sent.json）：不落盘的话，桥接一重启指纹就空了，
 * 上一次启动期间她说过的话会被全部误判成人手打的。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-write.js';

const MAX_ENTRIES = 1200;
/** 只跟「同一句话、两小时内」比：更早的同文大概率是巧合，或者早被裁剪掉了。 */
const MATCH_WINDOW_MS = 2 * 3600 * 1000;

export function createAiSentLedger(file) {
  const storeFile = file || path.join(process.cwd(), 'state', 'ai-sent.json');
  /** @type {{k:string,t:string,at:number}[]} */
  let entries = [];
  let saveTimer = null;

  try {
    const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    if (Array.isArray(raw?.entries)) entries = raw.entries.filter((e) => e && e.k && e.t);
  } catch { /* 首次运行没有文件，正常 */ }

  function flush() {
    saveTimer = null;
    // 宿主级原子写：临时文件 + rename 提交，读者只会看到完整的旧文件或新文件。
    // 保持同步签名（由 setTimeout 调用），异步写入的异常就地吞掉——落盘失败不该影响发消息。
    writeFileAtomic(storeFile, JSON.stringify({ version: 1, entries }), {}).catch(() => {});
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(flush, 2000);
    saveTimer.unref?.();
  }

  /**
   * 归一到可比较的形态。
   *
   * 去掉 QQ 表情标记：发送时是 `[[face:微笑]]`，历史里回捞时往往只剩一个表情码或纯文本，
   * 不去掉的话同一条话永远比不上，全被误判成「人手打的」。
   */
  function norm(text) {
    return String(text ?? '')
      .replace(/\[\[face:[^\]]*\]\]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
  }

  return {
    /** 桥接真正把一句话发出去之后调用。 */
    record(key, text, at = Date.now()) {
      const t = norm(text);
      if (!t || !key) return;
      entries.push({ k: String(key), t, at });
      if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
      scheduleSave();
    },
    /** 这句话是桥接发的吗？（补历史时用来分辨「AI 说的」和「老大手动打的」） */
    wasSentByBridge(key, text, at = Date.now()) {
      const t = norm(text);
      if (!t) return false;
      const since = Number(at) - MATCH_WINDOW_MS;
      const until = Number(at) + MATCH_WINDOW_MS;
      return entries.some((e) => e.k === String(key) && e.t === t && e.at >= since && e.at <= until);
    },
    /**
     * 该会话最后一次「桥接真正发出」的时间（毫秒，没有则 0）。
     * 用途（2026-12-08）：重连恢复在途回合时判断这一轮断线前是否已经开过口 ——
     * 开过口就不再纠偏重投，免得同一句话被二次生成再发一遍。
     */
    lastSentAt(key) {
      let last = 0;
      for (const e of entries) if (e.k === String(key) && e.at > last) last = e.at;
      return last;
    },
    /** 调试/测试用。 */
    size() { return entries.length; }
  };
}
