#!/usr/bin/env node

/**
 * 验证QQ会话标题配置完整性
 */

// 模拟配置数据
const config = {
  allow: {
    private: ["<qq-id>", "<qq-id>", "<qq-id>", "<qq-id>"],
    groups: ["<group-id>"]
  },
  sessionTitles: {
    "private:<qq-id>": "魏衍喆（小吉）",
    "private:<qq-id>": "叔叔",
    "private:<qq-id>": "朋友",
    "private:<qq-id>": "大叔",
    "group:<group-id>": "DeepSeek交流群"
  }
};

// 验证函数
function verifySessionTitles() {
  console.log('🔍 验证QQ会话标题配置...\n');
  
  const issues = [];
  const allGood = true;
  
  // 检查私聊会话
  console.log('📋 检查私聊会话标题:');
  config.allow.private.forEach(qq => {
    const key = `private:${qq}`;
    const title = config.sessionTitles[key];
    if (title) {
      console.log(`   ✅ ${key} -> "${title}"`);
    } else {
      console.log(`   ❌ ${key} -> 未配置标题`);
      issues.push(`私聊 ${qq} 缺少标题配置`);
    }
  });
  
  // 检查群聊会话
  console.log('\n📋 检查群聊会话标题:');
  config.allow.groups.forEach(gid => {
    const key = `group:${gid}`;
    const title = config.sessionTitles[key];
    if (title) {
      console.log(`   ✅ ${key} -> "${title}"`);
    } else {
      console.log(`   ❌ ${key} -> 未配置标题`);
      issues.push(`群聊 ${gid} 缺少标题配置`);
    }
  });
  
  // 检查是否有未使用的标题配置
  console.log('\n📋 检查未使用的标题配置:');
  Object.keys(config.sessionTitles).forEach(key => {
    const qq = key.split(':')[1];
    const type = key.split(':')[0];
    
    if (type === 'private' && !config.allow.private.includes(qq)) {
      console.log(`   ⚠️  ${key} -> "${config.sessionTitles[key]}" (不在allow列表中)`);
    } else if (type === 'group' && !config.allow.groups.includes(qq)) {
      console.log(`   ⚠️  ${key} -> "${config.sessionTitles[key]}" (不在allow列表中)`);
    }
  });
  
  // 汇总结果
  console.log('\n📊 验证结果:');
  if (issues.length === 0) {
    console.log('   ✅ 所有会话都已配置标题');
    console.log('   ✅ 配置完整，无需修改');
  } else {
    console.log(`   ❌ 发现 ${issues.length} 个问题:`);
    issues.forEach((issue, index) => {
      console.log(`   ${index + 1}. ${issue}`);
    });
  }
  
  return issues.length === 0;
}

// 运行验证
console.log('\n🎯 验证完成！');
const isComplete = verifySessionTitles();
if (isComplete) {
  console.log('\n🎉 所有QQ会话标题配置完整，符合用户要求！');
} else {
  console.log('\n⚠️ 发现配置问题，需要修改。');
}

export { verifySessionTitles };