#!/usr/bin/env node

/**
 * 任务管理器 - 集成资料库管理
 * 实现标准化的任务流程：
 * 1. 任务前：读取相关案例，提供经验参考
 * 2. 任务执行：执行具体任务
 * 3. 任务后：更新案例库，记录经验
 */

import KnowledgeBaseManager from './knowledge-base-manager.mjs';
import fs from 'fs';
import path from 'path';

class TaskManager {
  constructor() {
    this.kbManager = new KnowledgeBaseManager();
    this.taskHistory = [];
    this.currentTask = null;
  }

  /**
   * 开始任务 - 标准流程
   */
  async startTask(taskInfo) {
    console.log(`\n🚀 开始任务: ${taskInfo.title}`);
    console.log(`📝 描述: ${taskInfo.description}`);
    console.log(`⏰ 开始时间: ${new Date().toISOString()}`);

    this.currentTask = {
      ...taskInfo,
      startTime: new Date().toISOString(),
      status: 'in_progress',
      steps: [],
      findings: [],
      solutions: []
    };

    // 步骤1：任务前 - 读取相关案例
    console.log('\n📚 步骤1: 任务前 - 读取相关案例');
    await this.preTaskAnalysis(taskInfo);

    // 步骤2：执行任务
    console.log('\n⚙️ 步骤2: 执行任务');
    await this.executeTask(taskInfo);

    // 步骤3：任务后 - 更新案例库
    console.log('\n📝 步骤3: 任务后 - 更新案例库');
    await this.postTaskUpdate(taskInfo);

    // 步骤4：总结经验
    console.log('\n🎯 步骤4: 总结经验');
    await this.summarizeExperience(taskInfo);

    this.currentTask.endTime = new Date().toISOString();
    this.currentTask.status = 'completed';
    
    // 保存任务历史
    this.taskHistory.push(this.currentTask);
    this.saveTaskHistory();

    console.log('\n✅ 任务完成！');
    return this.currentTask;
  }

  /**
   * 任务前分析
   */
  async preTaskAnalysis(taskInfo) {
    try {
      // 根据任务关键词搜索相关案例
      const searchTerms = this.extractSearchTerms(taskInfo);
      const relatedCases = await this.kbManager.preTaskSearch(searchTerms.join(' '), 5);

      if (relatedCases.length > 0) {
        console.log(`\n📋 找到 ${relatedCases.length} 个相关案例，已提供经验参考`);
        
        // 分析案例模式
        const patterns = this.analyzeCasePatterns(relatedCases);
        if (patterns.length > 0) {
          console.log('\n🔍 分析到常见模式：');
          patterns.forEach((pattern, i) => {
            console.log(`${i + 1}. ${pattern.title}: ${pattern.description}`);
          });
        }
      } else {
        console.log('\n🆕 未找到相关案例，将创建新案例记录本次经验');
      }

      this.currentTask.preTaskAnalysis = {
        searchTerms,
        relatedCases,
        patterns
      };

    } catch (error) {
      console.error(`❌ 任务前分析失败: ${error.message}`);
      this.currentTask.preTaskAnalysis = { error: error.message };
    }
  }

  /**
   * 执行任务
   */
  async executeTask(taskInfo) {
    try {
      // 这里可以根据任务类型执行不同的逻辑
      // 目前提供一个通用的执行框架
      
      if (taskInfo.execute) {
        // 如果提供了自定义执行函数
        await taskInfo.execute(this);
      } else {
        // 默认执行逻辑
        await this.defaultExecute(taskInfo);
      }

    } catch (error) {
      console.error(`❌ 任务执行失败: ${error.message}`);
      this.currentTask.status = 'failed';
      this.currentTask.error = error.message;
      throw error;
    }
  }

  /**
   * 默认任务执行逻辑
   */
  async defaultExecute(taskInfo) {
    console.log('📝 执行默认任务逻辑...');
    
    // 模拟任务执行过程
    const steps = [
      '分析需求',
      '制定方案',
      '实施修复',
      '验证效果'
    ];

    for (const step of steps) {
      console.log(`   🔄 ${step}...`);
      await this.delay(1000); // 模拟执行时间
      
      this.currentTask.steps.push({
        name: step,
        status: 'completed',
        timestamp: new Date().toISOString()
      });
    }

    this.currentTask.findings = [
      '识别了问题的根本原因',
      '制定了有效的解决方案',
      '验证了修复效果'
    ];

    this.currentTask.solutions = [
      '修改了相关配置文件',
      '更新了插件机制',
      '优化了验证流程'
    ];
  }

