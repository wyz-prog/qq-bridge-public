#!/usr/bin/env node

/**
 * 资料库管理工具
 *
 * 用法：
 *   node scripts/knowledge-base-manager.mjs list
 *   node scripts/knowledge-base-manager.mjs search <关键词>
 *   node scripts/knowledge-base-manager.mjs pre-task <领域> [关键词...]
 *   node scripts/knowledge-base-manager.mjs post-task <领域> <标题> <描述> [关键词...]
 *   node scripts/knowledge-base-manager.mjs show <案例id>
 *
 * 目录约定（相对 /srv/qq-bridge）：
 *   knowledge-base/index.json   案例索引
 *   knowledge-base/_template.md 案例模板
 *   cases/<case_id>.md          案例正文
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

class KnowledgeBaseManager {
  constructor(rootDir) {
    this.kbDir = rootDir || process.cwd();
    this.indexFile = path.join(this.kbDir, 'knowledge-base', 'index.json');
    this.templateFile = path.join(this.kbDir, 'knowledge-base', '_template.md');
    // 正文真实落在 knowledge-base/cases/，而索引里的 file 字段写的是 "cases/xxx.md"
    // 两代写法并存，统一由 casePath() 解析，别再让 show/search 读空（2026-11-05 修）
    this.casesDir = path.join(this.kbDir, 'knowledge-base', 'cases');
    this.ensureDirectories();
  }

  /** 索引 file 字段 → 真实绝对路径（兼容 "cases/x.md" 与 "x.md"） */
  casePath(file) {
    const rel = String(file || '').replace(/^cases[\\/]/, '');
    return path.join(this.casesDir, rel);
  }

  ensureDirectories() {
    for (const dir of [path.dirname(this.indexFile), this.casesDir]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
  }

  getIndex() {
    try {
      if (fs.existsSync(this.indexFile)) {
        const raw = fs.readFileSync(this.indexFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed.cases)) parsed.cases = [];
        return parsed;
      }
    } catch (err) {
      console.error(`[警告] 索引文件解析失败，将重建：${err.message}`);
    }
    return { version: '1.0.0', updatedAt: new Date().toISOString(), cases: [] };
  }

  saveIndex(index) {
    try {
      index.updatedAt = new Date().toISOString();
      fs.writeFileSync(this.indexFile, JSON.stringify(index, null, 2), 'utf8');
      return true;
    } catch (err) {
      console.error(`[错误] 保存索引失败：${err.message}`);
      return false;
    }
  }

  getTemplate() {
    try {
      if (fs.existsSync(this.templateFile)) {
        return fs.readFileSync(this.templateFile, 'utf8');
      }
    } catch (err) {
      console.error(`[警告] 模板读取失败，使用内置模板：${err.message}`);
    }
    return [
      '# 案例标题',
      '',
      '## 领域',
      '',
      '## 现象描述',
      '',
      '## 根因分析',
      '',
      '## 解决方案',
      '',
      '## 验证方法',
      '',
      '## 经验总结',
      '',
      '## 相关链接',
      ''
    ].join('\n');
  }

  /** 标签规范化：接受数组或"逗号分隔的单字符串"，永远返回去重数组 */
  normalizeTags(keywords) {
    if (!keywords) return [];
    const list = Array.isArray(keywords) ? keywords : [keywords];
    const out = [];
    for (const item of list) {
      String(item)
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((s) => out.push(s));
    }
    return [...new Set(out)];
  }

  tagsToText(caseItem) {
    const t = caseItem.tags;
    return Array.isArray(t) ? t.join(', ') : String(t || '');
  }

  /** 任务前：按领域 + 关键词检索相关案例，打印摘要与正文 */
  async preTaskSearch(domain, keywords = []) {
    const tagList = this.normalizeTags(keywords);
    console.log('\n[任务前] 检索历史案例');
    console.log(`  领域: ${domain || '(不限)'}`);
    console.log(`  关键词: ${tagList.join(', ') || '(不限)'}`);

    const index = this.getIndex();
    const hits = index.cases.filter((c) => {
      if (c.status && c.status !== 'active') return false;
      if (domain && c.domain !== domain) return false;
      if (tagList.length === 0) return true;
      const haystack = `${c.title} ${this.tagsToText(c)} ${c.description || ''}`.toLowerCase();
      return tagList.some((k) => haystack.includes(k.toLowerCase()));
    });

    console.log(`\n命中 ${hits.length} 条\n${'='.repeat(56)}`);
    if (hits.length === 0) {
      console.log('（无历史案例，本次任务结束后建议用 post-task 沉淀一条）');
      return hits;
    }

    hits.forEach((c, i) => {
      console.log(`\n${i + 1}. ${c.title}  [${c.domain}]`);
      console.log(`   标签: ${this.tagsToText(c)}`);
      console.log(`   日期: ${c.date}    状态: ${c.status}`);
      console.log(`   摘要: ${c.description || '-'}`);
      console.log(`   文件: ${c.file}`);
    });

    console.log(`\n${'='.repeat(56)}`);
    console.log('案例正文：');
    for (const c of hits) {
      const file = this.casePath(c.file);
      if (!fs.existsSync(file)) {
        console.log(`\n--- ${c.title} ---\n[缺失] 正文文件不存在: ${file}`);
        continue;
      }
      console.log(`\n--- ${c.title} (${c.id}) ---`);
      console.log(fs.readFileSync(file, 'utf8').trim());
    }
    return hits;
  }

  /** 任务后：存在同领域同名案例则追加"更新记录"，否则新建 */
  async postTaskUpdate(domain, title, description, keywords = []) {
    const index = this.getIndex();
    const existing = index.cases.find((c) => c.title === title && c.domain === domain);

    if (existing) {
      console.log(`\n[任务后] 命中已有案例：${existing.title} (${existing.id})，追加更新记录`);
      return this.appendToCase(existing.id, description, keywords);
    }
    console.log('\n[任务后] 新建案例');
    return this.createCase(domain, title, description, keywords);
  }

  async createCase(domain, title, description, keywords = []) {
    const index = this.getIndex();
    const tagList = this.normalizeTags(keywords);

    // 锚点：只认 `path::symbol` 形态（2026-12-15，T-002）。
    // 为什么不在模板里就把「文件路径」当锚点：文件级锚点只能做存在性检查 ——
    // 文件还在就永远绿，函数早重写过了也查不出来。宁可空着，也别塞个假锚点。
    const anchorList = keywords
      .map((k) => String(k).trim())
      .filter((k) => /^\S+\.\w+::[A-Za-z_$][\w$.]*$/.test(k));

    const caseId = `case_${Date.now()}`;
    const fileName = `${caseId}.md`;
    const filePath = path.join(this.casesDir, fileName);

    const content = [
      `# ${title}`,
      '',
      '## 领域',
      domain || '未分类',
      '',
      '## 现象描述',
      description || '待补充',
      '',
      '## 根因分析',
      '待补充',
      '',
      '## 解决方案',
      '待补充',
      '',
      '## 验证方法',
      '待补充',
      '',
      '## 锚点',
      ...(anchorList.length ? anchorList.map((a) => `- ${a}`) : ['- 待补充：写 `文件::函数名`（如 `src/bridge.js::sendMessagesV2`）。只写文件名等于没写——代码重写后查不出来']),
      '',
      '## 经验总结',
      '待补充',
      '',
      '## 相关链接',
      '- 待补充',
      '',
      '## 更新记录',
      `- ${new Date().toISOString().slice(0, 10)} 建档：${description || '(空)'}`,
      ''
    ].join('\n');

    fs.writeFileSync(filePath, content, 'utf8');

    const record = {
      id: caseId,
      title,
      domain: domain || '未分类',
      tags: tagList,
      description: description || '',
      date: new Date().toISOString().slice(0, 10),
      status: 'active',
      file: 'cases/' + fileName
    };
    if (anchorList.length) record.anchors = anchorList;
    index.cases.push(record);
    this.saveIndex(index);

    console.log(`  已创建: cases/${fileName}`);
    console.log(`  标签: ${tagList.join(', ') || '(无)'}`);
    console.log(`  锚点: ${anchorList.join(', ') || '(无 —— 正文锚点段已留提示，补「文件::函数」才能做符号级过期检测)'}`);
    return record;
  }

  async appendToCase(caseId, newContent, keywords = []) {
    const index = this.getIndex();
    const pos = index.cases.findIndex((c) => c.id === caseId);
    if (pos === -1) {
      console.error(`[错误] 未找到案例: ${caseId}`);
      return false;
    }

    const record = index.cases[pos];
    const filePath = this.casePath(record.file);
    if (!fs.existsSync(filePath)) {
      console.error(`[错误] 正文文件缺失: ${filePath}`);
      return false;
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const block = `\n### ${stamp} 更新\n${newContent}\n`;
    const body = fs.readFileSync(filePath, 'utf8');

    fs.writeFileSync(filePath, body.trimEnd() + '\n' + block, 'utf8');

    const merged = this.normalizeTags([...(record.tags || []), ...(keywords || [])]);
    index.cases[pos].tags = merged;
    index.cases[pos].date = stamp;
    this.saveIndex(index);

    console.log(`  已追加更新: ${record.file}`);
    return true;
  }

  listCases() {
    const index = this.getIndex();
    console.log(`\n知识库案例列表（共 ${index.cases.length} 条）`);
    console.log('='.repeat(56));
    if (index.cases.length === 0) {
      console.log('（空，使用 post-task 创建第一条）');
      return [];
    }
    index.cases.forEach((c, i) => {
      console.log(`\n${i + 1}. ${c.title}`);
      console.log(`   领域: ${c.domain}`);
      console.log(`   标签: ${this.tagsToText(c) || '(无)'}`);
      console.log(`   日期: ${c.date}    状态: ${c.status}`);
      console.log(`   文件: ${c.file}`);
    });
    return index.cases;
  }

  searchCases(query) {
    const index = this.getIndex();
    const q = String(query || '').toLowerCase();
    // 先匹配标题/标签/领域，再下沉到正文 —— 只搜元数据会漏掉「正文里才有的关键词」
    const hits = [];
    for (const c of index.cases) {
      const meta = `${c.title} ${c.description || ''} ${this.tagsToText(c)} ${c.domain || ''}`.toLowerCase();
      let where = meta.includes(q) ? 'meta' : '';
      let snippet = '';
      if (!where) {
        try {
          const body = fs.readFileSync(this.casePath(c.file), 'utf8');
          const i = body.toLowerCase().indexOf(q);
          if (i >= 0) {
            where = 'body';
            snippet = body.slice(Math.max(0, i - 30), i + 70).replace(/\s+/g, ' ').trim();
          }
        } catch {
          /* 正文缺失不算错，只是搜不到 */
        }
      }
      if (where) hits.push(Object.assign({}, c, { _where: where, _snippet: snippet }));
    }

    console.log(`\n搜索 "${query}"：命中 ${hits.length} 条`);
    console.log('='.repeat(56));
    hits.forEach((c, i) => {
      console.log(`\n${i + 1}. ${c.title}  [${c.domain}]`);
      console.log(`   标签: ${this.tagsToText(c) || '(无)'}`);
      if (c._where === 'body') console.log(`   正文命中: …${c._snippet}…`);
      else console.log(`   摘要: ${c.description || '-'}`);
    });
    return hits;
  }

  showCase(caseId) {
    const index = this.getIndex();
    const record = index.cases.find((c) => c.id === caseId) ||
      index.cases.find((c) => c.file === caseId) ||
      index.cases.find((c) => c.file === `${caseId}.md`);
    if (!record) {
      console.error(`[错误] 未找到案例: ${caseId}`);
      return null;
    }
    const filePath = this.casePath(record.file);
    console.log(`\n--- ${record.title} (${record.id}) ---`);
    console.log(fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').trim() : '[缺失] 正文文件不存在');
    return record;
  }
}

function printUsage() {
  console.log(`资料库管理工具

用法:
  node scripts/knowledge-base-manager.mjs list
  node scripts/knowledge-base-manager.mjs search <关键词>
  node scripts/knowledge-base-manager.mjs show <案例id>
  node scripts/knowledge-base-manager.mjs pre-task <领域> [关键词...]
  node scripts/knowledge-base-manager.mjs post-task <领域> <标题> <描述> [关键词...]`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const manager = new KnowledgeBaseManager();

  switch (command) {
    case 'list':
      manager.listCases();
      break;
    case 'search':
      if (!rest[0]) return console.error('[错误] 请提供搜索关键词');
      manager.searchCases(rest[0]);
      break;
    case 'show':
      if (!rest[0]) return console.error('[错误] 请提供案例 id');
      manager.showCase(rest[0]);
      break;
    case 'pre-task':
      await manager.preTaskSearch(rest[0] || '', rest.slice(1));
      break;
    case 'post-task': {
      const [domain, title, description, ...kw] = rest;
      if (!title) return console.error('[错误] 至少需要 领域 和 标题');
      await manager.postTaskUpdate(domain, title, description || '', kw);
      break;
    }
    default:
      printUsage();
  }
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main().catch((err) => {
    console.error('[致命错误]', err.message);
    process.exitCode = 1;
  });
}

export default KnowledgeBaseManager;
