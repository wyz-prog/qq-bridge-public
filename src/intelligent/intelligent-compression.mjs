// 智能压缩策略优化
// 
// 当前问题：
// - 所有内容同等对待压缩
// - 没有根据重要性分层处理
// - 可能压缩掉关键信息
//
// 优化方案：
// - 分层压缩：重要/普通/次要
// - 语义重要性分析
// - 保留关键对话节点

/**
 * 内容重要性评估器
 */
class ContentImportanceEvaluator {
  constructor() {
    this.importanceRules = {
      // 高优先级内容
      high: [
        // 用户明确要求记住的内容
        /记住|牢记|记住这个|这个很重要/gi,
        // 个人身份信息
        /我是|我叫|我的名字|我的身份/gi,
        // 重要决策和承诺
        /决定|承诺|约定|计划|安排/gi,
        // 关键上下文
        /背景|情况|因为|所以|原因/gi,
        // 情感状态
        /感觉|觉得|心情|情绪/gi
      ],
      
      // 中优先级内容
      medium: [
        // 一般对话
        /聊天|说话|交流|讨论/gi,
        // 普通信息
        /什么|怎么|为什么|哪里/gi,
        // 时间相关
        /今天|昨天|明天|时间/gi,
        // 普通活动
        /在|做|去|来/gi
      ],
      
      // 低优先级内容
      low: [
        // 问候语
        /你好|嗨|在吗|晚安/gi,
        // 闲聊
        /哈哈|呵呵|嘻嘻/gi,
        // 无意义填充
        /嗯|啊|哦/gi,
        // 重复内容
        // (通过检测重复来识别)
      ]
    };
  }

  /**
   * 评估单条消息的重要性
   */
  evaluateMessageImportance(message, context = {}) {
    const score = this.calculateImportanceScore(message, context);
    const category = this.getImportanceCategory(score);
    
    return {
      score,
      category,
      reasons: this.getReasons(message, context),
      shouldKeep: this.shouldKeepMessage(message, context, score)
    };
  }

  /**
   * 计算重要性分数
   */
  calculateImportanceScore(message, context) {
    let score = 50; // 基础分数
    
    // 检查高优先级规则
    for (const rule of this.importanceRules.high) {
      if (rule.test(message.content)) {
        score += 30;
        break;
      }
    }
    
    // 检查中优先级规则
    for (const rule of this.importanceRules.medium) {
      if (rule.test(message.content)) {
        score += 10;
        break;
      }
    }
    
    // 检查低优先级规则（扣分）
    for (const rule of this.importanceRules.low) {
      if (rule.test(message.content)) {
        score -= 20;
        break;
      }
    }
    
    // 上下文相关调整
    if (context.isRecent) score += 10; // 最近消息加分
    if (context.isFromUser) score += 5; // 用户消息加分
    if (context.containsEmoji) score += 5; // 表情消息加分
    
    // 消息长度调整
    if (message.content.length > 200) score += 10; // 长消息加分
    if (message.content.length < 10) score -= 10; // 短消息扣分
    
    return Math.max(0, Math.min(100, score));
  }

  /**
   * 获取重要性分类
   */
  getImportanceCategory(score) {
    if (score >= 80) return 'high';
    if (score >= 60) return 'medium';
    return 'low';
  }

  /**
   * 获取判断原因
   */
  getReasons(message, context) {
    const reasons = [];
    
    // 规则匹配原因
    for (const [category, rules] of Object.entries(this.importanceRules)) {
      for (const rule of rules) {
        if (rule.test(message.content)) {
          reasons.push(`匹配${category}优先级规则`);
          break;
        }
      }
    }
    
    // 上下文原因
    if (context.isRecent) reasons.push('最近消息');
    if (context.isFromUser) reasons.push('用户消息');
    if (context.containsEmoji) reasons.push('包含表情');
    if (message.content.length > 200) reasons.push('长消息');
    if (message.content.length < 10) reasons.push('短消息');
    
    return reasons;
  }

  /**
   * 判断是否应该保留消息
   */
  shouldKeepMessage(message, context, score) {
    // 高优先级总是保留
    if (score >= 80) return true;
    
    // 中优先级根据上下文决定
    if (score >= 60) {
      return context.isRecent || context.isFromUser;
    }
    
    // 低优先级需要更严格判断
    return false;
  }
}

/**
 * 智能压缩策略执行器
 */
class IntelligentCompressionStrategy {
  constructor() {
    this.evaluator = new ContentImportanceEvaluator();
    this.compressionHistory = new Map();
  }

  /**
   * 执行智能压缩
   */
  async executeCompression(sessionKey, currentContext, targetSize) {
    const messages = this.parseMessages(currentContext);
    const strategy = this.determineCompressionStrategy(messages, targetSize);
    
    const compressed = await this.applyCompression(messages, strategy);
    
    // 记录压缩历史
    this.recordCompression(sessionKey, {
      originalSize: currentContext.length,
      compressedSize: compressed.length,
      compressionRatio: compressed.length / currentContext.length,
      strategy,
      timestamp: Date.now()
    });
    
    return compressed;
  }

  /**
   * 解析消息
   */
  parseMessages(context) {
    // 这里应该解析实际的上下文内容
    // 暂时返回示例数据
    return [
      {
        id: 1,
        content: '你好，我是DSH助手',
        timestamp: Date.now() - 3600000,
        isFromUser: true,
        importance: 70
      },
      {
        id: 2,
        content: '记住我叫魏衍喆',
        timestamp: Date.now() - 3500000,
        isFromUser: true,
        importance: 90
      },
      {
        id: 3,
        content: '哈哈，你好啊',
        timestamp: Date.now() - 3400000,
        isFromUser: true,
        importance: 30
      }
    ];
  }

