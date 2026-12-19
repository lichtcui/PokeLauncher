#!/usr/bin/env node
/**
 * 项目护栏（倒金字塔底层：能直接让校验 / 构建变红的确定性规则）。
 *
 * 为什么单独成文件：`AGENTS.md` 里「只靠文字约束」的规则，对 agent / 新人来说都是**不可执行**的——
 * 写了「不要这样」但改错了构建依然绿，迟早会分叉。这里把其中最值钱、且能静态判定的几条做成检查：
 *
 * - 安卓 `ui/` 不写 `Modifier.then(...)` / `Modifier` 扩展（会让 compose lint 直接 NoClassDefFoundError）；
 * - 用户可见文案不出现「作弊」字样（一律「参数调整」，应用商店审核风险）；
 * - `pendingUpdate` 只能由首页消费、`AppStorage('pendingUpdate')` 只能在首页读取（两处都发下载 = 双开）；
 * - 安卓 WebView 切后台只静音、不调用 `onPause()`，且保留 `MUTE_AUDIO` 条件判定与 `game.sound.mute` 降级；
 * - 安卓日志 tag 统一走 `Const.TAG`（= `PokeLauncher`，`adb logcat -s PokeLauncher` 才对得上）；
 * - 安卓持久化数据不放 `cacheDir`、清缓存不用 `clearStorage` / `deleteAllData`（会丢 localStorage 存档）；
 * - 安卓不引 `material-icons`（图标一律文字字形）；
 * - 鸿蒙 SDK 兼容下限不被悄悄抬高（`compatibleSdkVersion = 5.0.0(12)` / `targetSdkVersion = 6.1.1(24)`）。
 *
 * 这些检查由 `scripts/gen-shared.mjs --check` 调用（两端构建与 `preBuild` 都会跑到），
 * 也可以单独跑 `node scripts/guardrails.mjs`。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 递归列出目录下指定后缀的文件（相对 root，`/` 分隔） */
function listFiles(root, relDir, exts) {
  const absDir = join(root, relDir);
  if (!existsSync(absDir)) return [];
  const out = [];
  const walk = (abs) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const p = join(abs, e.name);
      if (e.isDirectory()) walk(p);
      else if (exts.some((x) => e.name.endsWith(x))) out.push(relative(root, p).split('\\').join('/'));
    }
  };
  walk(absDir);
  return out.sort();
}

function read(root, rel) {
  const abs = join(root, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

/**
 * 把注释（以及可选的字符串/模板字面量）替换成空格，保留换行 → 行号与原文一致。
 *
 * - `keepStrings: true`：只抹注释，用于「字符串就是用户可见文案」的检查（如禁用字样）；
 * - `keepStrings: false`：注释 + 字符串都抹掉，用于语法/调用检查（注释里写着 `WebView.onPause()`
 *   不能算违规，字符串里的 `cacheDir` 说明文字也不能误报）。
 *
 * 处理 Kotlin 的 `"""` raw string 与 ArkTS 的模板串，避免把字符串里的 `//` 当注释。
 */
function stripSource(code, keepStrings) {
  const out = code.split('');
  const n = code.length;
  const hide = (from, to) => {
    for (let j = from; j <= to && j < n; j += 1) if (out[j] !== '\n') out[j] = ' ';
  };
  let i = 0;
  while (i < n) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') {
      const s = i;
      while (i < n && code[i] !== '\n') i += 1;
      hide(s, i - 1);
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const s = i;
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      hide(s, i - 1);
      continue;
    }
    if (code.startsWith('"""', i)) {
      const s = i;
      i += 3;
      while (i < n && !code.startsWith('"""', i)) i += 1;
      i = Math.min(n, i + 3);
      if (!keepStrings) hide(s, i - 1);
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      const s = i;
      i += 1;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      if (!keepStrings) hide(s, i - 1);
      continue;
    }
    i += 1;
  }
  return out.join('');
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const lineText = (text, index) => {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  const end = text.indexOf('\n', index);
  return text.slice(start, end < 0 ? text.length : end).trim().slice(0, 140);
};

/** 把 JSON 里的所有字符串值（不扫 key）交给 visit，path 用于报出是哪条文案 */
function walkJsonStrings(value, path, visit) {
  if (typeof value === 'string') {
    visit(value, path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => walkJsonStrings(v, `${path}[${i}]`, visit));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) walkJsonStrings(v, path ? `${path}.${k}` : k, visit);
  }
}

