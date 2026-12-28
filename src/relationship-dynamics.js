// 关系动态整段注入（2026-11-26）
//
// 社区口径：Mio v0.14 关系演化 —— 阶段变化后，把「关系动态」整段注入 system prompt。
// 我们之前只给一行「阶段指令」，模型只知道现在该放松点，不知道为什么、到什么程度；
// 关系状态的变化必须让模型看得见，它才能演出「关系在变」的感觉。
//
// 硬规矩：
//   1. 只给读得到的事实，不写评价性措辞（不替模型下结论）。
//   2. 缺数据就不给这行（宁缺毋滥）。
//   3. 只放宽不收紧：这一段只描述现状，语气闸门在别处判。

/**
 * 拼一段关系动态。
 * @param {{axesRead?:object, tier?:object, score?:number|null, grudgeScore?:number|null, idleDays?:number|null}} input
 * @returns {string} 空串表示没数据可给
 */
export function relationshipDynamicsBlock(input = {}) {
  const axesRead = input.axesRead || null;
  const tier = input.tier || null;
  const score = Number.isFinite(Number(input.score)) ? Number(input.score) : null;
  const grudge = Number.isFinite(Number(input.grudgeScore)) ? Number(input.grudgeScore) : null;
  const idleDays = Number.isFinite(Number(input.idleDays)) ? Number(input.idleDays) : null;
  if (!axesRead && !tier) return '';

  const lines = ['【关系动态】'];
  const tierName = tier?.name || '陌生';
  const tierNote = tier?.blocked
    ? `（暂定：${tier.reason || tier.blocked}）`
    : '';
  lines.push(`身份：${tierName}${tierNote}`);

  if (axesRead) {
    const a = axesRead.axes || {};
    lines.push(`阶段：${axesRead.stage?.name || '陌生'}｜综合亲近度 ${axesRead.affinity ?? '?'}/10`);
    lines.push(`五轴：信任 ${a.trust ?? '?'}｜好感 ${a.affection ?? '?'}｜尊重 ${a.respect ?? '?'}｜兴奋 ${a.excitement ?? '?'}｜投入 ${a.devotion ?? '?'}`);
    const fam = axesRead.familiarity;
    if (fam && (fam.msgs || fam.days)) lines.push(`相处：聊过 ${fam.msgs || 0} 条、${fam.days || 0} 天`);
  }
  if (score !== null) lines.push(`态度分：${score}`);
  if (grudge !== null) lines.push(`记仇分：${grudge}`);
  if (idleDays !== null && idleDays >= 2) lines.push(`近况：${Math.floor(idleDays)} 天没聊，关系有点淡`);
  return lines.join('\n');
}

export default relationshipDynamicsBlock;
