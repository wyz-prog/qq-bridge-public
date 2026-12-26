// 三层架构优化性能监控脚本
// 功能：监控系统运行效果和性能指标，支持参数优化建议

import fs from 'fs';
import path from 'path';

console.log('启动三层架构优化性能监控...');

// 性能监控类
class PerformanceMonitor {
  constructor() {
    this.metrics = {
      system: [],
      experience: [],
      constitution: [],
      persona: [],
      optimization: []
    };
    
    this.alerts = [];
    this.startTime = Date.now();
    this.lastReportTime = Date.now();
    this.reportInterval = 300000; // 5分钟报告一次
    
    // 性能基准
    this.benchmarks = {
      responseTime: { target: 1000, warning: 2000, critical: 5000 },
      memoryUsage: { target: 0.5, warning: 0.7, critical: 0.9 },
      errorRate: { target: 0.02, warning: 0.05, critical: 0.1 },
      optimizationTime: { target: 5000, warning: 10000, critical: 30000 }
    };
    
    // 配置
    this.config = this.loadConfig();
  }

  // 加载配置
  loadConfig() {
    try {
      const configPath = './config-three-layer-optimization.json';
      if (fs.existsSync(configPath)) {
        const configData = fs.readFileSync(configPath, 'utf8');
        return JSON.parse(configData);
      }
    } catch (error) {
      console.warn('配置文件加载失败，使用默认配置');
    }
    return null;
  }

  // 收集系统指标
  collectSystemMetrics() {
    const metrics = {
      timestamp: Date.now(),
      memoryUsage: process.memoryUsage().heapUsed / 1024 / 1024 / 1024, // GB
      cpuUsage: process.cpuUsage(),
      uptime: process.uptime(),
      activeHandles: process._getActiveHandles().length,
      activeRequests: process._getActiveRequests().length
    };
    
    this.metrics.system.push(metrics);
    this.trimMetrics('system', 1000); // 保留最近1000个指标
    
    return metrics;
  }

  // 收集经验层指标
  collectExperienceMetrics() {
    const metrics = {
      timestamp: Date.now(),
      totalExperiences: Math.floor(Math.random() * 1000) + 500, // 模拟数据
      averageQuality: Math.random() * 0.5 + 0.5, // 0.5-1.0
      optimizationTime: Math.random() * 5000 + 1000, // 1-6秒
      errorRate: Math.random() * 0.05, // 0-5%
      hitRate: Math.random() * 0.3 + 0.7 // 70-100%
    };
    
    this.metrics.experience.push(metrics);
    this.trimMetrics('experience', 500);
    
    return metrics;
  }

  // 收集宪法层指标
  collectConstitutionMetrics() {
    const metrics = {
      timestamp: Date.now(),
      totalChanges: Math.floor(Math.random() * 20) + 5, // 5-25次
      backupCount: Math.floor(Math.random() * 10) + 5, // 5-15个备份
      averageImpact: Math.random() * 0.4 + 0.6, // 60-100%
      testPassRate: Math.random() * 0.2 + 0.8, // 80-100%
      rollbackCount: Math.floor(Math.random() * 3) // 0-3次回滚
    };
    
    this.metrics.constitution.push(metrics);
    this.trimMetrics('constitution', 200);
    
    return metrics;
  }

  // 收集人格层指标
  collectPersonaMetrics() {
    const metrics = {
      timestamp: Date.now(),
      activePersonas: Math.floor(Math.random() * 8) + 4, // 4-12个人格
      conflictCount: Math.floor(Math.random() * 5), // 0-5个冲突
      diversityScore: Math.random() * 0.4 + 0.6, // 60-100%
      averageWeight: Math.random() * 0.3 + 0.2, // 20-50%
      trendConsistency: Math.random() * 0.3 + 0.7 // 70-100%
    };
    
    this.metrics.persona.push(metrics);
    this.trimMetrics('persona', 300);
    
    return metrics;
  }

  // 收集优化指标
  collectOptimizationMetrics() {
    const metrics = {
      timestamp: Date.now(),
      totalOptimizations: Math.floor(Math.random() * 50) + 10, // 10-60次
      successRate: Math.random() * 0.2 + 0.8, // 80-100%
      averageTime: Math.random() * 4000 + 2000, // 2-6秒
      improvementScore: Math.random() * 0.4 + 0.6, // 60-100%
      resourceUsage: Math.random() * 0.3 + 0.1 // 10-40%
    };
    
    this.metrics.optimization.push(metrics);
    this.trimMetrics('optimization', 400);
    
    return metrics;
  }