function checkComposeLintHazards(root, fail) {
  const uiFiles = listFiles(root, 'android/app/src/main/java/com/lichtcui/pokelauncher/ui', ['.kt']);
  if (uiFiles.length < 10) {
    fail(`Compose 护栏：ui 目录只扫到 ${uiFiles.length} 个 .kt（路径写错了？），拒绝静默通过`);
    return;
  }
  // 不能只匹配字面量 `Modifier.then(`：实际写法常是 `modifier.then(...)` / `m.then(...)`，
  // 在 UI 目录里 `.then(` 只可能是 Modifier 链（注释与字符串已抹掉，不会误伤说明文字）。
  const thenRe = /\.\s*then\s*\(/g;
  const extRe = /\bfun\s+(?:[A-Za-z_$][\w$.]*\.)?Modifier\s*\.\s*[A-Za-z_$][\w$]*\s*\(/g;
  for (const file of uiFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, false);
    for (const [re, what] of [
      [thenRe, '`Modifier.then(...)`'],
      [extRe, '自定义 `fun Modifier.xxx()` 扩展'],
    ]) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(code)); ) {
        fail(
          `Compose lint 护栏：${file}:${lineOf(code, m.index)} 用了${what}（${lineText(raw, m.index)}）\n` +
            '    本机 compose lint 遇到这两者会 NoClassDefFoundError，直接让 :app:lintDebug 失败。\n' +
            '    改用 if/else 选择 Modifier，或把复用逻辑写成 @Composable / 本地 val。'
        );
      }
    }
  }
}

function checkBannedCheatWording(root, fail) {
  const word = '作弊';
  const files = [
    ...listFiles(root, 'entry/src/main/ets', ['.ets']),
    ...listFiles(root, 'android/app/src/main/java', ['.kt']),
    ...listFiles(root, 'shared/js', ['.js']),
  ];
  // 源码：抹掉注释、保留字符串 —— 注释里说明「不要出现某字样」可以留，用户能看到的字符串不行
  for (const file of files) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, true);
    let i = code.indexOf(word);
    while (i >= 0) {
      fail(
        `审核文案护栏：${file}:${lineOf(code, i)} 出现禁用字样「${word}」（${lineText(raw, i)}）\n` +
          '    用户可见文案一律叫「参数调整」，不得出现该字样（应用商店审核风险）。\n' +
          '    错误提示 / 通知 / 资源字符串同样算；代码与注释也建议统一用「参数调整」。'
      );
      i = code.indexOf(word, i + word.length);
    }
  }
  // shared/** 里的 JSON 数据（legal / ui / cheats / cases 等）：只扫字符串值，不扫 key
  const jsonFiles = listFiles(root, 'shared', ['.json']);
  for (const file of jsonFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      continue; // JSON 语法错误由 gen-shared 自己的解析报错
    }
    walkJsonStrings(data, '', (value, path) => {
      if (value.includes(word)) {
        fail(`审核文案护栏：${file} 的 ${path} 含有禁用字样「${word}」（${JSON.stringify(value).slice(0, 120)}）\n    用户可见文案一律改叫「参数调整」。`);
      }
    });
  }
}