  /**
   * 确定压缩策略
   */
  determineCompressionStrategy(messages, targetSize) {
    const currentSize = messages.length;
    const compressionRatio = targetSize / currentSize;
    
    // 根据压缩比例选择策略
    if (compressionRatio < 0.3) {
      return 'aggressive';
    } else if (compressionRatio < 0.6) {
      return 'balanced';
    } else {
      return 'conservative';
    }
  }

  /**
   * 应用压缩策略
   */
  async applyCompression(messages, strategy) {
    const compressed = [];
    
    switch (strategy) {
      case 'aggressive':
        // 激进压缩：只保留最重要的20%
        compressed.push(...this.selectImportantMessages(messages, 0.2));
        break;
        
      case 'balanced':
        // 平衡压缩：保留重要的50%
        compressed.push(...this.selectImportantMessages(messages, 0.5));
        break;
        
      case 'conservative':
        // 保守压缩：保留重要的80%
        compressed.push(...this.selectImportantMessages(messages, 0.8));
        break;
    }
    
    return compressed;
  }

  /**
   * 选择重要消息
   */
  selectImportantMessages(messages, ratio) {
    // 评估每条消息的重要性
    const evaluatedMessages = messages.map(msg => ({
      ...msg,
      evaluation: this.evaluator.evaluateMessageImportance({
        content: msg.content,
        timestamp: msg.timestamp
      }, {
        isRecent: msg.timestamp > Date.now() - 1800000, // 30分钟内
        isFromUser: msg.isFromUser
      })
    }));
    
    // 按重要性排序
    evaluatedMessages.sort((a, b) => b.evaluation.score - a.evaluation.score);
    
    // 选择指定比例的消息
    const keepCount = Math.ceil(messages.length * ratio);
    return evaluatedMessages.slice(0, keepCount);
  }

  /**
   * 记录压缩历史
   */
  recordCompression(sessionKey, compressionData) {
    this.compressionHistory.set(sessionKey, {
      ...compressionData,
      history: (this.compressionHistory.get(sessionKey)?.history || []).slice(-10) // 保留最近10次
    });
  }

  /**
   * 获取压缩建议
   */
  getCompressionAdvice(sessionKey) {
    const history = this.compressionHistory.get(sessionKey);
    
    if (!history) {
      return {
        advice: '首次压缩，建议保守策略',
        confidence: 0.8
      };
    }
    
    // 分析压缩历史
    const avgCompressionRatio = history.history.reduce((sum, h) => sum + h.compressionRatio, 0) / history.history.length;
    const recentCompressionCount = history.history.filter(h => Date.now() - h.timestamp < 3600000).length;
    
    if (recentCompressionCount > 3) {
      return {
        advice: '频繁压缩，建议检查消息长度',
        confidence: 0.9
      };
    }
    
    if (avgCompressionRatio < 0.5) {
      return {
        advice: '压缩率较高，建议优化消息长度',
        confidence: 0.7
      };
    }
    
    return {
      advice: '压缩正常',
      confidence: 0.8
    };
  }
}

/**
 * 上下文感知压缩器
 */
class ContextAwareCompressor {
  constructor() {
    this.intelligentCompression = new IntelligentCompressionStrategy();
  }

  /**
   * 执行上下文感知压缩
   */
  async compressContext(sessionKey, currentContext, targetSize) {
    // 1. 分析当前上下文
    const contextAnalysis = this.analyzeContext(currentContext);
    
    // 2. 获取压缩建议
    const compressionAdvice = this.intelligentCompression.getCompressionAdvice(sessionKey);
    
    // 3. 执行智能压缩
    const compressed = await this.intelligentCompression.executeCompression(
      sessionKey,
      currentContext,
      targetSize
    );
    
    // 4. 生成压缩报告
    const report = {
      sessionKey,
      originalSize: currentContext.length,
      compressedSize: compressed.length,
      compressionRatio: compressed.length / currentContext.length,
      strategy: this.determineStrategy(compressed.length, currentContext.length),
      advice: compressionAdvice,
      contextAnalysis,
      timestamp: Date.now()
    };
    
    console.log('🗜️ 压缩报告:', report);
    
    return {
      compressed,
      report
    };
  }

  /**
   * 分析上下文特征
   */
  analyzeContext(context) {
    return {
      totalMessages: context.length,
      avgMessageLength: context.reduce((sum, msg) => sum + msg.content.length, 0) / context.length,
      timeSpan: Math.max(...context.map(msg => msg.timestamp)) - Math.min(...context.map(msg => msg.timestamp)),
      userMessageRatio: context.filter(msg => msg.isFromUser).length / context.length,
      containsEmoji: context.some(msg => /[\u{1F600}-\u{1F64F}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]/u.test(msg.content))
    };
  }

  /**
   * 确定压缩策略
   */
  determineStrategy(compressedSize, originalSize) {
    const ratio = compressedSize / originalSize;
    
    if (ratio < 0.3) return 'aggressive';
    if (ratio < 0.6) return 'balanced';
    return 'conservative';
  }
}

// 导出模块
export { 
  ContentImportanceEvaluator, 
  IntelligentCompressionStrategy, 
  ContextAwareCompressor 
};

// 使用示例
/*
const compressor = new ContextAwareCompressor();
const result = await compressor.compressContext('session-123', currentContext, targetSize);
*/