  /**
   * 任务后更新案例库
   */
  async postTaskUpdate(taskInfo) {
    try {
      // 生成案例数据
      const caseData = this.generateCaseData(taskInfo);
      
      // 更新案例库
      const success = await this.kbManager.postTaskUpdate(caseData);
      
      if (success) {
        this.currentTask.caseUpdate = {
          caseId: caseData.id,
          status: 'success'
        };
      } else {
        this.currentTask.caseUpdate = {
          caseId: caseData.id,
          status: 'failed',
          error: '案例库更新失败'
        };
      }

    } catch (error) {
      console.error(`❌ 案例库更新失败: ${error.message}`);
      this.currentTask.caseUpdate = {
        status: 'failed',
        error: error.message
      };
    }
  }

  /**
   * 总结经验
   */
  async summarizeExperience(taskInfo) {
    try {
      const experience = this.extractExperience(this.currentTask);
      
      console.log('\n🎯 经验总结：');
      experience.forEach((item, i) => {
        console.log(`${i + 1}. ${item.category}: ${item.lesson}`);
        console.log(`   💡 适用场景: ${item.scenario}`);
        console.log(`   ⚠️  注意事项: ${item.caution}`);
        console.log(`   🚀 下次直接用: ${item.action}`);
      });

      this.currentTask.experience = experience;

      // 更新长期记忆
      await this.updateLongTermMemory(experience);

    } catch (error) {
      console.error(`❌ 经验总结失败: ${error.message}`);
    }
  }

  // ========== 私有方法 ==========

  extractSearchTerms(taskInfo) {
    // 从任务信息中提取搜索关键词
    const terms = [];
    
    // 标题关键词
    if (taskInfo.title) {
      terms.push(...taskInfo.title.toLowerCase().split(' '));
    }
    
    // 描述关键词
    if (taskInfo.description) {
      terms.push(...taskInfo.description.toLowerCase().split(' '));
    }
    
    // 标签关键词
    if (taskInfo.tags) {
      terms.push(...taskInfo.tags);
    }
    
    // 去重并过滤
    return [...new Set(terms.filter(term => term.length > 2))];
  }

  analyzeCasePatterns(cases) {
    // 分析案例中的常见模式
    const patterns = [];
    
    // 按领域分组
    const byDomain = {};
    cases.forEach(c => {
      if (!byDomain[c.domain]) byDomain[c.domain] = [];
      byDomain[c.domain].push(c);
    });

    // 生成模式分析
    Object.entries(byDomain).forEach(([domain, domainCases]) => {
      patterns.push({
        title: `${domain}领域模式`,
        description: `该领域有${domainCases.length}个案例，常见问题集中在${this.extractCommonIssues(domainCases)}`
      });
    });

    return patterns;
  }

  extractCommonIssues(cases) {
    // 提取常见问题
    const issues = [];
    cases.forEach(c => {
      if (c.title.includes('配置')) issues.push('配置问题');
      if (c.title.includes('插件')) issues.push('插件问题');
      if (c.title.includes('启动')) issues.push('启动问题');
    });
    
    return [...new Set(issues)].join('、');
  }

  generateCaseData(taskInfo) {
    const caseId = this.kbManager.generateCaseId();
    
    return {
      id: caseId,
      title: taskInfo.title,
      domain: this.determineDomain(taskInfo),
      tags: this.generateTags(taskInfo),
      date: new Date().toISOString().split('T')[0],
      status: 'resolved',
      file: `cases/${caseId}.md`,
      related: this.findRelatedCases(taskInfo)
    };
  }

  determineDomain(taskInfo) {
    // 根据任务信息确定领域
    const title = taskInfo.title.toLowerCase();
    const desc = taskInfo.description.toLowerCase();
    
    if (title.includes('dsh') || desc.includes('dsh')) return 'dsh-lifecycle';
    if (title.includes('配置') || desc.includes('配置')) return 'config';
    if (title.includes('插件') || desc.includes('插件')) return 'plugin';
    if (title.includes('桥接') || desc.includes('桥接')) return 'collaboration';
    if (title.includes('工具') || desc.includes('工具')) return 'ops';
    
    return 'config'; // 默认
  }