function checkPendingUpdateOwnership(root, fail) {
  const etsFiles = listFiles(root, 'entry/src/main/ets', ['.ets']);
  const etsAllowed = new Set(['entry/src/main/ets/pages/Index.ets', 'entry/src/main/ets/pages/Settings.ets']);
  const etsIndex = 'entry/src/main/ets/pages/Index.ets';
  let etsConsumes = false;
  for (const file of etsFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, true);
    if (!code.includes('pendingUpdate')) continue;
    if (!etsAllowed.has(file)) {
      fail(
        `pendingUpdate 归属护栏：${file} 引用了 pendingUpdate，但它只允许出现在\n` +
          '    pages/Index.ets（首页消费）与 pages/Settings.ets（设置页置位）。\n' +
          '    多一处消费会重复发起下载（下载链只保留首页一份实现）。'
      );
    }
    const consume = /\bAppStorage\s*\.\s*get(?:<[^>]+>)?\s*\(\s*['"]pendingUpdate['"]\s*\)/g;
    for (let m; (m = consume.exec(code)); ) {
      if (file !== etsIndex) {
        fail(
          `pendingUpdate 归属护栏：${file}:${lineOf(code, m.index)} 读取了 AppStorage('pendingUpdate')；\n` +
            '    只有首页 Index.ets 可以消费该标记（设置页只能 setOrCreate(true)）。'
        );
      } else {
        etsConsumes = true;
      }
    }
  }
  if (!etsConsumes) {
    fail(`pendingUpdate 归属护栏：${etsIndex} 里找不到 AppStorage.get('pendingUpdate')，首页不再消费该标记（设置页置位后会无人处理）`);
  }

  const ktFiles = listFiles(root, 'android/app/src/main/java', ['.kt']);
  const ktHomeScreen = 'android/app/src/main/java/com/lichtcui/pokelauncher/ui/HomeScreen.kt';
  const ktController = 'android/app/src/main/java/com/lichtcui/pokelauncher/ui/SpikeController.kt';
  const ktAllowed = new Set([ktHomeScreen, ktController]);
  let ktConsumes = false;
  for (const file of ktFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, false);
    if (!/\bpendingUpdate\b/.test(code)) continue;
    if (!ktAllowed.has(file)) {
      fail(
        `pendingUpdate 归属护栏：${file} 引用了 pendingUpdate，但它只允许出现在\n` +
          '    ui/SpikeController.kt（声明 / 置位）与 ui/HomeScreen.kt（首页消费）。\n' +
          '    多一处消费会重复发起下载（下载链只保留首页一份实现）。'
      );
    }
    const dotted = /\.\s*pendingUpdate\b/g;
    for (let m; (m = dotted.exec(code)); ) {
      if (file !== ktHomeScreen) {
        fail(
          `pendingUpdate 归属护栏：${file}:${lineOf(code, m.index)} 读取了 pendingUpdate；\n` +
            '    只有首页 HomeScreen.kt 可以消费该标记（SpikeController 只负责声明与置位）。'
        );
      } else {
        ktConsumes = true;
      }
    }
  }
  if (!ktConsumes) {
    fail(`pendingUpdate 归属护栏：${ktHomeScreen} 里找不到 controller.pendingUpdate 的消费逻辑（设置页置位后会无人处理）`);
  }
}

