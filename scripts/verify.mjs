#!/usr/bin/env node
/**
 * 一条命令跑完本仓库能自动判定的校验（信任倒金字塔的「确定性检查」层）。
 *
 * 用法：
 *   node scripts/verify.mjs                # Node 护栏 + 安卓 JVM 单测 + lint
 *   node scripts/verify.mjs --node-only    # 只跑 Node 部分（共享代码 / 项目护栏 / 鸿蒙向量）
 *   node scripts/verify.mjs --android-only # 只跑安卓单测 + lint
 *
 * 注意：这里**不含**鸿蒙真机安装 / 截图 / 像素对账，也不含「安卓无真机不下结论」——
 * 那些仍按 AGENTS.md 走真机流程。本脚本只收口「不依赖设备就能变红」的证据。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
for (const a of args) {
  if (!['--node-only', '--android-only'].includes(a)) {
    console.error(`未知参数：${a}\n用法：node scripts/verify.mjs [--node-only | --android-only]`);
    process.exit(2);
  }
}
const runNode = !args.has('--android-only');
const runAndroid = !args.has('--node-only');

function step(label, cmd, cmdArgs, cwd, env) {
  console.log(`\n==> ${label}`);
  const r = spawnSync(cmd, cmdArgs, { cwd, env, stdio: 'inherit' });
  if (r.error) {
    console.error(`\n✗ ${label} 无法启动：${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`\n✗ ${label} 失败（退出码 ${r.status}）`);
    process.exit(r.status ?? 1);
  }
}

if (runNode) {
  step('共享代码 / 项目护栏 / 鸿蒙纯函数向量', process.execPath, ['scripts/gen-shared.mjs', '--check'], ROOT, process.env);
}

if (runAndroid) {
  const env = { ...process.env };
  const androidDir = join(ROOT, 'android');
  const gradlew = join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  if (!existsSync(gradlew)) {
    console.error(`✗ 找不到 ${gradlew}（缺 DevEco 首次 Sync 生成的 gradlew 时，先在 DevEco 打开 android/ 或补 wrapper）`);
    process.exit(1);
  }
  // 本机常见 JDK 17 / Android SDK 位置兜底；已有环境变量时不覆盖
  if (!env.JAVA_HOME) {
    for (const p of [
      '/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home',
      '/usr/lib/jvm/java-17-openjdk-amd64',
    ]) {
      if (existsSync(p)) {
        env.JAVA_HOME = p;
        break;
      }
    }
  }
  if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
    for (const p of [join(homedir(), 'Library/Android/sdk'), '/usr/local/share/android-commandlinetools']) {
      if (existsSync(p)) {
        env.ANDROID_HOME = p;
        break;
      }
    }
  }
  step(
    '安卓 JVM 单测 + lintDebug',
    process.platform === 'win32' ? gradlew : './gradlew',
    ['--console=plain', ':app:testDebugUnitTest', ':app:lintDebug'],
    androidDir,
    env
  );
}

console.log(`\n✓ 全量自动校验通过${runNode ? '（共享代码 / 护栏 / 向量）' : ''}${runAndroid ? '（安卓单测 / lint）' : ''}`);
console.log('  真机闭环（鸿蒙安装→重启→截图 / 安卓真机判据）仍需按 AGENTS.md 单独执行。');