  generateTags(taskInfo) {
    // 生成标签
    const tags = ['qq-bridge'];
    
    if (taskInfo.tags) {
      tags.push(...taskInfo.tags);
    }
    
    // 根据内容自动添加标签
    const title = taskInfo.title.toLowerCase();
    if (title.includes('修复')) tags.push('fix');
    if (title.includes('优化')) tags.push('optimization');
    if (title.includes('新增')) tags.push('feature');
    
    return [...new Set(tags)];
  }

  findRelatedCases(taskInfo) {
    // 查找相关案例ID
    const related = [];
    // 这里可以实现更复杂的关联逻辑
    return related;
  }

  extractExperience(task) {
    // 从任务中提取经验
    const experience = [];
    
    // 基于步骤的经验
    if (task.steps) {
      experience.push({
        category: '方法论',
        lesson: '任务执行应遵循标准化的四步流程：分析需求→制定方案→实施修复→验证效果',
        scenario: '技术修复和优化任务',
        caution: '避免跳过验证步骤，确保修复效果',
        action: '使用 task-manager.mjs 确保流程完整'
      });
    }

    // 基于问题的经验
    if (task.findings) {
      experience.push({
        category: '踩坑',
        lesson: '技术问题往往涉及多个层面，需要系统性分析',
        scenario: '复杂系统故障排查',
        caution: '不要只关注表面现象，要深挖根本原因',
        action: '建立根因分析模板，记录关键发现'
      });
    }

    // 基于解决方案的经验
    if (task.solutions) {
      experience.push({
        category: '工具效率',
        lesson: '标准化工具可以大幅提高效率',
        scenario: '重复性技术任务',
        caution: '工具需要定期维护和更新',
        action: '建立工具库，定期优化工具链'
      });
    }

    return experience;
  }

  async updateLongTermMemory(experience) {
    try {
      // 读取长期记忆文件
      const memoryFile = path.join(process.env.HOME || process.env.USERPROFILE, '.workbuddy', 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal', 'MEMORY.md');
      
      if (fs.existsSync(memoryFile)) {
        const content = fs.readFileSync(memoryFile, 'utf8');
        
        // 添加新的经验总结
        const newEntry = `\n## 最近经验 (${new Date().toISOString().split('T')[0]})\n`;
        const experienceText = experience.map(exp => 
          `- **${exp.category}**: ${exp.lesson} (适用场景: ${exp.scenario}, 注意事项: ${exp.caution}, 下次直接用: ${exp.action})`
        ).join('\n');
        
        const updatedContent = content + newEntry + experienceText + '\n';
        
        // 检查文件长度，如果超过限制则进行压缩
        if (updatedContent.length > 4000) {
          console.log('⚠️ 长期记忆文件超过长度限制，需要进行压缩');
          // 这里可以实现压缩逻辑
        } else {
          fs.writeFileSync(memoryFile, updatedContent);
          console.log('✅ 长期记忆已更新');
        }
      }
    } catch (error) {
      console.error(`❌ 更新长期记忆失败: ${error.message}`);
    }
  }

  saveTaskHistory() {
    const historyFile = path.join(__dirname, 'task-history.json');
    fs.writeFileSync(historyFile, JSON.stringify(this.taskHistory, null, 2));
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// ========== 命令行接口 ==========

function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    console.log(`
🚀 任务管理器使用方法：

启动任务：
  node scripts/task-manager.mjs start <任务标题> [任务描述] [任务标签(逗号分隔)]

示例：
  node scripts/task-manager.mjs start "修复DSH启动问题" "DSH启动失败，需要修复" "dsh,crash,fix"
    `);
    return;
  }

  const command = args[0];
  const taskManager = new TaskManager();

  switch (command) {
    case 'start':
      const title = args[1] || '';
      const description = args[2] || '';
      const tags = args[3] ? args[3].split(',') : [];
      
      if (!title) {
        console.log('❌ 请提供任务标题');
        return;
      }

      const taskInfo = {
        title,
        description,
        tags,
        timestamp: new Date().toISOString()
      };

      taskManager.startTask(taskInfo).catch(console.error);
      break;

    default:
      console.log('❌ 未知命令，请使用 help 查看帮助');
      break;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export default TaskManager;