#!/usr/bin/env node

/**
 * 资料库管理工具
 * 功能：
 * 1. 任务前：读取相关案例，提供经验参考
 * 2. 任务后：补充/修改案例，更新索引
 * 3. 案例管理：创建、修改、查询、归档
 */

const fs = require('fs');
const path = require('path');

class KnowledgeBaseManager {
  constructor() {
    this.kbDir = process.cwd();
    this.indexFile = path.join(this.kbDir, 'knowledge-base', 'index.json');
    this.templateFile = path.join(this.kbDir, 'knowledge-base', '_template.md');
    this.casesDir = path.join(this.kbDir, 'cases');
    
    // 确保目录存在
    this.ensureDirectories();
  }

  ensureDirectories() {
    const dirs = [
      path.dirname(this.indexFile),
      this.casesDir
    ];
    
    dirs.forEach(dir => {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    });
  }

  // 初始化或读取索引文件
  getIndex() {
    try {
      if (fs.existsSync(this.indexFile)) {
        const content = fs.readFileSync(this.indexFile, 'utf8');
        return JSON.parse(content);
      }
    } catch (error) {
      console.error('读取索引文件失败:', error.message);
    }
    
    // 返回默认结构
    return {
      version: '1.0.0',
      updatedAt: new Date().toISOString(),
      cases: []
    };
  }

  // 保存索引文件
  saveIndex(index) {
    try {
      index.updatedAt = new Date().toISOString();
      fs.writeFileSync(this.indexFile, JSON.stringify(index, null, 2));
      return true;
    } catch (error) {
      console.error('保存索引文件失败:', error.message);
      return false;
    }
  }

  // 获取案例模板
  getTemplate() {
    try {
      if (fs.existsSync(this.templateFile)) {
        return fs.readFileSync(this.templateFile, 'utf8');
      }
    } catch (error) {
      console.error('读取模板文件失败:', error.message);
    }
    
    // 返回默认模板
    return `# 案例标题

## 现象描述
描述遇到的问题或现象

## 根因分析
分析问题的根本原因

## 解决方案
描述采取的解决方案

## 验证方法
说明如何验证解决方案的有效性

## 经验总结
总结经验教训和最佳实践

## 相关链接
- 相关文档链接
- 参考资料
`;
  }

  // 任务前搜索相关案例
  async preTaskSearch(domain, keywords = []) {
    console.log(`\n🔍 任务前搜索相关案例...`);
    
    const index = this.getIndex();
    const relevantCases = [];
    
    for (const caseItem of index.cases) {
      // 检查领域匹配
      if (domain && caseItem.domain !== domain) continue;
      
      // 检查关键词匹配
      let keywordMatch = true;
      if (keywords.length > 0) {
        const tagsText = Array.isArray(caseItem.tags) ? caseItem.tags.join(' ') : String(caseItem.tags || '');
        const searchText = `${caseItem.title} ${tagsText} ${caseItem.description || ''}`.toLowerCase();
        keywordMatch = keywords.some(keyword => 
          searchText.includes(keyword.toLowerCase())
        );
      }
      
      if (keywordMatch) {
        relevantCases.push(caseItem);
      }
    }
    
    console.log(`✅ 找到 ${relevantCases.length} 个相关案例`);
    
    if (relevantCases.length > 0) {
      console.log('\n📋 相关案例列表:');
      relevantCases.forEach((caseItem, index) => {
        const tagsText = Array.isArray(caseItem.tags) ? caseItem.tags.join(', ') : caseItem.tags;
        console.log(`\n${index + 1}. ${caseItem.title} (${caseItem.domain})`);
        console.log(`   标签: ${tagsText}`);
        console.log(`   日期: ${caseItem.date}`);
        console.log(`   状态: ${caseItem.status}`);
      });
      
      // 显示案例详情
      await this.showCaseDetails(relevantCases);
    }
    
    return relevantCases;
  }

  // 显示案例详情
  async showCaseDetails(cases) {
    for (const caseItem of cases) {
      const caseFile = path.join(this.casesDir, caseItem.file);
      if (fs.existsSync(caseFile)) {
        console.log(`\n📄 案例详情: ${caseItem.title}`);
        console.log('-'.repeat(50));
        const content = fs.readFileSync(caseFile, 'utf8');
        console.log(content);
        console.log('-'.repeat(50));
      }
    }
  }

  // 任务后更新案例
  async postTaskUpdate(domain, title, description, keywords = []) {
    console.log(`\n📝 任务后更新案例...`);
    
    const index = this.getIndex();
    
    // 检查是否已存在类似案例
    const existingCase = index.cases.find(c => 
      c.title === title && c.domain === domain
    );
    
    if (existingCase) {
      console.log(`⚠️ 发现已有案例: ${existingCase.title}`);
      console.log('选择操作:');
      console.log('1. 更新现有案例');
      console.log('2. 创建新案例');
      console.log('3. 取消');
      
      // 这里简化处理，直接更新
      await this.updateCase(existingCase.id, description, keywords);
      console.log('✅ 案例已更新');
    } else {
      // 创建新案例
      await this.createCase(domain, title, description, keywords);
      console.log('✅ 新案例已创建');
    }
  }