function checkAndroidWebViewRuntime(root, fail) {
  const ktFiles = listFiles(root, 'android/app/src/main/java', ['.kt']);
  if (ktFiles.length < 30) {
    fail(`WebView 护栏：安卓主源码只扫到 ${ktFiles.length} 个 .kt，拒绝静默通过`);
    return;
  }
  for (const file of ktFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, false);
    const re = /\.\s*onPause\s*\(/g;
    for (let m; (m = re.exec(code)); ) {
      fail(
        `WebView 护栏：${file}:${lineOf(code, m.index)} 调用了 .onPause()（${lineText(raw, m.index)}）\n` +
          '    切后台只能静音（PokeWebView 的 lifecycle observer → setWebAudioMuted），\n' +
          '    不能调 WebView.onPause()：会冻住 Phaser 计时器，回前台追帧 / 卡顿。'
      );
    }
  }

  const webViewFile = 'android/app/src/main/java/com/lichtcui/pokelauncher/web/PokeWebView.kt';
  const webViewRaw = read(root, webViewFile);
  if (webViewRaw === null) {
    fail(`WebView 护栏：找不到 ${webViewFile}`);
    return;
  }
  const webView = stripSource(webViewRaw, false);
  if (!/\bif\s*\(\s*WebViewFeature\s*\.\s*isFeatureSupported\s*\(\s*WebViewFeature\s*\.\s*MUTE_AUDIO\s*\)\s*\)/.test(webView)) {
    fail(
      `WebView 护栏：${webViewFile} 里 \`WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)\` 不在 if 条件里。\n` +
        '    必须写成 `if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) { ... }`：\n' +
        '    写成局部变量会让 lint 的 RequiresFeature 检查失效；同时必须保留 else 的 game.sound.mute 降级分支。'
    );
  }
  if (!/WebViewCompat\s*\.\s*setAudioMuted\s*\(/.test(webView)) {
    fail(`WebView 护栏：${webViewFile} 缺少 WebViewCompat.setAudioMuted(...)（支持 MUTE_AUDIO 时的主路径）`);
  }
  if (!/\bmuteFallbackScript\s*\(/.test(webView)) {
    fail(
      `WebView 护栏：${webViewFile} 缺少 muteFallbackScript(...) 降级分支（旧 WebView 不支持 MUTE_AUDIO 时必须注入 game.sound.mute）`
    );
  }
  const stateFile = 'android/app/src/main/java/com/lichtcui/pokelauncher/ui/GameState.kt';
  const stateRaw = read(root, stateFile) || '';
  if (!/fun\s+muteFallbackScript\s*\(/.test(stateRaw) || !stateRaw.includes('window.__pkGame') || !stateRaw.includes('sound.mute')) {
    fail(
      `WebView 护栏：${stateFile} 的 muteFallbackScript 不完整（需要读 window.__pkGame 的 sound.mute）。\n` +
        '    引导脚本把 Game 挂到 __pkGame；删掉这个降级分支会让旧 WebView 后台静音失效。'
    );
  }
}

function checkAndroidLogTag(root, fail) {
  const ktFiles = listFiles(root, 'android/app/src/main/java', ['.kt']);
  const logRe = /\bLog\s*\.\s*[vidwe]\s*\(\s*([^,\n)]+?)\s*,/g;
  let calls = 0;
  for (const file of ktFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, true);
    logRe.lastIndex = 0;
    for (let m; (m = logRe.exec(code)); ) {
      calls += 1;
      if (m[1].trim() !== 'Const.TAG') {
        fail(
          `日志 tag 护栏：${file}:${lineOf(code, m.index)} 的 Log 调用第一个参数是 \`${m[1].trim()}\`，不是 Const.TAG\n` +
            '    所有安卓日志统一走 Const.TAG（= "PokeLauncher"），否则 `adb logcat -s PokeLauncher` 抓不到。'
        );
      }
    }
  }
  if (calls === 0) fail('日志 tag 护栏：安卓主源码里一个 Log 调用都没扫到（扫描路径或正则失效）');
  const constKt = read(root, 'android/app/src/main/java/com/lichtcui/pokelauncher/core/Const.kt');
  if (constKt === null || !/const\s+val\s+TAG\s*=\s*"PokeLauncher"/.test(constKt)) {
    fail('日志 tag 护栏：core/Const.kt 的 TAG 必须是 "PokeLauncher"（与鸿蒙日志 tag 对齐，日志过滤命令也认它）');
  }
}

function checkAndroidStorageRedLines(root, fail) {
  const ktFiles = listFiles(root, 'android/app/src/main/java', ['.kt']);
  const cacheRe = /\b(?:cacheDir|getCacheDir|getExternalCacheDir)\b/g;
  const wipeRe = /\b(?:clearStorage|deleteAllData)\s*\(/g;
  for (const file of ktFiles) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, false);
    for (const [re, what] of [
      [
        cacheRe,
        '访问 cacheDir / getCacheDir / getExternalCacheDir（系统「清除缓存」会清掉持久化数据）',
      ],
      [
        wipeRe,
        '调用 clearStorage / deleteAllData（会连 WebView 的 localStorage 存档一起删除）',
      ],
    ]) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(code)); ) {
        const fix =
          re === cacheRe
            ? '    持久化数据（存档快照 / 下载分片 / APK）一律放 filesDir 或 getExternalFilesDir；仅临时缓存才用 cacheDir。'
            : '    清 WebView 缓存只走 web/WebCache.kt 的 WebView.clearCache(true)（主线程），不能用 clearStorage / deleteAllData。';
        fail(`存储红线护栏：${file}:${lineOf(code, m.index)} ${what}\n${fix}`);
      }
    }
  }
  const webCache = read(root, 'android/app/src/main/java/com/lichtcui/pokelauncher/web/WebCache.kt');
  if (webCache === null || !/\.clearCache\s*\(\s*true\s*\)/.test(webCache)) {
    fail('存储红线护栏：web/WebCache.kt 里找不到 clearCache(true)（清游戏资源缓存必须走它）');
  }
}

