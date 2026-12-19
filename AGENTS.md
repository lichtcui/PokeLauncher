# AGENTS.md

本仓库有**两个独立 App**：HarmonyOS NEXT 原生 HAP（ArkTS，`entry/`，App 名 **PokeRogue**）与 Android（Kotlin + Compose，`android/`）；bundle / applicationId 都是 `com.lichtcui.pokelauncher`。两端只共享 [`shared/`](./shared/README.md)（由 `scripts/gen-shared.mjs` 生成源码）。用户说明见 [`README.md`](./README.md)，专题文档见 §7。

## 0. 工作原则：信任倒金字塔

规则按「可执行程度」从底向上排：**架构 / API 消除问题 > 编译器 / 类型 / lint / 测试 / 构建期校验 > 运行时验证 > 文字约定（本文件）**。

- 能靠确定性检查拦住的事，**不要只写进 AGENTS.md**——写在文档里不会让错误变红。新增约束优先做进 `scripts/guardrails.mjs`、`gen-shared.mjs` 校验、单测或编译期错误；报错必须写清「位置 + 为什么 + 怎么改」，它就是 agent 的修复提示。
- 现有确定性护栏、运行方式与「哪些事自动化不了」见 [`docs/guardrails.md`](./docs/guardrails.md)。改红线时同步改对应检查与文档。
- 一条命令跑自动校验：`node scripts/verify.mjs`（Node 护栏 / 鸿蒙向量 + 安卓单测 / lint；`--node-only` 秒级）。CI 见 [`.github/workflows/verify.yml`](./.github/workflows/verify.yml)。**真机闭环不在自动校验里**，不能拿它代替真机证据。

## 1. 通用 HarmonyOS 操作 → 用 skill

| 场景 | skill |
| --- | --- |
| `hvigorw` 编译失败；Node / SDK / Java / Hvigor 环境诊断 | `harmonyos-build-doctor` |
| 接手项目、只读基线审计（Git / 构建 / 模块 / SDK / 签名） | `harmonyos-project-audit` |
| 签名配置（`signingConfigs`、凭据边界、Git 安全） | `harmonyos-release-signing` |
| 发布前产物独立校验（`hap-sign-tool` / SHA-256 / 冒烟） | `harmonyos-release-check` |
| ArkTS/ArkUI/NDK API 查询、DevEco Studio / 模拟器、`hdc`/`uitest`/`aa`/`bm`/`hilog`/`hidumper`、ArkWeb DevTools | `harmony-next` |

skill 已随仓库放在 [`.agents/skills/`](./.agents/skills/)（Codex / pi 自动发现）。项目专属 `harmony-device-run` 由 `.harmony-skill.env` 渲染；改构建 / 安装 / 日志命令后跑 `~/Documents/skills.harmony/setup-codex.sh --force .`。换机器缺 `.agents/skills/` 时按通用 HarmonyOS 流程处理。

## 2. 构建、真机闭环与提交

### 鸿蒙（HAP）

- 产物：`entry/build/default/outputs/default/entry-default-signed.hap`。bundle 固定 `com.lichtcui.pokelauncher`（改 bundle = 换沙箱 = 丢存档）。
- **每次改完代码都必须走完「编译 → 安装 → 重启 → 截图观察」闭环**；只编译不安装，设备上跑的是旧版本，会误判「改动没生效」。没有设备时明确说明验证缺口，别声称真机已生效。
- ⚠️ `build-profile.json5` 的 `compatibleSdkVersion = "5.0.0(12)"`、`targetSdkVersion = "6.1.1(24)"`（本机 SDK API 26，真机 API 24）。**不要按旧文档把 `compatibleSdkVersion` 抬到 24**：代码里多处用 `deviceInfo.sdkApiVersion` 对 API 12~21 的新特性做运行时兜底（见 [`docs/app-update.md`](./docs/app-update.md)），抬高会丢低版本兼容。此值已由 `guardrails.mjs` 钉住；报「sdk version 不匹配」先查这里。
- 命令行 debug 构建（最快）：

  ```bash
  export DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk
  export PATH="/Applications/DevEco-Studio.app/Contents/tools/node/bin:/Applications/DevEco-Studio.app/Contents/tools/ohpm/bin:$PATH"
  HVIGOR=/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin/hvigorw
  HDC=/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc
  "$HVIGOR" assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
  ```

  改动涉及 release 混淆时另跑 `-p buildMode=release` 并真机回归。发布 App Pack 用 `scripts/build-release-app.sh`（另有 `harmonyos-release-*` skill）。

