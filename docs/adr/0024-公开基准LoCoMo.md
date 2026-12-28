# 0024 接公开基准 LoCoMo：先只量召回，不拿它冒充端到端成绩

- 状态：已采纳（2026-12-12）
- 决策人：主 Agent（豆包）
- 关联：`scripts/memory-locomo.mjs`、`src/experience/experience-lib.js`、`src/experience/experience-semantic.js`、ADR-0020、ADR-0023

## 背景

"可评测"一直是九维里最低的一项（2.5）。原因很直白：两套基线（`memory-bench` / `memory-bench --semantic`）都是自己写笔记、自己提问，"分数再高也只证明我们的库认识我们的问法"。用户反复强调评分不许乐观，没有外部尺子就永远说不清 78 分是真还是自嗨。

社区最常用的外部尺子是 **LoCoMo**（ACL 2024，*Evaluating Very Long-Term Conversational Memory of LLM Agents*）：公开 10 段超长对话、5882 个对话轮次、1986 个问题，并且**每个问题带轮级证据标注**（`evidence: ["D1:3"]`）。有证据标注这一点很关键——可以只量"召回有没有把证据轮捞进 top-k"，不必先接 LLM 裁判。

## 决策

写 `scripts/memory-locomo.mjs`，把 LoCoMo 当**召回侧**外部基准：

1. 每段对话摊平成记忆条目（`id = dia_id`、`scene = turn text`、`layer = strategy`）；
2. 召回时**门槛全关**（`minSim 0 / minHits 1 / minScore 0`）——量的是排序，不是"我们的门槛在英文上放不放行"；门槛另由 `memory-abs-bench` 管；
3. 命中 = 该问题标注的任意一条证据轮出现在 top-k；
4. category 5（对抗题，446 条）单独跳过并计数，不混进 R@k；
5. 支持 `--sem` 走完整链路（BM25 + 向量），两种口径分开报；
6. 数据不进仓库（`tmp/` 已在 `.gitignore`），脚本读文件、缺文件时打印下载命令。

## 结果（2026-12-12 实测，10 段 / 1536 计分问题）

| 口径 | R@10 | R@30 | R@50 |
|---|---|---|---|
| 纯字面（bigram + BM25） | **46.1%** | 58.7% | 65.4% |
| 字面 + 语义 | **47.0%** | 60.7% | — |

按类目（纯字面 R@10 / R@50）：single-hop 50.8% / 69.1%、temporal 54.2% / 73.2%、multi-hop 29.8% / 53.9%、open-domain 25.0% / 40.2%。

三条能直接用的结论：

- **语义通道在英文上几乎不涨**（R@10 +0.9pt，R@30 +2.0pt）。同一套通道在中文自建集上是 66.5% → 70.5%（+4pt）。说明 `text-embedding-v4` 的收益强依赖语种，别把中文的收益当成通用结论。
- **multi-hop（29.8%）与 open-domain（25.0%）是硬短板**。前者要跨轮拼接，我们只有"同题多证据"没有关系链；后者靠泛化表述，正是我们 bigram 准入的死角。
- **给足预算也只有 65.4%**（R@50）。所以线上每轮只注入 3 条时，证据覆盖的天花板远低于 46%——这才是"覆盖率 24%"背后更值得警惕的数。

## 后果（说清代价，别自我安慰）

- 好：第一次有了第三方数据、第三方标注、别人也在跑的尺子；改召回能立刻看到外部数字变化，不再只看自建集。
- 坏：**这个数不能和社区的 92.5 / 80.32 / 62.14 直接比**。那些是"检索 + 生成 + LLM 裁判"的端到端 J 分，我们这是纯召回 R@k，两者量纲不同。拿 47% 去对标 92.5% 是错的，拿"我们 80 分"去暗示能打也是错的。
- 缺口：没有端到端口径（要接 LLM 裁判）、没有 CI 基线锁（现在只有 `locomo-bench.jsonl` 留痕）、语料是英文闲聊无技术排障——它测的是"通用长对话证据定位"，不是"QQ 群排障经验召回"。

## 验证

```
curl -sL https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json -o tmp/bench/locomo10.json
node scripts/memory-locomo.mjs                 # 纯字面：R@10 46.1% / R@30 58.7% / R@50 65.4%
node scripts/memory-locomo.mjs --sem           # 字面+语义：R@10 47.0% / R@30 60.7%（约 5 分钟，含向量）
node scripts/memory-locomo.mjs --sample=2 --k=10   # 快速抽查
```

耗时参考：纯字面全量约 23 秒；`--sem` 全量约 285 秒（5882 条向量 + 1536 次语义召回）。