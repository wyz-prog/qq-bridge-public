#!/usr/bin/env node

/**
 * 任务生命周期管理器
 * 集成知识库操作的完整工作流程：
 * 1. 任务前分析：读取相关案例
 * 2. 任务执行：执行实际任务
 * 3. 任务后更新：补充/修改案例
 * 4. 经验总结：总结经验教训
 */

const KnowledgeBaseManager = require('./knowledge-base-manager.cjs');
const readline = require('readline');

class TaskManager {
  constructor() {
    this.manager = new KnowledgeBaseManager();
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
  }

  // 获取用户输入
  async getUserInput(prompt) {
    return new Promise((resolve) => {
      this.rl.question(prompt, (answer) => {
        resolve(answer.trim());
      });
    });
  }

  // 步骤1：任务前分析
  async preTaskAnalysis() {
    console.log('\n📋 步骤1: 任务前案例分析');
    console.log('-'.repeat(40));
    
    const taskName = await this.getUserInput('请输入任务名称: ');
    const domain = await this.getUserInput('请输入任务领域: ');
    const keywordsInput = await this.getUserInput('请输入任务关键词 (多个关键词用空格分隔，可选): ');
    const keywords = keywordsInput ? keywordsInput.split(' ').filter(k => k) : [];
    
    console.log(`\n🔍 分析任务: "${taskName}"`);
    console.log(`📂 领域: ${domain}`);
    console.log(`🏷️  关键词: ${keywords.join(', ') || '无'}`);
    
    // 搜索相关案例
    const relevantCases = await this.manager.preTaskSearch(domain, keywords);
    
    // 分析建议
    if (relevantCases.length > 0) {
      console.log('\n💡 基于现有案例的建议:');
      console.log('1. 仔细阅读相关案例，了解常见问题和解决方案');
      console.log('2. 避免重复犯同样的错误');
      console.log('3. 借鉴成功经验，提高效率');
    } else {
      console.log('\n📝 未找到相关案例，建议:');
      console.log('1. 任务完成后及时补充案例');
      console.log('2. 记录遇到的问题和解决方案');
      console.log('3. 为后续任务提供参考');
    }
    
    return { taskName, domain, keywords, relevantCases };
  }

  // 步骤2：任务执行
  async taskExecution() {
    console.log('\n🚀 步骤2: 任务执行');
    console.log('-'.repeat(40));
    
    const taskInfo = await this.getUserInput('请输入任务描述和执行计划: ');
    
    console.log('\n⏳ 开始执行任务...');
    console.log(`任务内容: ${taskInfo}`);
    
    // 这里可以添加实际的任务执行逻辑
    // 例如调用其他工具或脚本
    
    console.log('✅ 任务执行完成');
    return taskInfo;
  }

  // 步骤3：任务后更新
  async postTaskUpdate(taskInfo) {
    console.log('\n📝 步骤3: 任务后案例更新');
    console.log('-'.repeat(40));
    
    const domain = await this.getUserInput('请输入任务领域: ');
    const title = await this.getUserInput('请输入案例标题: ');
    const description = await this.getUserInput('请输入案例描述和解决方案: ');
    const keywordsInput = await this.getUserInput('请输入关键词 (多个关键词用空格分隔，可选): ');
    const keywords = keywordsInput ? keywordsInput.split(' ').filter(k => k) : [];
    
    console.log(`\n📄 更新案例信息:`);
    console.log(`📂 领域: ${domain}`);
    console.log(`📋 标题: ${title}`);
    console.log(`📝 描述: ${description}`);
    console.log(`🏷️  关键词: ${keywords.join(', ') || '无'}`);
    
    // 更新案例
    await this.manager.postTaskUpdate(domain, title, description, keywords);
    
    return { domain, title, description, keywords };
  }

  // 步骤4：经验总结
  async experienceSummary(taskInfo, caseInfo) {
    console.log('\n🎯 步骤4: 经验总结');
    console.log('-'.repeat(40));
    
    const lessons = await this.getUserInput('请输入本次任务的经验教训: ');
    const improvements = await this.getUserInput('请输入可以改进的地方: ');
    const nextSteps = await this.getUserInput('请输入后续行动计划: ');
    
    console.log('\n📊 任务完成总结:');
    console.log('='.repeat(50));
    console.log(`📋 任务名称: ${taskInfo.taskName}`);
    console.log(`📂 任务领域: ${taskInfo.domain}`);
    console.log(`📝 任务内容: ${taskInfo.executionPlan}`);
    console.log(`📄 案例标题: ${caseInfo.title}`);
    console.log(`🏷️  关键词: ${caseInfo.keywords.join(', ') || '无'}`);
    console.log(`💡 经验教训: ${lessons}`);
    console.log(`🔄 改进建议: ${improvements}`);
    console.log(`📅 后续计划: ${nextSteps}`);
    console.log('='.repeat(50));
    
    // 这里可以将总结保存到文件或发送到其他系统
    
    console.log('✅ 经验总结完成');
  }

  // 完整工作流程
  async startWorkflow() {
    console.log('🔄 开始任务生命周期管理');
    console.log('='.repeat(60));
    
    try {
      // 步骤1：任务前分析
      const taskInfo = await this.preTaskAnalysis();
      
      // 步骤2：任务执行
      const executionPlan = await this.taskExecution();
      taskInfo.executionPlan = executionPlan;
      
      // 步骤3：任务后更新
      const caseInfo = await this.postTaskUpdate(taskInfo);
      
      // 步骤4：经验总结
      await this.experienceSummary(taskInfo, caseInfo);
      
      console.log('\n🎉 任务生命周期管理完成！');
      console.log('✅ 所有步骤已执行完毕');
      
    } catch (error) {
      console.error('❌ 任务执行过程中出现错误:', error.message);
    } finally {
      this.rl.close();
    }
  }

  // 简化的工作流程（仅核心步骤）
  async quickWorkflow() {
    console.log('🔄 快速工作流程');
    console.log('='.repeat(40));
    
    try {
      // 快速任务前分析
      const domain = await this.getUserInput('请输入任务领域: ');
      const keywords = await this.getUserInput('请输入关键词 (可选): ');
      
      console.log('\n🔍 快速分析相关案例...');
      await this.manager.preTaskSearch(domain, keywords ? keywords.split(' ') : []);
      
      // 快速任务后更新
      const title = await this.getUserInput('请输入案例标题: ');
      const description = await this.getUserInput('请输入案例描述: ');
      
      console.log('\n📝 快速更新案例...');
      await this.manager.postTaskUpdate(domain, title, description, keywords ? keywords.split(' ') : []);
      
      console.log('\n✅ 快速工作流程完成！');
      
    } catch (error) {
      console.error('❌ 快速工作流程执行过程中出现错误:', error.message);
    } finally {
      this.rl.close();
    }
  }
}

// 主函数
async function main() {
  const args = process.argv.slice(2);
  const workflowType = args[0];
  
  const taskManager = new TaskManager();
  
  switch (workflowType) {
    case 'full':
      console.log('🔄 启动完整工作流程');
      await taskManager.startWorkflow();
      break;
      
    case 'quick':
      console.log('🔄 启动快速工作流程');
      await taskManager.quickWorkflow();
      break;
      
    default:
      console.log('用法:');
      console.log('  node scripts/task-manager.cjs full    # 完整工作流程');
      console.log('  node scripts/task-manager.cjs quick   # 快速工作流程');
      break;
  }
}

// 如果直接运行此脚本
if (require.main === module) {
  main().catch(console.error);
}

module.exports = TaskManager;