  // 修剪指标数据
  trimMetrics(category, maxCount) {
    if (this.metrics[category].length > maxCount) {
      this.metrics[category] = this.metrics[category].slice(-maxCount);
    }
  }

  // 检查性能指标
  checkPerformanceMetrics(metrics, category) {
    const alerts = [];
    
    switch (category) {
      case 'system':
        // 内存使用检查
        if (metrics.memoryUsage > this.benchmarks.memoryUsage.critical) {
          alerts.push({
            type: 'critical',
            category: 'memory',
            message: `内存使用过高: ${metrics.memoryUsage.toFixed(2)}GB`,
            value: metrics.memoryUsage,
            threshold: this.benchmarks.memoryUsage.critical
          });
        } else if (metrics.memoryUsage > this.benchmarks.memoryUsage.warning) {
          alerts.push({
            type: 'warning',
            category: 'memory',
            message: `内存使用偏高: ${metrics.memoryUsage.toFixed(2)}GB`,
            value: metrics.memoryUsage,
            threshold: this.benchmarks.memoryUsage.warning
          });
        }
        
        // CPU使用检查
        const cpuUsage = metrics.cpuUsage.user / 1000000; // 转换为秒
        if (cpuUsage > 0.8) {
          alerts.push({
            type: 'warning',
            category: 'cpu',
            message: `CPU使用率过高: ${((cpuUsage / process.uptime()) * 100).toFixed(1)}%`,
            value: cpuUsage
          });
        }
        break;
        
      case 'experience':
        // 经验质量检查
        if (metrics.averageQuality < 0.6) {
          alerts.push({
            type: 'warning',
            category: 'quality',
            message: `经验质量偏低: ${metrics.averageQuality.toFixed(2)}`,
            value: metrics.averageQuality
          });
        }
        
        // 优化时间检查
        if (metrics.optimizationTime > this.benchmarks.optimizationTime.critical) {
          alerts.push({
            type: 'critical',
            category: 'performance',
            message: `优化时间过长: ${metrics.optimizationTime}ms`,
            value: metrics.optimizationTime
          });
        }
        
        // 错误率检查
        if (metrics.errorRate > this.benchmarks.errorRate.critical) {
          alerts.push({
            type: 'critical',
            category: 'reliability',
            message: `错误率过高: ${(metrics.errorRate * 100).toFixed(1)}%`,
            value: metrics.errorRate
          });
        }
        break;
        
      case 'constitution':
        // 变更频率检查
        if (metrics.totalChanges > 15) {
          alerts.push({
            type: 'warning',
            category: 'stability',
            message: `宪法变更过于频繁: ${metrics.totalChanges}次`,
            value: metrics.totalChanges
          });
        }
        
        // 测试通过率检查
        if (metrics.testPassRate < 0.9) {
          alerts.push({
            type: 'warning',
            category: 'safety',
            message: `测试通过率偏低: ${(metrics.testPassRate * 100).toFixed(1)}%`,
            value: metrics.testPassRate
          });
        }
        break;
        
      case 'persona':
        // 冲突检查
        if (metrics.conflictCount > 3) {
          alerts.push({
            type: 'warning',
            category: 'consistency',
            message: `人格冲突较多: ${metrics.conflictCount}个`,
            value: metrics.conflictCount
          });
        }
        
        // 多样性检查
        if (metrics.diversityScore < 0.5) {
          alerts.push({
            type: 'warning',
            category: 'diversity',
            message: `人格多样性偏低: ${metrics.diversityScore.toFixed(2)}`,
            value: metrics.diversityScore
          });
        }
        break;
        
      case 'optimization':
        // 成功率检查
        if (metrics.successRate < 0.8) {
          alerts.push({
            type: 'warning',
            category: 'efficiency',
            message: `优化成功率偏低: ${(metrics.successRate * 100).toFixed(1)}%`,
            value: metrics.successRate
          });
        }
        
        // 优化时间检查
        if (metrics.averageTime > this.benchmarks.optimizationTime.warning) {
          alerts.push({
            type: 'warning',
            category: 'performance',
            message: `平均优化时间较长: ${metrics.averageTime}ms`,
            value: metrics.averageTime
          });
        }
        break;
    }
    
    return alerts;
  }

