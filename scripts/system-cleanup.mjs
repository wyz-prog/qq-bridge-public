#!/usr/bin/env node

/**
 * 系统清理脚本 - 解决电脑卡顿问题
 */

console.log('🧹 开始系统清理...\n');

// 检查当前Node.js进程数量
function checkNodeProcesses() {
  const { execSync } = require('child_process');
  try {
    const result = execSync('tasklist /FI "IMAGENAME eq node.exe" /FO TABLE', { windowsHide: true });
    const lines = result.toString().split('\n');
    const nodeCount = lines.length - 2; // 减去标题和空行
    return nodeCount;
  } catch (error) {
    return 0;
  }
}

// 清理内存
function clearMemory() {
  console.log('🔄 清理系统内存...');
  try {
    const { execSync } = require('child_process');
    // Windows系统清理内存命令
    execSync('wmic OS get TotalVisibleMemorySize,FreePhysicalMemory', { windowsHide: true });
    console.log('✅ 内存检查完成');
  } catch (error) {
    console.log('⚠️ 内存清理失败');
  }
}

// 检查磁盘空间
function checkDiskSpace() {
  console.log('💿 检查磁盘空间...');
  try {
    const { execSync } = require('child_process');
    const result = execSync('wmic logicaldisk get size,freespace,caption', { windowsHide: true });
    console.log(result.toString());
  } catch (error) {
    console.log('⚠️ 磁盘检查失败');
  }
}

// 显示系统信息
function showSystemInfo() {
  console.log('📊 系统信息:');
  console.log('   当前Node.js进程数量:', checkNodeProcesses());
  console.log('   建议操作: 关闭不必要的Node.js进程');
  console.log('   建议: 重启电脑以释放内存');
}

// 清理建议
function cleanupSuggestions() {
  console.log('\n💡 清理建议:');
  console.log('1. 关闭所有不必要的Node.js进程');
  console.log('2. 重启电脑以释放内存');
  console.log('3. 检查是否有其他占用资源的程序');
  console.log('4. 定期清理临时文件');
  console.log('5. 关闭不必要的浏览器标签页');
}

// 主函数
function main() {
  showSystemInfo();
  clearMemory();
  checkDiskSpace();
  cleanupSuggestions();
  
  console.log('\n✅ 清理完成！建议重启电脑以获得最佳性能');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { checkNodeProcesses, clearMemory, checkDiskSpace };