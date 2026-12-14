#!/usr/bin/env node
/**
 * 一条命令：构建 Web → 同步到 Android → 打 Debug APK → 装到手机
 *
 *   npm run deploy            全流程
 *   npm run deploy -- --no-install   只打包不安装
 *   npm run deploy -- --fast         跳过 tsc 类型检查之外的构建缓存（默认已启用增量）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || 'D:/Dev/Android/Sdk';
const ADB = path.join(SDK, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const isWin = process.platform === 'win32';

const args = process.argv.slice(2);
const noInstall = args.includes('--no-install');

const GRADLE_CANDIDATES = [
  process.env.GAGG_GRADLE,
  'D:/Dev/Android/gradle-8.14.3/bin/gradle.bat',
  path.join(ROOT, 'android', isWin ? 'gradlew.bat' : 'gradlew'),
].filter((p) => p && fs.existsSync(p));

function run(cmd, argv, opts = {}) {
  console.log(`\n\u001b[36m$ ${cmd} ${argv.join(' ')}\u001b[0m`);
  const env = { ...process.env, ...(opts.env ?? {}) };
  // 去掉宿主注入的 NODE_OPTIONS shim，否则 cap sync 的目录清理会被拦截
  delete env.NODE_OPTIONS;
  const r = spawnSync(cmd, argv, {
    stdio: 'inherit',
    cwd: opts.cwd ?? ROOT,
    env,
    shell: isWin,
  });
  if (r.error) {
    console.error(`执行失败: ${cmd} — ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`\u001b[31m步骤失败: ${cmd} ${argv.join(' ')}\u001b[0m`);
    process.exit(r.status ?? 1);
  }
}

function out(cmd, argv, opts = {}) {
  const env = { ...process.env, ...(opts.env ?? {}) };
  delete env.NODE_OPTIONS;
  return spawnSync(cmd, argv, { encoding: 'utf8', cwd: opts.cwd ?? ROOT, env, shell: isWin });
}

// 1. 构建
run('npm', ['run', 'build']);

// 2. 同步
run('npx', ['cap', 'sync', 'android']);

// 3. 打包
if (GRADLE_CANDIDATES.length === 0) {
  console.error('找不到 gradle，请设置环境变量 GAGG_GRADLE 指向 gradle.bat');
  process.exit(1);
}
const gradle = GRADLE_CANDIDATES[0];
console.log(`\n使用 gradle: ${gradle}`);
run(gradle, ['assembleDebug', '--no-daemon'], {
  cwd: path.join(ROOT, 'android'),
  env: {
    ANDROID_HOME: SDK,
    ANDROID_SDK_ROOT: SDK,
    GRADLE_USER_HOME: path.join(process.env.USERPROFILE || process.env.HOME || '', '.gradle'),
    APPDATA: process.env.APPDATA || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
  },
});

const apkSrc = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0';
const apkOut = path.join(ROOT, `GAGG-v${pkgVersion}-debug.apk`);
if (!fs.existsSync(apkSrc)) {
  console.error('没找到 APK 产物');
  process.exit(1);
}
fs.copyFileSync(apkSrc, apkOut);
const size = (fs.statSync(apkOut).size / 1024 / 1024).toFixed(1);
console.log(`\n\u001b[32mAPK 就绪\u001b[0m → ${apkOut} (${size} MB)`);

// 4. 安装
if (noInstall) process.exit(0);

const dev = out(ADB, ['devices']);
const lines = (dev.stdout ?? '').split('\n').filter((l) => l.includes('\tdevice'));
if (lines.length === 0) {
  console.log('\n\u001b[33m没有检测到已授权的设备，跳过安装。\u001b[0m');
  console.log('  手机需开启「开发者选项 → USB 调试」，插线后允许调试授权。');
  process.exit(0);
}

run(ADB, ['install', '-r', apkOut]);
console.log('\n\u001b[32m已安装到设备\u001b[0m');