  // 规范化标签：支持传入数组、单个含逗号的字符串
  normalizeTags(keywords) {
    if (!keywords) return [];
    const list = Array.isArray(keywords) ? keywords : [keywords];
    const out = [];
    for (const item of list) {
      String(item)
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean)
        .forEach(s => out.push(s));
    }
    return [...new Set(out)];
  }

  // 创建新案例
  async createCase(domain, title, description, keywords = []) {
    const index = this.getIndex();
    
    const tagList = this.normalizeTags(keywords);
    const caseId = `case_${Date.now()}`;
    const caseFileName = `${caseId}.md`;
    const caseFile = path.join(this.casesDir, caseFileName);
    
    const template = this.getTemplate();
    let caseContent = template;
    
    // 精确替换标题
    caseContent = caseContent.replace(/^# 案例标题$/m, `# ${title}`);
    
    // 精确替换现象描述
    const descriptionMatch = caseContent.match(/^## 现象描述$\n.*$/m);
    if (descriptionMatch) {
      caseContent = caseContent.replace(descriptionMatch[0], `## 现象描述\n${description}`);
    }
    
    // 其他部分保持原样，等待后续补充
    caseContent = caseContent.replace(/^## 根因分析$\n.*$/m, '## 根因分析\n待补充');
    caseContent = caseContent.replace(/^## 解决方案$\n.*$/m, '## 解决方案\n待补充');
    caseContent = caseContent.replace(/^## 验证方法$\n.*$/m, '## 验证方法\n待补充');
    caseContent = caseContent.replace(/^## 经验总结$\n.*$/m, '## 经验总结\n待补充');
    
    // 保存案例文件
    fs.writeFileSync(caseFile, caseContent);
    
    // 更新索引
    const newCase = {
      id: caseId,
      title: title,
      domain: domain,
      tags: tagList,
      description: description,
      date: new Date().toISOString().split('T')[0],
      status: 'active',
      file: caseFileName
    };
    
    index.cases.push(newCase);
    this.saveIndex(index);
    
    console.log(`📄 案例已创建: ${caseFile}`);
    return newCase;
  }

  // 更新案例
  async updateCase(caseId, newContent, keywords = []) {
    const index = this.getIndex();
    const caseIndex = index.cases.findIndex(c => c.id === caseId);
    
    if (caseIndex === -1) {
      console.error('❌ 未找到案例');
      return false;
    }
    
    const caseItem = index.cases[caseIndex];
    const caseFile = path.join(this.casesDir, caseItem.file);
    
    if (fs.existsSync(caseFile)) {
      const currentContent = fs.readFileSync(caseFile, 'utf8');
      
      // 更新内容（这里简化处理，实际应该更细致）
      const updatedContent = currentContent + '\n\n## 更新内容\n' + newContent;
      
      fs.writeFileSync(caseFile, updatedContent);
      
      // 更新索引
      index.cases[caseIndex].tags = [...new Set([...caseItem.tags, ...keywords])];
      this.saveIndex(index);
      
      console.log(`✅ 案例已更新: ${caseItem.title}`);
      return true;
    }
    
    return false;
  }

  // 列出所有案例
  listCases() {
    const index = this.getIndex();
    console.log(`\n📋 知识库案例列表 (共 ${index.cases.length} 个)`);
    console.log('='.repeat(60));
    
    index.cases.forEach((caseItem, index) => {
      console.log(`\n${index + 1}. ${caseItem.title}`);
      console.log(`   领域: ${caseItem.domain}`);
      console.log(`   标签: ${Array.isArray(caseItem.tags) ? caseItem.tags.join(', ') : caseItem.tags}`);
      console.log(`   日期: ${caseItem.date}`);
      console.log(`   状态: ${caseItem.status}`);
      console.log(`   文件: ${caseItem.file}`);
    });
    
    return index.cases;
  }

  // 搜索案例
  searchCases(query) {
    const index = this.getIndex();
    const results = [];
    
    const lowerQuery = query.toLowerCase();
    
    index.cases.forEach(caseItem => {
      const tagsText = Array.isArray(caseItem.tags) ? caseItem.tags.join(' ') : String(caseItem.tags || '');
      const searchText = `${caseItem.title} ${caseItem.description || ''} ${tagsText}`.toLowerCase();
      
      if (searchText.includes(lowerQuery)) {
        results.push(caseItem);
      }
    });
    
    console.log(`\n🔍 搜索结果: "${query}" (找到 ${results.length} 个案例)`);
    console.log('='.repeat(60));
    
    results.forEach((caseItem, index) => {
      const tagsText = Array.isArray(caseItem.tags) ? caseItem.tags.join(', ') : caseItem.tags;
      console.log(`\n${index + 1}. ${caseItem.title}`);
      console.log(`   领域: ${caseItem.domain}`);
      console.log(`   标签: ${tagsText}`);
      console.log(`   日期: ${caseItem.date}`);
    });
    
    return results;
  }
}

// 主函数
async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  
  const manager = new KnowledgeBaseManager();
  
  switch (command) {
    case 'list':
      manager.listCases();
      break;
      
    case 'search':
      if (args[1]) {
        manager.searchCases(args[1]);
      } else {
        console.error('请提供搜索关键词');
      }
      break;
      
    case 'pre-task':
      const domain = args[1];
      const keywords = args.slice(2);
      await manager.preTaskSearch(domain, keywords);
      break;
      
    case 'post-task':
      const postDomain = args[1];
      const title = args[2];
      const description = args[3] || '';
      const postKeywords = args.slice(4);
      await manager.postTaskUpdate(postDomain, title, description, postKeywords);
      break;
      
    default:
      console.log('用法:');
      console.log('  node scripts/knowledge-base-manager.cjs list');
      console.log('  node scripts/knowledge-base-manager.cjs search <关键词>');
      console.log('  node scripts/knowledge-base-manager.cjs pre-task <领域> [关键词...]');
      console.log('  node scripts/knowledge-base-manager.cjs post-task <领域> <标题> <描述> [关键词...]');
      break;
  }
}

// 如果直接运行此脚本
if (require.main === module) {
  main().catch(console.error);
}

module.exports = KnowledgeBaseManager;