### Git / 签名

- **绝不提交** `build-profile.json5` 的签名信息、`signature/`、`local.properties`、`.idea/`、`.hvigor/`、`build/`。
- `build-profile.json5` 已设 **`skip-worktree`**（`git ls-files -v` 显示 `S`）：仓库保存干净版（`signingConfigs: []`），本地 DevEco 写入的签名被 git 忽略（`git status` 不显示，正常）。确需修改时：

  ```bash
  git update-index --no-skip-worktree build-profile.json5   # 解除
  # ... 修改并 commit ...
  git update-index --skip-worktree build-profile.json5      # 恢复
  ```

- 首次用 DevEco Studio 打开并 Sync 会生成 `hvigorw`、`hvigor/hvigor-wrapper.js`、`local.properties`（不入库）。本地签名缺失时在 DevEco `File > Project Structure > Signing Configs` 勾自动签名重新生成。
- 两个远端：`origin`（Gitee，App 自更新清单 `version.json` 从它读）与 `github`（GitHub 主页 / Issue / 文档）。**每个提交都推到两边**：`git push origin master && git push github master`（或 `git push both master`）。GitHub HTTPS 可能不稳 / 被墙，重试即可，但**至少要保证 Gitee 推上去了**（自更新依赖它）。
- **提交前先编译通过并过真机验证**。

## 3. 跨端共享与代码约定

### shared/**：生成，不是引用

鸿蒙 ArkTS 与安卓 Kotlin **没有共同运行时**（KMP 不支持 OHOS target），两端能共享的只有 JS 字符串、注册表、文案与映射表。`scripts/gen-shared.mjs` 从 `shared/**` 生成 **14 个文件**（每端 7 个：`Cheats` / `SharedJs` / `LegalText` / `Mime` / `SharedUi` / `Theme` + 测试用 `Cases.gen.ets` / `CasesGen.kt`）。**生成物一律不要手改**；改 `shared/**` 后跑 `node scripts/gen-shared.mjs`。`hvigorfile.ts` 的 `checkSharedCode` 插件与 Gradle `:app:checkSharedCode`（`preBuild`）都会跑 `node scripts/gen-shared.mjs --check`，不一致直接构建失败；发布脚本也会再跑一次。

