/**
 * 从 reply-quality.js 切出的「foldRepeatedPhrase」。
 * 由 scripts/factory-cut.mjs 生成：段原文逐字搬运，只补了 import 头，未改一行实现。
 * 主文件仍 import 本模块，对外行为不变。
 */

export function foldRepeatedPhrase(s) {
  // 2026-12-01：折叠判据从「无脑折」改为社区保守原则（宁可漏删，不误删口语强调）。
  // 参考：Bangla ASR 叠词消歧论文（高 precision 低 recall 是 feature 不是 bug）、
  // Antislop 的 n-gram 阈值、Agent Patterns「Echo Recognition」（重复=强调，不是噪音）。
  // 三条判据（满足任一才折）：
  //   ① 重复单元 >=5 字 —— 长句/长短语复读才像卡带（好～那我等你修好啦～）；
  //   ② 重复单元含标点/空格 —— 带停顿的强调式重复（你回，你回，你回嘛）；
  //   ③ 单字连排除外 —— 「谢谢谢谢谢谢你/哈哈哈」是叠词，旧版 3 字符窗口
  //      错位匹配成「谢谢谢」×2，折出「谢谢谢你」半截词，这里直接放过。
  // 3 字以内的纯短语叠用（怎么会怎么会/拜托了拜托了/对不起对不起）一律保留。
  // 真卡带另有跨气泡重叠去重兜底（ratio>0.7），气泡内放宽不会放跑循环。
  const keepUnit = (unit, whole) => {
    if (!unit) return false;
    // 2026-12-02：QQ 小表情连发是老大要的效果，不是复读卡带。
    // 现场「我明明发了三个左亲亲」——[[face:左亲亲]]×3 被下面的 len>=5 判据
    // 折成一个，对方只收到一个。表情标记整段放过折叠，几个就发几个。
    if (unit.includes('[[face:') || unit.includes('[face:')) return true;
    if (/^([\p{L}\p{N}])\1+$/u.test(unit)) return true; // 单字连排
    // 2026-12-01 边界优化：3-4 字纯短语四连 = 卡带。
    // 口语强调到三次就到顶（对不起对不起对不起），四次以上几乎必是复读；
    // 用整段匹配里重复单元出现次数判定，不引入词表。单字连排在上一行已放过，不受影响。
    if (whole && unit) {
      const esc = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const cnt = (whole.match(new RegExp(esc, 'gu')) || []).length;
      if (cnt >= 4) return false; // 四连 → 折
    }
    const len = [...unit].length;
    if (len >= 5) return false;
    if (/[\s，,。；;：~～]/.test(unit)) return false;
    return true; // 3-4 字纯短语叠用（<=3 次）→ 放过
  };
  // 2026-12-02：QQ 小表情整段隔离，折叠只作用于文字。老大要的就是「三个左亲亲」
  // 原样发三个；上面 keepUnit 的 face 例外只挡住「整个 unit 是 face」的情况，
  // 三个连写时第一个正则会把「[[face:x]][[face:x]]」当重复单元错位匹配，
  // 折成两个。这里用私有区哨兵把每个 face 标记换成唯一 token，折叠后原样还原，
  // 从根上保证「几个就发几个」。哨兵字符不会出现在正常聊天文本里。
  const faces = [];
  const marked = s.replace(/\[\[face:[^\[\]]{1,40}\]\]/g, (m) => {
    faces.push(m);
    return `\uE000${faces.length - 1}\uE001`;
  });
  const folded = marked
    // 2026-11-30 23:05：捕获组首字符必须是实词（字母/数字），不能是标点。
    // 旧版 .{3,}? 让「，你回」（标点+2字）凑够 3 字门槛，把撒娇句
    // 「那我可就不敢说你了，你回，你回嘛」误折成「…你回嘛」，吞掉口语重复强调。
    .replace(/([\p{L}\p{N}].{2,}?)(?:\s*[，,。；;：~～]?\s*\1)+/gu, (m, p1) => (keepUnit(p1, m) ? m : p1))
    .replace(/(.{4,}?)(\s*\1)+/g, (m, p1) => (keepUnit(p1, m) ? m : p1));
  return folded.replace(/\uE000(\d+)\uE001/g, (_, i) => faces[Number(i)] ?? '');
}
