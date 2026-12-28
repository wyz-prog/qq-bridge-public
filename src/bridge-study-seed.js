// 整函数搬出：pickStudySeed（67 行，原 src/bridge.js L23975~L24041）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPickStudySeed(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const interestSeedsStatus = deps.interestSeedsStatus;
  const ROOT = deps.ROOT;
  const tasteCfg = deps.tasteCfg;
  const mindStore = deps.mindStore;
  const tasteStore = deps.tasteStore;
  const cfg = deps.cfg;
  const PRIVATE_SUBJECT_RE = deps.PRIVATE_SUBJECT_RE;

  function pickStudySeed(key) {
    try {
      // 选题权重（2026-12-03）：ALP「优先学进度快/快忘的」+ MemDream「软衰减」+ PEPA「个性驱动」。
      // 原来均匀随机挑词 = 瞎选；现在按出现次数×新鲜度加权，兴趣词额外加权。
      const weights = new Map();
      const add = (word, w) => {
        const s = typeof word === 'string' ? word : (word && (word.word || word.text));
        if (!s) return;
        const k = String(s).trim();
        weights.set(k, (weights.get(k) || 0) + w);
      };
      // ① 她最近见过的词：出现次数 × 时间衰减（7 天线性衰减，下限 0.15）
      try {
        const raw = mindStore.raw();
        const rec = raw?.conversations?.[key];
        const words = Array.isArray(rec?.seenWords) ? rec.seenWords : [];
        const now = Date.now();
        words.slice(-80).forEach((entry, i) => {
          const at = Number(entry && typeof entry === 'object' && (entry.at || entry.ts)) || 0;
          const ageH = at ? (now - at) / 3600_000 : 72;
          const decay = Math.max(0.15, 1 - ageH / 168);
          add(entry, decay * (0.6 + i / 80));
        });
      } catch {}
      // ② 她记过的兴趣/喜欢：第一人称说出口的偏好，权重 3（她自己的目标，不是随机词）
      try {
        const tcfg = tasteCfg();
        for (const row of tasteStore.list({ limit: 40, cfg: tcfg })) {
          if (!row || typeof row !== 'object') continue;
          if (row.category === 'interest' || row.kind === 'like') {
            if (row.thing) add(row.thing, 3);
          }
        }
      } catch {}
      // ③ 长期兴趣种子池（state/interest-seeds.json）：没聊天、没新词时也有稳定的
      //    「她自己感兴趣的资料」可查——这是「用户不在时自己玩电脑」的米缸。
      try {
        const seedsPath = path.join(ROOT, 'state', 'interest-seeds.json');
        const seeds = JSON.parse(fs.readFileSync(seedsPath, 'utf8'));
        // 派生结果过期（默认 14 天没重算）→ 旧兴趣不再进求知种子，避免拿旧结论当现状。
        if (!interestSeedsStatus(seeds, cfg, Date.now()).stale) {
          for (const s of (Array.isArray(seeds?.seeds) ? seeds.seeds : [])) add(s, 2.5);
        }
      } catch {}
      // 过滤：隐私 / 纯数字 / 太短太长 / 明显不是知识词的
      const clean = [...weights.keys()].filter((w) => {
        const s = String(w || '').trim();
        if (s.length < 2 || s.length > 20) return false;
        if (!mindStore.isKnowledgeSubject(s)) return false; // 知识词质量闸：sorry/wb/异常标签不种
        if (/^\d+$/.test(s)) return false;
        if (PRIVATE_SUBJECT_RE.test(s)) return false;
        if (/^(这|那|你|他|她|它|我|谁|啥|吗|呢|吧|啊|的|了|好|对|是|在|有|和|就|都|也)$/.test(s)) return false;
        return /[\u4e00-\u9fa5a-zA-Z]/.test(s);
      });
      if (!clean.length) return null;
      // 加权随机：权重高的更容易被选中，但仍保留多样性（避免每次同一个词）
      const total = clean.reduce((s, w) => s + (weights.get(w) || 1), 0);
      let r = Math.random() * total;
      for (const w of clean) {
        r -= (weights.get(w) || 1);
        if (r <= 0) return w;
      }
      return clean[clean.length - 1];
    } catch {
      return null;
    }
  }

  return pickStudySeed;
}