| 改什么 | 改哪里 / 要点 |
| --- | --- |
| 法律页正文 | `shared/legal.json`：两端措辞差异只能写进 `placeholders`（两端 key 必须同名同用）；中文接拉丁空格 `spaceAfterDe` / `spaceAfterZai` 别清理 |
| 扩展名 → MIME | `shared/mime.json`：小写扩展名、不含点；`js` 必须 `text/javascript`（生成器硬断言，错则白屏） |
| 两端同一句用户文案 / 展示常量 | `shared/ui.json`：只收两端都会渲染的唯一一句话（不收平台差异措辞、单端阶段、动态拼接句）；`--check` 反向要求业务代码引用生成物且不许再内联 |
| 视觉令牌（颜色） | `shared/theme.json`：语义名 → hex + 安卓 Material3 亮色角色映射（角色必须写全，否则组件默默变紫）。**业务代码不许写死颜色**（`'#RRGGBB'` / `Color(0x…)` / `Color.White` 等），每个令牌都必须被真的引用（僵尸令牌也报错）。写新色前先确认不是已有语义的别名——`background` / `surface` / `onBrand` / `onScrim` 都是白，**刻意不合并**。**选令牌按语义**：`textSecondary #888888` / `textMuted #666666` / `textBody #555555` / `textTertiary #999999` 各不相同，别一把梭 `onSurfaceVariant` |
| 纯函数行为向量 | `shared/cases/*.json`（paths / format / version / http / download / cheat）：两端测试遍历同一套期望值，**不要在测试里再手写一份**（`--check` 会拦）。`paths.expect = null` = 应拒绝。鸿蒙 `Text.fontColor` 必须显式写（否则走框架默认 `#313131`，令牌层管不到）；安卓不许 `MaterialTheme.colorScheme.*`、根组件必须 `Surface(color = THEME.…)`、`AlertDialog` 的 `confirmButton`/`dismissButton` 必须钉色、根组件必须调 `ApplyPageStatusBar(gamePageActive = …)`——以上均由 `checkThemeUsage` / `checkAndroidColorRoles` 自动拦 |
| 参数调整（cheat） | 新增条目只改 `shared/cheats.json` + 新增 `shared/js/cheats/<id>.js`，然后生成；两端注册表 / UI / 状态 / 注入自动生效。声明 `param` 必须真的读 `__CHEAT_PARAMS__.<id>`；`shared/js` 里禁 `$` `"""` 反引号（会破坏 Kotlin raw string / ArkTS 模板串）。数值夹紧 / 滑块吸附 / labels / 单位拼接只在两端 `CheatFormat` 各实现一次，别内联回 `CheatState` 或页面 |
| JS 桥 / 虚拟端点 / 注入链 | `PokeSaveGuard` 对象名与方法集合、`/__cheats__.js`、`__CHEAT_PARAMS__`、注入顺序 **存档守卫 → 参数调整 → 引导/canvas 补丁** 是三方契约，`checkJsBridgeContract` 对账（含安卓 `@JavascriptInterface` ↔ JS 调用方 ↔ `BRIDGE_METHODS` ↔ `proguard-rules.pro`）。`window.Phaser` 的属性描述符只能由 `/__pk_boot.js` 持有（参数调整只往 `window.__pkGameHooks` 压回调）；`x = x || []` 复用数组。漏一处 = 静默失效 |
| 手写清单 `version.json` | 发版第 2 步手写；`--check` 校验键名被某端解析器认识、`minVersionCode ≤ versionCode`、写了 `android*` / `apkUrl` 必须有 `androidVersionCode` + `androidVersionName`、URL 带协议。版本号要与 `AppScope/app.json5` 和安卓 Gradle 对齐：清单落后直接失败，超前只提示，同版本号则 `versionName` 必须一致。**安卓只认 `android*` 字段**，缺 `androidVersionCode` 显示「安卓版暂未发布」，绝不拿鸿蒙 `versionCode` 比 |
| release 混淆白名单 | 鸿蒙 `entry/build-profile.json5` 已开混淆。新增 `JSON.parse(...) as T` 字段（含嵌套）或 `javaScriptProxy` 的 `methodList` 必须加进 `entry/obfuscation-rules.txt` 的 `-keep-property-name`；`checkHarmonyKeepList` 会从源码递归收集对账，漏了 release 包静默读不到值。未开 `-enable-filename-obfuscation`（会破坏 `main_pages.json` 静态路由）。安卓 R8 见 §6 |

**持久化红线**：鸿蒙存档是 Web `localStorage`，物理落 `<沙箱>/cache/web/`，会被「清除缓存」清掉；`model/SaveGuard.ets` 会镜像到 `files/saves/` 并自动回填。**任何需要持久化的数据都不要放 `cache/`**，放 `files/`。

**鸿蒙代码**：

