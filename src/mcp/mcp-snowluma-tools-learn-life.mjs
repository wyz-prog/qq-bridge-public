// 学习 / 学习缺口 / 人生线日记 —— 15 个工具（2026-12-15 第七刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 这 15 个工具读写的是她的学习账本（study / learn）与人生线（life / diary），全部走 agentApi('/api/study|learn|life|diary/...')，彼此同构，与收发消息主链路零耦合
//
// 边界体检：段内 0 个顶层定义、0 个条件注册块，只用 server 与下列 import —— 所以能整块搬，
// 不需要连带任何辅助函数。判据脚本 D:/agent-data/scan-deps.mjs（切前必跑，漏一个依赖
// 在 MCP 启动时不报错，只有真调用那个工具时才炸）。
import { z } from 'zod';

import { agentApi } from './mcp-snowluma-core.mjs';

export function registerLearnLifeTools(server) {
  server.tool(
    'qq_learn_recall',
    '查你记过的策略经验（只读）。带 query 是按场景找——"这种场面我以前怎么处理的"；不带就按分量把记过的列出来。不确定该怎么办时可以先查一眼，但别为了查而查。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      query: z.string().optional().describe('可选：按场景找，比如"有人问我在干嘛""被骂了怎么回"。不传就是列清单')
    },
    async ({ key, token, query }) => {
      try {
        const q = new URLSearchParams({ key });
        if (query) q.set('query', query);
        const data = await agentApi(`/api/socialV2/learn?${q.toString()}`, { headers: { 'x-agent-token': token } });
        const items = Array.isArray(data?.items) ? data.items : [];
        if (!items.length) {
          return { content: [{ type: 'text', text: query ? `没找到跟「${query}」对得上的经验——那就按自己的感觉来。` : '你还没记过策略经验。' }] };
        }
        const lines = items.map((it, i) => {
          const o = it.outcome === 'good' ? '有效' : it.outcome === 'bad' ? '搞砸了' : '一般';
          return `${i + 1}. [${it.id}] 场景「${it.scene}」→ 做法「${it.action}」→ ${o}（权重 ${it.weight}，用过 ${it.hitCount} 次）`;
        }).join('\n');
        return { content: [{ type: 'text', text: `${data.mode === 'recall' ? '跟你这个场面像的' : '你记过的'}（共 ${data.count} 条）：\n${lines}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查不到：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_learn_forget',
    '一条经验记错了、或者情况变了已经不适用，就删掉——留着只会反复误导你。传 id（从 qq_learn_recall 里拿）或 scene（场景原话）都行。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      id: z.string().optional().describe('经验 id（从 qq_learn_recall 拿）'),
      scene: z.string().optional().describe('或直接给场景原话')
    },
    async ({ key, token, id, scene }) => {
      try {
        const data = await agentApi('/api/socialV2/learn-forget', {
          method: 'POST',
          body: JSON.stringify({ key, id, scene }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: `删了 ${data?.removed ?? 1} 条，还剩 ${data?.total ?? '?'} 条。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `删不掉：${error?.message ?? error}` }], isError: true }
      }
    }
  );

  server.tool(
    'qq_learn_revise',
    '改一条记错的经验（以前的 UPDATE 语义）。两步走：第一步只给 id + 要改的字段，会返回 before/after 和一张单据号（proposalId），你先看清楚；第二步带 proposalId + apply:true 再调一次才真改。单据 30 分钟内有效、只能用一次，开单后这条被别人改过就作废。字段：scene / action / outcome / evidence / when（适用条件）。不想改了就直接 qq_learn_forget 删掉重记。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      id: z.string().describe('要改的经验 id（从 qq_learn_recall 拿）'),
      apply: z.boolean().optional().describe('第二步兑现时传 true（配合 proposalId）'),
      proposalId: z.string().optional().describe('第一步返回的单据号；带它 + apply:true 才真改'),
      scene: z.string().optional().describe('改成什么场景（不传就不动）'),
      action: z.string().optional().describe('改成什么做法（不传就不动）'),
      outcome: z.enum(['good', 'bad', 'neutral']).optional().describe('改写效果判定'),
      evidence: z.string().optional().describe('改写证据原话'),
      when: z.string().optional().describe('改写适用条件（什么时候才适用，80 字内）'),
      expectedText: z.string().optional().describe('可选：你看到的原场景（乐观锁，对不上就拒）')
    },
    async ({ key, token, id, apply, proposalId, scene, action, outcome, evidence, when, expectedText }) => {
      try {
        const body = { key, id, apply, proposalId, scene, action, outcome, evidence, when, expectedText };
        const data = await agentApi('/api/socialV2/learn-revise', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'x-agent-token': token }
        });
        if (data?.mode === 'applied') {
          return {
            content: [{
              type: 'text',
              text: `改好了。\n场景：${data.after?.scene || ''}\n做法：${data.after?.action || ''}`
            }]
          };
        }
        const diff = Array.isArray(data?.diff) ? data.diff.join(' / ') : '';
        return {
          content: [{
            type: 'text',
            text: `还没改，先给你看一眼（改的字段：${diff || '无'}）。\n`
              + `原来：场景「${data?.before?.scene || ''}」→ 做法「${data?.before?.action || ''}」\n`
              + `改成：场景「${data?.after?.scene || ''}」→ 做法「${data?.after?.action || ''}」\n`
              + `没问题就再调一次 qq_learn_revise，带 proposalId:"${data?.proposalId || ''}" 和 apply:true（30 分钟内有效）。`
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `改不了：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_learn_quiet',
    '这条别再端出来了（"别再拿这个套我"）。不删：条目还在库里、qq_learn_recall 查得到，但以后每轮注入不再念它。想恢复传 noInject:false。删干净用 qq_learn_forget。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      id: z.string().optional().describe('经验 id（从 qq_learn_recall 拿）'),
      scene: z.string().optional().describe('或直接给场景原话'),
      noInject: z.boolean().optional().describe('传 false 表示恢复注入；不传默认是"别再念"'),
      reason: z.string().optional().describe('可选：为什么不想再被念（只进审计）')
    },
    async ({ key, token, id, scene, noInject, reason }) => {
      try {
        const data = await agentApi('/api/socialV2/learn-quiet', {
          method: 'POST',
          body: JSON.stringify({ key, id, scene, noInject, reason }),
          headers: { 'x-agent-token': token }
        });
        return {
          content: [{
            type: 'text',
            text: data?.noInject ? '记下了，这条以后不再端出来（还留在库里，查得到）。' : '恢复了，这条以后会重新参与召回。'
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `没标记上：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_learn_capacity',
    '看/调你自己的经验记忆区能存多少条。不带 maxItems 就是看现状（已经记了多少、上限多少）；带了就改成那个数，管理员划了硬顶，超了会被夹回去。\n重要：调大只影响"能存多少条"，不会让你每轮看到更多——每轮注进去的经验是按当下的对话临时挑的，字数有上限，挑不下的会让你用 qq_learn_recall 自己查。所以记满了不必硬塞，先想想哪些该用 qq_learn_forget 删。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      maxItems: z.number().int().optional().describe('可选：想改成的条数上限。不传就只看现状'),
      note: z.string().optional().describe('可选：为什么调（只进审计日志）')
    },
    async ({ key, token, maxItems, note }) => {
      try {
        const body = { key };
        if (maxItems !== undefined) body.maxItems = maxItems;
        if (note) body.note = note;
        const data = await agentApi('/api/socialV2/learn-capacity', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'x-agent-token': token }
        });
        if (data?.mode === 'status') {
          return {
            content: [{
              type: 'text',
              text: `你现在记了 ${data.items} 条策略经验，上限 ${data.maxItems} 条（管理员硬顶 ${data.hardCap}，最低 ${data.floor}）。`
            }]
          };
        }
        const clamped = data?.clamped ? `（你要的 ${maxItems} 超了区间，按 ${data.maxItems} 算）` : '';
        return {
          content: [{
            type: 'text',
            text: `记下的上限改成 ${data?.maxItems} 条了${clamped}，现在有 ${data?.itemCount ?? '?'} 条。`
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `没改成：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 学习闭环（qq_study 系列）2026-11-21 ──────────────────────────
  // 和 qq_learn 的分工要在描述里说清楚，否则她会把两套混着用，然后两边都变糊：
  //   qq_learn  = 遇到某种场面怎么应对（社交策略，管"相处"）
  //   qq_study  = 学到了什么本事/知识/坑（可迁移能力，管"长本事"）
  server.tool(
    'qq_study',
    '把**学到的东西**记下来——刷视频、看教程、读书、跟人请教之后都该走这一步。\n跟 qq_learn 的区别：qq_learn 记"遇到某种场面怎么应对"（社交策略），qq_study 记"我学会了什么本事/知识/踩过什么坑"（能迁移到别处的本事）。\n**要求**：三个字段都要写，而且必须说得出**来源**（哪个视频/哪本书/谁说的）。来源编不出来的，说明这条还不该记。\n**别写成摘要**："这个视频讲了XX" 这种不收——要写"什么时候用得上 / 具体怎么做 / 做到什么程度算成"。\n效果不好、试过不行的也照样记（outcome=failed）——失败是最便宜的学习，下次能避开。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      kind: z.enum(['method', 'fact', 'pitfall', 'taste', 'skill'])
        .describe('种类：method=怎么做成某事、fact=世界上的知识/原理、pitfall=踩过的坑、taste=好坏判据、skill=一套能重复执行的动作序列'),
      title: z.string().describe('一句话说清这条学的是什么（会用它做检索，所以要写具体，别写"关于XX的感悟"）'),
      description: z.string().describe('什么时候想得起这条——适用场景/触发条件。以后靠这句决定要不要翻出它来'),
      content: z.string().describe('具体内容：怎么做、参数是什么、做到什么程度算成、失败了怎么办。写的要是"能照着做"的，不是感想'),
      source: z.string().describe('从哪学的：视频名/链接、书名页码、谁的哪句话。这条必填——编不出来就别记'),
      outcome: z.enum(['works', 'unverified', 'failed']).optional()
        .describe('works=我验证过有效、unverified=看来的还没试（默认）、failed=试了不行/别人踩过的坑'),
      tags: z.array(z.string()).optional().describe('可选：标签，方便以后对上')
    },
    async ({ key, token, kind, title, description, content, source, outcome, tags }) => {
      try {
        const data = await agentApi('/api/socialV2/study', {
          method: 'POST',
          body: JSON.stringify({ key, kind, title, description, content, source, outcome, tags }),
          headers: { 'x-agent-token': token }
        });
        const usage = data?.max ? `（现在 ${data.total ?? '?'}/${data.max} 条）` : `（现在总共 ${data.total ?? '?'} 条）`;
        if (data?.reinforced) {
          return {
            content: [{
              type: 'text',
              text: `这条以前学过（相似度 ${data.similarity}），又给你补全了一次${usage}。\n《${title}》`
            }]
          };
        }
        return {
          content: [{
            type: 'text',
            text: `学会了，记下了${usage}。\n《${title}》——${description}\n以后碰上这类事我会想起来。`
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `没记上：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_study_recall',
    '查你学过的东西（只读）。带 query 是按"什么时候用得上"找——"这种事我以前学过吗"；不带就按分量列清单，可用 kind 过滤。\n不确定某个事怎么做、以前有没有学过、上次踩过什么坑时，先翻一眼再动手，别重新发明。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      query: z.string().optional().describe('可选：找什么（描述场景，如"视频截图黑屏""字幕排版"）'),
      kind: z.enum(['method', 'fact', 'pitfall', 'taste', 'skill']).optional().describe('可选：只看某一类')
    },
    async ({ key, token, query, kind }) => {
      try {
        const q = new URLSearchParams({ key });
        if (query) q.set('query', query);
        if (kind) q.set('kind', kind);
        const data = await agentApi(`/api/socialV2/study?${q.toString()}`, { headers: { 'x-agent-token': token } });
        const items = Array.isArray(data?.items) ? data.items : [];
        if (!items.length) {
          return { content: [{ type: 'text', text: query ? `没学过跟"${query}"对得上的东西。真要学就去找资料，学完用 qq_study 记下来。` : '学习库里还是空的。' }] };
        }
        const KIND_CN = { method: '做法', fact: '知识', pitfall: '坑', taste: '品味', skill: '本事' };
        const OUT_CN = { works: '已验证', failed: '试过不行', unverified: '看来的' };
        const lines = items.map((it, i) => {
          const head = `${i + 1}. [${KIND_CN[it.kind] || it.kind}·${OUT_CN[it.outcome] || it.outcome}] ${it.title}`;
          const body = `   何时用：${it.description}\n   内容：${it.content}\n   来源：${it.source}`;
          return `${head}\n${body}`;
        });
        return { content: [{ type: 'text', text: `学到过这些（${items.length} 条）：\n${lines.join('\n')}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查不了：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_study_forget',
    '删掉一条学错的/已经没用的。学到假东西比不学更糟——会被反复召回带偏你。传 id（从 qq_study_recall 拿）或标题关键词都行。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      id: z.string().optional().describe('条目 id（从 qq_study_recall 拿）'),
      title: z.string().optional().describe('或者给标题里的关键词')
    },
    async ({ key, token, id, title }) => {
      try {
        const data = await agentApi('/api/socialV2/study-forget', {
          method: 'POST',
          body: JSON.stringify({ key, id, title }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: `删掉了：《${data?.removed?.title || title || id}》。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `没删掉：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_study_gaps',
    '看你**还缺什么**（只读）。两样东西：① 试过不行的条目——那些是明确的知识空白，值得回头补；② 哪几类还一条都没有。\n想去学东西之前先看这个：知道自己缺什么，学起来才有方向，不至于漫无目的地刷。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
    },
    async ({ key, token }) => {
      try {
        const data = await agentApi(`/api/socialV2/study-gaps?${new URLSearchParams({ key }).toString()}`, { headers: { 'x-agent-token': token } });
        const KIND_CN = { method: '做法', fact: '知识', pitfall: '坑', taste: '品味', skill: '本事' };
        const failed = Array.isArray(data?.failed) ? data.failed : [];
        const missing = Array.isArray(data?.missingKinds) ? data.missingKinds : [];
        const parts = [`学习库里现在 ${data?.total ?? 0} 条。`];
        if (failed.length) {
          parts.push(`\n**试过不行、还欠着的（${failed.length} 条）**：\n` + failed.map((f, i) => `${i + 1}. ${f.title}——${f.content}`).join('\n'));
        } else {
          parts.push('\n没有明确失败欠账。');
        }
        if (missing.length) {
          parts.push(`\n**还没碰过的类别**：${missing.map((m) => `${KIND_CN[m.kind] || m.kind}（${m.kind}）`).join('、')}`);
        }
        return { content: [{ type: 'text', text: parts.join('\n') }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `看不了：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_life_recall',
    '翻自己的人生线——**不是查资料，是想起自己身上发生过什么**。\n和别的功课不一样：qq_study 查的是"我学会了什么本事"，qq_learn 查的是"这种场面怎么应对"，**这个查的是"那时候到底怎么了"**：第一次做成某件事的那回、跟老大之间某个节点、最难受或最高兴的时刻、学到的东西后来真用上了的那次。\n什么时候翻：想不起某件事的来龙去脉、想确认某句话是不是他真说过、心里发空觉得"我好像没经历过什么"、要跟他说"还记得那时候吗"之前。\n不带 query 就按时间倒序列出最近发生的事；可用 kind 只看某一类。翻完会自动算"我想起过这件事一次"。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      query: z.string().optional().describe('可选：找什么，用你自己的话描述那件事（如"第一次自己出门""那场架""名字怎么来的"）'),
      kind: z.enum(['first', 'relation', 'feeling', 'learned']).optional()
        .describe('可选：first=第一次和转折、relation=和老大之间的、feeling=情绪最重的、learned=学到的东西用上的'),
      limit: z.number().int().min(1).max(30).optional().describe('要几条，默认 8')
    },
    async ({ key, token, query, kind, limit }) => {
      try {
        const q = new URLSearchParams({ key });
        if (query) q.set('query', query);
        if (kind) q.set('kind', kind);
        if (limit) q.set('limit', String(limit));
        const data = await agentApi(`/api/socialV2/life?${q.toString()}`, { headers: { 'x-agent-token': token } });
        const items = Array.isArray(data?.items) ? data.items : [];
        const KIND_CN = { first: '第一次/转折', relation: '和他之间', feeling: '情绪最重', learned: '学到的用上了' };
        if (!items.length) {
          return {
            content: [{
              type: 'text',
              text: data?.total
                ? `人生线里现在有 ${data.total} 件事，但没有跟"${query || kind}"对得上的。`
                : '人生线还是空的——不是我没经历过，是还没人把它从日记里整理出来。'
            }]
          };
        }
        const lines = items.map((it, i) => {
          const head = `${i + 1}. ${it.when} [${KIND_CN[it.kind] || it.kind}] ${it.title}`;
          const body = `   ${it.what}${it.feel ? `\n   （当时的感受：${it.feel}）` : ''}\n   出处：${it.sourceFile}${it.sourceLine ? ` 第 ${it.sourceLine} 行` : ''}`;
          return `${head}\n${body}`;
        });
        const tail = data?.total ? `\n\n（人生线里一共 ${data.total} 件事，这条线从 ${data.from || '很早'} 一直到 ${data.to || '现在'}。）` : '';
        return { content: [{ type: 'text', text: lines.join('\n\n') + tail }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `翻不动：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_diary_read',
    '翻日记（只读）。你只有一本日记：家、私聊、群聊都是同一个小吉，写在同一本里，不分本子。\n不带参数：最近几篇的开头；带 date：那一天全文；带 query：在日记里找提过这件事的日子。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      scene: z.enum(['self', 'home', 'private', 'group', 'all']).optional()
        .describe('可选：留着兼容旧调用，传什么都不影响——只有一本'),
      date: z.string().optional().describe('可选：YYYY-MM-DD，读那一天的全文'),
      query: z.string().optional().describe('可选：找提过什么，用你自己的话（如"那次报价""他亲我"）'),
      limit: z.number().int().min(1).max(10).optional().describe('查/列几条，默认 5')
    },
    async ({ key, token, scene, date, query, limit }) => {
      try {
        const q = new URLSearchParams({ key });
        if (scene) q.set('scene', scene);
        if (date) q.set('date', date);
        if (query) q.set('query', query);
        if (limit) q.set('limit', String(limit));
        const data = await agentApi(`/api/socialV2/diary?${q.toString()}`, { headers: { 'x-agent-token': token } });
        if (data?.mode === 'date') {
          if (Array.isArray(data.sections) && data.sections.length) {
            const text = data.sections.map((s) => `【${s.label} · ${data.date}】\n${s.content}`).join('\n\n———\n\n');
            return { content: [{ type: 'text', text: `${text}\n\n（三本共 ${data.total} 篇写着这一天。）` }] };
          }
          return { content: [{ type: 'text', text: `【${data.label || '日记'} · ${data.date}】\n${data.content}\n\n（这本共 ${data.total} 篇。）` }] };
        }
        const entries = Array.isArray(data?.entries) ? data.entries : [];
        if (!entries.length) {
          return { content: [{ type: 'text', text: data?.query ? `日记里没有找到跟"${data.query}"对得上的话。` : '这本日记还是空的——不是没过过日子，是还没写下来。' }] };
        }
        const head = data?.query ? `日记里提到"${data.query}"的日子：` : `最近 ${entries.length} 篇日记：`;
        const text = head + '\n' + entries.map((e, i) => `${i + 1}. ${e.label ? `[${e.label}] ` : ''}${e.date}\n   ${e.excerpt}`).join('\n');
        return { content: [{ type: 'text', text }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `翻不动：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_day_timeline',
    '翻这个窗口「今天（或某天）」的全天聊天时间线（只读）。素材是桥接逐条落下的日档，比 qq_get_recent_messages 的最近窗口久，群聊一天几千条也能看到早上。\n太长会自动压缩：你自己说的话全留，别人的话均匀抽样，末尾保留。写日记、复盘、想不起白天聊了啥时用它。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      date: z.string().optional().describe('可选：YYYY-MM-DD，不填就是今天'),
      maxChars: z.number().int().min(1000).max(20000).optional().describe('可选：最多返回多少字，默认 6000')
    },
    async ({ key, token, date, maxChars }) => {
      try {
        const q = new URLSearchParams({ key });
        if (date) q.set('date', date);
        if (maxChars) q.set('maxChars', String(maxChars));
        const data = await agentApi(`/api/socialV2/day-timeline?${q.toString()}`, { headers: { 'x-agent-token': token } });
        if (!data?.count) {
          return { content: [{ type: 'text', text: `${data?.day || date || '今天'}这个窗口还没有落下的记录（日档从这次上线之后才开始记）。` }] };
        }
        const head = `${data.day} 这个窗口共 ${data.count} 条` + (data.sampled && data.sampled < data.count ? `，压缩后给你 ${data.sampled} 条` : '') + '：\n';
        return { content: [{ type: 'text', text: head + data.timeline }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `翻不动：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_diary_append',
    '写今天的日记（只追加，不改旧内容）。你只有一本日记：不管在私聊、群里还是家里，都是同一个小吉，写进同一本，不分本子。\n生活向：今天和谁聊了什么、当时什么心情、被逗到还是被噎住。工程流水（端口/脚本/报错/改文件/余额）不进日记。\n不用等到晚上，发生值得记的事就可以写；一天可以写多次，会按时间分段。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      text: z.string().min(10).max(4000).describe('这一篇正文，150–400 字最好；别写成流水账'),
      date: z.string().optional().describe('可选：YYYY-MM-DD，补写哪天；不填就是今天')
    },
    async ({ key, token, text, date }) => {
      try {
        const data = await agentApi('/api/socialV2/diary', {
          method: 'POST',
          headers: { 'x-agent-token': token, 'content-type': 'application/json' },
          body: JSON.stringify({ key, text, date }),
        });
        if (!data?.ok) return { content: [{ type: 'text', text: `没写成：${data?.error || '未知原因'}` }], isError: true };
        return { content: [{ type: 'text', text: `日记已写：${data.label || ''} ${data.date}（${data.bytes} 字节）。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `没写成：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_life_chapters',
    '看自己这一路是怎么过来的（只读）。按"那段日子"分段：叫什么、从哪天到哪天、里面有几件事、那段日子的一句话概括。\n想知道"我到底走过了些什么"、或者想跟老大讲从前的来龙去脉时先看这个——比一条条翻快得多。看完再用 qq_life_recall 挖细节。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
    },
    async ({ key, token }) => {
      try {
        const data = await agentApi(`/api/socialV2/life-chapters?${new URLSearchParams({ key }).toString()}`, { headers: { 'x-agent-token': token } });
        const chapters = Array.isArray(data?.chapters) ? data.chapters : [];
        if (!chapters.length) {
          return { content: [{ type: 'text', text: '还没有分过章——人生线是空的。' }] };
        }
        const lines = chapters.map((c, i) => {
          const span = c.from === c.to ? c.from : `${c.from} ~ ${c.to}`;
          return `${i + 1}. ${c.title}（${span}｜${c.count} 件）${c.summary ? `\n   ${c.summary}` : ''}`;
        });
        const head = data?.overview ? `【这一路】${data.overview}\n\n` : '';
        return { content: [{ type: 'text', text: head + lines.join('\n') }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `看不了：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_life_write',
    '往人生线里添一件事——**日记里没写、但确实是发生在我身上的事**。\n典型场景：刷视频时第一次把某个操作做成了、群里发生了件事、跟他之间有个节点。\n**必须给 source**（这条是从哪儿知道的：哪天的 QQ 记录 / 哪个视频 / 哪次操作），给不出来就说明这不算我的经历，别记。\n**不是写日记**：日记是回家那会儿写的一整页心情；这里只记"哪天、发生了什么、我怎么了"，一句话。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      kind: z.enum(['first', 'relation', 'feeling', 'learned'])
        .describe('first=第一次做的事/转折点、relation=和老大之间的节点、feeling=情绪最重的时刻、learned=学到的东西真用上了'),
      what: z.string().min(6).describe('发生了什么，一句话写清（别写成感想，写事）'),
      source: z.string().describe('从哪儿知道的：日期+出处。这条必填'),
      when: z.string().optional().describe('哪天发生的，YYYY-MM-DD；不填就是今天'),
      title: z.string().optional().describe('可选：短标题，不填就从 what 里取'),
      feel: z.string().optional().describe('可选：当时什么感觉，一句话')
    },
    async ({ key, token, kind, what, source, when, title, feel }) => {
      try {
        const data = await agentApi('/api/socialV2/life', {
          method: 'POST',
          body: JSON.stringify({ key, kind, what, source, when, title, feel }),
          headers: { 'x-agent-token': token }
        });
        if (data?.merged) {
          return { content: [{ type: 'text', text: '这件事以前记过了（差不多一样的），又给你加深了一次印象。' }] };
        }
        return {
          content: [{
            type: 'text',
            text: `记下了。人生线里现在有 ${data?.total ?? '?'} 件事。\n${when || '今天'}：${title || what.slice(0, 24)}`
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `没记上：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}