function checkAndroidNoMaterialIcons(root, fail) {
  const configs = ['android/gradle/libs.versions.toml', 'android/app/build.gradle.kts'];
  for (const file of configs) {
    const raw = read(root, file);
    if (raw === null) continue;
    if (/material[-.]icons/.test(raw)) {
      fail(
        `图标护栏：${file} 引了 material-icons；本项目图标一律用文字字形（"‹" / "⚙" 等），\n` +
          '    不引图标库（libs.versions.toml 里没有这个依赖）。'
      );
    }
  }
  for (const file of listFiles(root, 'android/app/src/main/java', ['.kt'])) {
    const raw = read(root, file);
    if (raw === null) continue;
    const code = stripSource(raw, false);
    const re = /\b(?:Icons\s*\.|androidx\s*\.\s*compose\s*\.\s*material\s*\.\s*icons\b)/g;
    for (let m; (m = re.exec(code)); ) {
      fail(
        `图标护栏：${file}:${lineOf(code, m.index)} 用了 material-icons / Icons.*；\n` +
          '    本项目图标一律用文字字形（或自绘），不引图标库。'
      );
    }
  }
}

function checkBuildProfileSdk(root, fail) {
  const file = 'build-profile.json5';
  const raw = read(root, file);
  if (raw === null) {
    fail(`SDK 护栏：找不到 ${file}（鸿蒙工程根配置）`);
    return;
  }
  const checks = [
    [
      /"compatibleSdkVersion"\s*:\s*"5\.0\.0\(12\)"/,
      '`compatibleSdkVersion` 必须是 "5.0.0(12)"',
      '不要把它抬到 24：代码里多处以 deviceInfo.sdkApiVersion 对 API 12~21 的新特性做运行时兜底（见 docs/app-update.md），抬高会丢掉低版本兼容。确需修改请同步更新 scripts/guardrails.mjs 与文档。',
    ],
    [
      /"targetSdkVersion"\s*:\s*"6\.1\.1\(24\)"/,
      '`targetSdkVersion` 必须是 "6.1.1(24)"',
      '目标 SDK 与真机 / 兼容性验证基线绑定；确需修改请同步更新 scripts/guardrails.mjs 与文档。',
    ],
  ];
  for (const [re, want, why] of checks) {
    if (!re.test(raw)) fail(`SDK 护栏：${file} 里 ${want}。\n    ${why}`);
  }
}

/**
 * 跑全部项目护栏，返回问题列表（空数组 = 全过）。
 * 注入 `fail` 收集消息，方便 `gen-shared.mjs` 与独立 CLI 共用同一套报错格式。
 */
export function checkGuardrails(root = DEFAULT_ROOT) {
  const problems = [];
  const fail = (msg) => problems.push(msg);
  checkComposeLintHazards(root, fail);
  checkBannedCheatWording(root, fail);
  checkPendingUpdateOwnership(root, fail);
  checkAndroidWebViewRuntime(root, fail);
  checkAndroidLogTag(root, fail);
  checkAndroidStorageRedLines(root, fail);
  checkAndroidNoMaterialIcons(root, fail);
  checkBuildProfileSdk(root, fail);
  return problems;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = checkGuardrails();
  if (problems.length) {
    console.error(`\n✗ 项目护栏检查失败（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('✓ 项目护栏检查通过：Compose lint / 文案 / pendingUpdate / WebView / 日志 tag / 存储 / 图标 / SDK');
}