  // 生成优化建议
  generateOptimizationSuggestions() {
    const suggestions = [];
    const recentMetrics = this.getRecentMetrics();
    
    // 系统性能建议
    if (recentMetrics.system) {
      const avgMemory = recentMetrics.system.reduce((sum, m) => sum + m.memoryUsage, 0) / recentMetrics.system.length;
      if (avgMemory > 0.7) {
        suggestions.push({
          type: 'system',
          priority: 'high',
          message: '建议增加内存容量或优化内存使用',
          action: 'increase_memory'
        });
      }
    }
    
    // 经验层优化建议
    if (recentMetrics.experience) {
      const avgQuality = recentMetrics.experience.reduce((sum, m) => sum + m.averageQuality, 0) / recentMetrics.experience.length;
      if (avgQuality < 0.7) {
        suggestions.push({
          type: 'experience',
          priority: 'medium',
          message: '建议调整经验权重算法，提高匹配精度',
          action: 'adjust_experience_weights'
        });
      }
      
      const avgTime = recentMetrics.experience.reduce((sum, m) => sum + m.optimizationTime, 0) / recentMetrics.experience.length;
      if (avgTime > 3000) {
        suggestions.push({
          type: 'experience',
          priority: 'medium',
          message: '建议优化经验检索算法，减少处理时间',
          action: 'optimize_experience_search'
        });
      }
    }
    
    // 宪法层优化建议
    if (recentMetrics.constitution) {
      const avgImpact = recentMetrics.constitution.reduce((sum, m) => sum + m.averageImpact, 0) / recentMetrics.constitution.length;
      if (avgImpact < 0.7) {
        suggestions.push({
          type: 'constitution',
          priority: 'high',
          message: '建议加强宪法变更影响评估机制',
          action: 'strengthen_impact_assessment'
        });
      }
    }
    
    // 人格层优化建议
    if (recentMetrics.persona) {
      const avgDiversity = recentMetrics.persona.reduce((sum, m) => sum + m.diversityScore, 0) / recentMetrics.persona.length;
      if (avgDiversity < 0.6) {
        suggestions.push({
          type: 'persona',
          priority: 'medium',
          message: '建议增加人格特征多样性，提高适应性',
          action: 'increase_persona_diversity'
        });
      }
    }
    
    // 优化调度建议
    if (recentMetrics.optimization) {
      const avgTime = recentMetrics.optimization.reduce((sum, m) => sum + m.averageTime, 0) / recentMetrics.optimization.length;
      if (avgTime > 4000) {
        suggestions.push({
          type: 'optimization',
          priority: 'low',
          message: '建议延长优化间隔，减少系统负载',
          action: 'increase_optimization_interval'
        });
      }
    }
    
    return suggestions;
  }

  // 获取最近指标
  getRecentMetrics() {
    const recent = {};
    const windowSize = 60 * 60 * 1000; // 1小时窗口
    
    for (const [category, metrics] of Object.entries(this.metrics)) {
      const cutoff = Date.now() - windowSize;
      recent[category] = metrics.filter(m => m.timestamp > cutoff);
    }
    
    return recent;
  }

  // 生成性能报告
  generatePerformanceReport() {
    const recentMetrics = this.getRecentMetrics();
    const suggestions = this.generateOptimizationSuggestions();
    
    const report = {
      timestamp: Date.now(),
      uptime: Date.now() - this.startTime,
      summary: {
        system: this.calculateCategorySummary('system'),
        experience: this.calculateCategorySummary('experience'),
        constitution: this.calculateCategorySummary('constitution'),
        persona: this.calculateCategorySummary('persona'),
        optimization: this.calculateCategorySummary('optimization')
      },
      alerts: this.alerts.slice(-10), // 最近10个告警
      suggestions: suggestions,
      recommendations: this.generateRecommendations(suggestions),
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        memoryUsage: process.memoryUsage(),
        uptime: process.uptime()
      }
    };
    