- ArkTS 严格模式：不要 `any`；`fileIo` 没有 `writeFileSync`（用 `openSync`+`writeSync`+`closeSync`）；`getHostContext()` 返回 `Context | undefined` 要判空。
- UI 文案 / 布局：首页各状态视图在 `components/LauncherViews.ets`，下载 / 解压业务在 `model/LauncherSession.ets`（页面只渲染 + 状态回写），动画与阶段枚举 / 时长在 `components/PokeballLoader.ets`，设置页在 `pages/Settings.ets` 的 `build()`。
- **ArkUI 坑**：`@Builder` 的**值参数**不会触发重渲染；动态文案直接在 `build()` 读 `@State`（见 `Settings.ets`「检查更新」「删除本地数据」行），需要随状态刷新用 `@Component` + `@Prop`。
- 新增静态资源放 `entry/src/main/resources/base/media/`，引用 `$r('app.media.xxx')`。
- 日志 tag 见 [`docs/device-cli.md`](./docs/device-cli.md)；调试开关在 `common/Const.ets`：`DEBUG_UI` 默认 `false`（true 才开 ArkWeb 远程调试），`FORCE_WILL_READ_FREQUENTLY` 默认 `true`（强制 2D canvas CPU 后备）。

## 4. 真机像素对账（视觉改动必过）

令牌层只证明「源码里写的是同一个值」，不证明「真机渲染就是那个值」——两端各翻过车（鸿蒙 `Text` 不写 `fontColor` 走 `#313131`；安卓 `Text` 不写 `color` 且没包 `Surface` 时是纯黑 `#000000`），**两次都是真机像素对账才发现的**。

```bash
# 安卓：uiautomator dump（XML）+ screencap（PNG）
$ADB exec-out screencap -p > /tmp/pk/home.png
$ADB shell uiautomator dump /sdcard/ui.xml && $ADB pull /sdcard/ui.xml /tmp/pk/home.xml
node scripts/sample-screenshot-colors.mjs /tmp/pk/home.png --dump /tmp/pk/home.xml \
  --exact --match 离线资源已就绪 --expect textPrimary --match 诊断 --expect textTertiary

# 鸿蒙：uitest dumpLayout（JSON）+ screenCap（同一套脚本；bounds 坐标一致）
$HDC shell uitest dumpLayout -p /data/local/tmp/ui.json -a && $HDC file recv /data/local/tmp/ui.json /tmp/pk/ui.json
$HDC shell uitest screenCap -p /data/local/tmp/s.png && $HDC file recv /data/local/tmp/s.png /tmp/pk/s.png
node scripts/sample-screenshot-colors.mjs /tmp/pk/s.png --dump /tmp/pk/ui.json --all
```

- 截图**必须无损 PNG**（`snapshot_display` 的 JPEG 会把 `#DA3838` 偏成 `#DA3738`）；判据取「非背景的最暗够量簇」而非众数；`--match` 是子串匹配（`设置` 会同时命中「运行设置」），精确比对加 `--exact`，含空格文案加引号；`--expect` 认令牌名（`theme.json` + `ui.json`）、`#RRGGBB` 与裸 `RRGGBB`（`--expect 484050`，shell 会吞 `#` 后内容）。文字色与整区纯色两路判定都不中才退出 1。
- **不做像素判据的元素**：半透明令牌（`scrim` / `scrimLight` / `scrimHeavy` / `gamePanel`）会被下层叠色、被 `.alpha()` 淡出的控件（如游戏页返回按钮 3s 后 `0.2f`）、被 dump 截断的碎片节点（宽/高 < 8px）——脚本会标注跳过 / 不适用，别当色值 bug。
- **设备坑**：灭屏时 `uiautomator dump` / `run-as` 会挂死，先 `$ADB shell input keyevent KEYCODE_WAKEUP`（或查 `dumpsys power`）。部分设备 adb shell 长输出会被吞，取证尽量写成脚本文件，只打印退出码 / 极短 token。

## 5. 测试（ohosTest，跑在真机）

测试在 `entry/src/ohosTest/ets/test/`（hypium，依赖在根 `oh-package.json5` 的 `devDependencies`）。**新增套件要在 `List.test.ets` 注册**；只放纯函数 / 无副作用逻辑。当前套件：`LocalHttpServer.test.ets`（路径 + `Cache-Control` 向量）/ `Format.test.ets`（格式化 + NaN·Infinity 边角）/ `GameRepository.test.ets`（版本比较 + MIME 表）/ `CheatFormat.test.ets`（参数取值 / 展示 + 非有限值）/ `LegalText.test.ets`（法律页正文）。判据一律来自 `shared/` 同一套向量，别在测试里再抄期望值。

