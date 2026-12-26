#!/usr/bin/env node

/**
 * 重启DSH以应用新的会话名称配置
 */

console.log('🔄 准备重启DSH以应用新的会话名称配置...\n');

// 检查DSH状态
async function checkDSHStatus() {
  try {
    const response = await fetch('http://127.0.0.1:61169/api/status');
    if (response.ok) {
      const data = await response.json();
      return data;
    }
  } catch (error) {
    return null;
  }
  return null;
}

// 重启DSH的命令（根据用户的系统环境）
function getRestartCommand() {
  // 根据之前的配置，DSH可能通过某种方式启动
  // 这里提供常见的重启命令
  const commands = [
    'taskkill /F /IM node.exe', // 强制结束所有node进程
    'start cmd /c "cd /d D:/qq-bridge && node src/bridge.js"',
    'timeout /t 5 /nobreak > nul',
    'echo DSH重启完成'
  ];
  
  return commands.join(' && ');
}

console.log('📋 当前配置的会话名称:');
const config = {
  "private:<qq-id>": "梧桐片月",
  "private:<qq-id>": "叔叔",
  "private:<qq-id>": "朋友",
  "private:<qq-id>": "大叔",
  "group:<group-id>": "DeepSeek交流群"
};

Object.entries(config).forEach(([key, title]) => {
  console.log(`   ${key} -> "${title}"`);
});

console.log('\n🔍 检查DSH状态...');
checkDSHStatus().then(status => {
  if (status) {
    console.log('✅ DSH正在运行');
    console.log('💡 建议：重启DSH以应用新的会话名称');
    console.log('\n📝 重启步骤:');
    console.log('1. 保存当前工作');
    console.log('2. 关闭DSH（如果正在运行）');
    console.log('3. 重新启动DSH');
    console.log('4. 新建会话将使用新的名称');
  } else {
    console.log('❌ DSH未运行');
    console.log('💡 请先启动DSH');
  }
  
  console.log('\n🛠️ 重启命令（Windows）:');
  console.log(getRestartCommand());
  
  console.log('\n📌 注意事项:');
  console.log('- 重启DSH会中断当前会话');
  console.log('- 新建会话会自动使用新的名称');
  console.log('- 已有会话名称不会自动更改');
  console.log('- 建议重新创建会话以看到新名称');
  
  console.log('\n✅ 配置已完成，请重启DSH生效');
});

export { checkDSHStatus };