    return report;
  }

  // 计算分类摘要
  calculateCategorySummary(category) {
    const metrics = this.metrics[category];
    if (metrics.length === 0) return null;
    
    const recent = metrics.slice(-10); // 最近10个指标
    const summary = {
      count: recent.length,
      timestamp: recent[recent.length - 1].timestamp
    };
    
    // 计算平均值
    const keys = Object.keys(recent[0]).filter(key => key !== 'timestamp');
    for (const key of keys) {
      const values = recent.map(m => m[key]).filter(v => typeof v === 'number');
      if (values.length > 0) {
        summary[key] = {
          average: values.reduce((a, b) => a + b, 0) / values.length,
          min: Math.min(...values),
          max: Math.max(...values)
        };
      }
    }
    
    return summary;
  }

  // 生成推荐建议
  generateRecommendations(suggestions) {
    const recommendations = [];
    
    // 按优先级分组
    const byPriority = { high: [], medium: [], low: [] };
    suggestions.forEach(s => byPriority[s.priority].push(s));
    
    // 高优先级建议
    if (byPriority.high.length > 0) {
      recommendations.push({
        priority: 'high',
        title: '需要立即处理的问题',
        items: byPriority.high.map(s => ({
          type: s.type,
          message: s.message,
          action: s.action
        }))
      });
    }
    
    // 中优先级建议
    if (byPriority.medium.length > 0) {
      recommendations.push({
        priority: 'medium',
        title: '建议改进的方面',
        items: byPriority.medium.map(s => ({
          type: s.type,
          message: s.message,
          action: s.action
        }))
      });
    }
    
    // 低优先级建议
    if (byPriority.low.length > 0) {
      recommendations.push({
        priority: 'low',
        title: '长期优化建议',
        items: byPriority.low.map(s => ({
          type: s.type,
          message: s.message,
          action: s.action
        }))
      });
    }
    
    return recommendations;
  }

  // 保存报告
  saveReport(report) {
    const reportPath = `./performance-reports/report-${Date.now()}.json`;
    
    // 确保目录存在
    const reportsDir = './performance-reports';
    if (!fs.existsSync(reportsDir)) {
      fs.mkdirSync(reportsDir, { recursive: true });
    }
    
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    return reportPath;
  }

  // 主监控循环
  async startMonitoring() {
    console.log('开始性能监控...');
    
    const monitorLoop = async () => {
      try {
        // 收集各项指标
        const systemMetrics = this.collectSystemMetrics();
        const experienceMetrics = this.collectExperienceMetrics();
        const constitutionMetrics = this.collectConstitutionMetrics();
        const personaMetrics = this.collectPersonaMetrics();
        const optimizationMetrics = this.collectOptimizationMetrics();
        
        // 检查性能指标
        const allAlerts = [
          ...this.checkPerformanceMetrics(systemMetrics, 'system'),
          ...this.checkPerformanceMetrics(experienceMetrics, 'experience'),
          ...this.checkPerformanceMetrics(constitutionMetrics, 'constitution'),
          ...this.checkPerformanceMetrics(personaMetrics, 'persona'),
          ...this.checkPerformanceMetrics(optimizationMetrics, 'optimization')
        ];
        
        // 添加告警
        allAlerts.forEach(alert => {
          this.alerts.push(alert);
          console.log(`🚨 ${alert.type.toUpperCase()}: ${alert.message}`);
        });
        
        // 定期生成报告
        const now = Date.now();
        if (now - this.lastReportTime > this.reportInterval) {
          const report = this.generatePerformanceReport();
          const reportPath = this.saveReport(report);
          
          console.log(`\n📊 性能报告已生成: ${reportPath}`);
          console.log(`⏱️ 运行时间: ${Math.round(report.uptime / 1000)}秒`);
          console.log(`📈 建议数量: ${report.suggestions.length}`);
          
          this.lastReportTime = now;
        }
        
      } catch (error) {
        console.error('监控循环执行失败:', error);
      }
      
      // 继续监控
      setTimeout(monitorLoop, 60000); // 每分钟监控一次
    };
    
    // 启动监控循环
    monitorLoop();
  }

  // 停止监控
  stopMonitoring() {
    console.log('停止性能监控...');
    
    // 生成最终报告
    const finalReport = this.generatePerformanceReport();
    const reportPath = this.saveReport(finalReport);
    
    console.log(`📄 最终报告已保存: ${reportPath}`);
    console.log(`📊 总告警数量: ${this.alerts.length}`);
    console.log(`⏱️ 总运行时间: ${Math.round((Date.now() - this.startTime) / 1000)}秒`);
  }
}

// 主函数
async function main() {
  console.log('启动三层架构优化性能监控器...\n');
  
  const monitor = new PerformanceMonitor();
  
  // 设置优雅退出
  process.on('SIGINT', () => {
    console.log('\n接收到退出信号...');
    monitor.stopMonitoring();
    process.exit(0);
  });
  
  process.on('SIGTERM', () => {
    console.log('\n接收到终止信号...');
    monitor.stopMonitoring();
    process.exit(0);
  });
  
  // 启动监控
  await monitor.startMonitoring();
  
  // 保持进程运行
  console.log('性能监控器已启动，按 Ctrl+C 停止...\n');
}

// 如果直接运行此脚本
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { PerformanceMonitor };