```bash
"$HVIGOR" assembleHap --mode module -p module=entry@ohosTest -p product=default -p buildMode=debug --no-daemon
"$HDC" install -r entry/build/default/outputs/default/entry-default-signed.hap
"$HDC" install -r entry/build/default/outputs/ohosTest/entry-ohosTest-signed.hap
"$HDC" shell aa test -b com.lichtcui.pokelauncher -m entry_test -s unittest OpenHarmonyTestRunner -s timeout 60000
# 通过判据：输出 OHOS_REPORT_RESULT: ... Failure: 0, Error: 0
```

无设备时跑 `node scripts/check-harmony-vectors.mjs`（paths / format / version / cache / mime / cheat，`--check` 会自动调用）——它是**替代证据，不是 ohosTest 的替代品**；真机在手仍要跑 `entry@ohosTest`。像素 / 真机日志排查见 [`docs/device-cli.md`](./docs/device-cli.md)、[`docs/debugging.md`](./docs/debugging.md)、[`docs/troubleshooting.md`](./docs/troubleshooting.md)。

## 6. 安卓版（`android/`）

独立 Gradle 工程（不在 HAP 编译范围）。功能 **P0–P4 代码已完成**，但**都还没在真机上跑过判据**（本机也无模拟器）。完整方案、分期与真机判据见 [`docs/android-port.md`](./docs/android-port.md)；**无真机不下结论**，真机验收按该文档 §4.4 执行（`adb install -r` → 截图读悬浮面板指标，`adb logcat -s PokeLauncher`）。

```bash
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home
export ANDROID_HOME=/usr/local/share/android-commandlinetools
export PATH="$JAVA_HOME/bin:$PATH"
cd android
./gradlew assembleDebug          # → app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest      # JVM 纯函数单测（含 shared/cases 向量与手写边角）
./gradlew :app:lintDebug         # 需 0 error（MissingPermission / NewApi / RequiresFeature 等）
```

改 `android/` 前**必读**完整红线清单 [`docs/android-rules.md`](./android-rules.md)（端口 / 存储 / 下载触发 / R8 / 断点续传 / 注入链 / 参数调整 / 纯函数状态机 / WebView 静音 / 导出 / FileProvider / 自更新 / Compose 扩展）。能自动判定的已由护栏 / 单测 / lint 拦住，其余按清单执行。

- **端口固定 18787，绝不回退**；**`keystore.properties` / `*.jks` / `*.keystore` 绝不入库**；**下载只能由用户操作启动**（API 34+ 禁止后台自拉 `dataSync` 前台服务）。这三条没有自动兜底，违反前先读清单。
- **无真机不下结论**：真机验收按 [`docs/android-port.md`](./android-port.md) §4.4。

## 7. 专题文档

| 文档 | 内容 |
| --- | --- |
| [`docs/guardrails.md`](./docs/guardrails.md) | 确定性护栏清单、自动校验命令、新增约束的做法、自动化不了的边界 |
| [`docs/architecture.md`](./docs/architecture.md) | 目录结构、运行原理、关键行为 |
| [`shared/README.md`](./shared/README.md) | 跨端共享机制、生成物清单、各护栏的来龙去脉与验证记录 |
| [`docs/cheats.md`](./docs/cheats.md) | 参数调整框架、新增条目 |
| [`docs/app-update.md`](./docs/app-update.md) | 应用自更新能力边界、实现、发版流程 |
| [`docs/device-cli.md`](./docs/device-cli.md) | 本 App 日志 tag 与抓日志要点 |
| [`docs/debugging.md`](./docs/debugging.md) | 游戏 WebView DevTools 调试前置条件 |
| [`docs/troubleshooting.md`](./docs/troubleshooting.md) | 常见问题（仅项目特有） |
| [`docs/android-rules.md`](./docs/android-rules.md) | 安卓版完整红线清单（改 `android/` 前必读） |
| [`docs/android-port.md`](./docs/android-port.md) | 安卓方案、分期计划、关键坑与真机验收判据 |
