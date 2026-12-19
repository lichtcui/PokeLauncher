# 安卓版红线清单

> 改 `android/` 前先读本清单；能自动判定的规则已由 `scripts/guardrails.mjs`、`gen-shared --check`、单测与 lint 拦住（见 [`guardrails.md`](./guardrails.md)）。操作手册与构建命令见 [`../AGENTS.md`](../AGENTS.md)，完整方案 / 分期 / 真机判据见 [`android-port.md`](./android-port.md)。

- **端口固定 18787，绝不回退**：localStorage 以 origin 为键，换端口 = 丢存档（同鸿蒙）。
- **持久化**：存档在 WebView `localStorage`；清理只走 `WebView.clearCache(true)`（须主线程，统一 `web/WebCache.kt`），**绝不用 `clearStorage` / `deleteAllData()`**。任何持久化数据（存档镜像 `filesDir/saves/` / 下载分片 / APK）都不放 `cacheDir`；分片放 `filesDir` 或 `getExternalFilesDir`。资源包版本变了要清一次缓存（偏好键 `lastCachedGameVersion`，覆盖后台服务装完但游戏页从未打开的时机）。
- **下载只能由用户操作启动**：targetSdk 35 下 API 34+ 禁止后台自拉 `dataSync` 前台服务（`ForegroundServiceStartNotAllowedException`）。不在开机 / 启动 / 定时里自动开下，只显示「未完成下载」提示由用户点。
- **`keystore.properties` / `*.jks` / `*.keystore` 绝不入库**（已在 `android/.gitignore`，同 `signature/` 红线）。
- **release 已开 R8**：新增 `@JavascriptInterface` 方法名需同步 `app/proguard-rules.pro`（现有 `@android.webkit.JavascriptInterface <methods>;` 已由生成器对账）；用 `./gradlew assembleRelease` 验证并确认 debug/release dex 行为一致。下载链路 JSON 全部用**字符串字面量**解析（`optString("tag_name")`），不要改成反射 / 序列化框架的「属性名当 key」。
- **断点续传不能拼坏包**：服务端忽略 `Range` 返回 200 时 `setLength(0)` 从头下；只有**下载失败**才换源，解压失败不换源（会白下 507MB）。
- **通用常量对齐**：`core/Const.kt` ↔ 鸿蒙 `common/Const.ets`（端口 / 镜像 / 来源 / 测速参数 / 存储预检系数 2.4·3.2 / 精灵球节奏 / USER_AGENT 白名单）由 `gen-shared --check` 自动对账，改一处必须同步改另一处。
- **`window.Phaser` 属性描述符只能由 `/__pk_boot.js` 持有**；参数调整运行时只往 `window.__pkGameHooks` 压回调。注入顺序固定 **存档守卫 → 参数调整 → 引导脚本**（`server/InjectScripts.kt`，`InjectScriptsTest` 锁住）。
- **参数调整（cheat）**：UI 文案一律「**参数调整**」，不得出现「作弊」字样（审核风险，字符串已由 `guardrails.mjs` 扫描）；两端注册表是生成物；共享 JS 禁 `$`；声明 `param` 必须真的读 `__CHEAT_PARAMS__`；仅当「总开关 && 至少一条启用」才注入 `/__cheats__.js`。参数调整页完全由注册表驱动，**新增条目不改 UI**；总开关在参数调整页顶部（与鸿蒙设置页位置不同），开启前有账号风险确认弹窗，设置页**只加入口行**。
- **持久化偏好用 `core/Prefs.kt`**（SharedPreferences 库名 `pokelauncher_settings`，与鸿蒙一致），**不用 DataStore**：本地 HTTP 服务处理 `/index.html` 时要同步读 `hasAnyEnabled()`。
- **首页状态判定写在 `ui/HomeState.kt` 的纯函数里**（`homeStateOf` / `inFlowOf` / `prepPhaseOf` / `flowTitleOf` …），不要塞回 `@Composable`（无真机 / 模拟器，靠 `HomeStateTest` 锁）。边界：四态优先级 `initializing` → `inFlow` → `gameReady`；**`DownloadPhase.PAUSED` 算「流程中」**（漏算会让暂停后再也点不到「继续」）。
- **本地服务 `Cache-Control` 口径两端同值**：HTML / htm / webmanifest / service-worker 不缓存，其余长缓存一年；扩展名大小写不敏感。期望值在 `shared/cases/http.json`，别各写一份。
- **`SpikeController.installing` 是独立状态**：它和 `busy` 不是一回事（「删除本地数据」也是 busy，绝不能渲染成「正在解压」）。
- **`pendingUpdate` 标记只能由首页消费**（安卓 `ui/HomeScreen.kt` ↔ 鸿蒙 `pages/Index.ets`；下载链只保留首页一份实现，多一处 = 双开下载，`guardrails.mjs` 检查）。通知权限 launcher 在首页；pending 标记由设置页 / controller 置起、首页消费后立刻清掉再启动下载。
- **首页右上角常驻「诊断」按钮 + 设置页「开发者诊断（打靶页）」行**，debug / release 都可见（真机判据要在「刚装好、还没资源」时就能跑到）；设置齿轮 `⚙` 只在就绪态出现。图标一律**文字字形**，不引 `material-icons` / `Icons.*`（`guardrails.mjs` 检查）。
- **`installer.recover()` 只在启动路径（`SpikeController.init`）调用一次**：它会删 / 接管 `stagingDir`，下载服务可能正在同目录解压；别塞进「刷新状态」热路径。首帧状态（未完成下载 / 版本 / 可用空间）一次取回，`initializing = false` 必须等状态全部落定（否则已安装用户会闪一下「未安装」）。
- **游戏页浮层 / 返回按钮判定写在 `ui/GameState.kt` 纯函数（`gameOverlayOf`）**：顺序必须 **错误 > 加载中**（加载失败时 `pageLoaded` 永远 false，写反只看得到「正在载入游戏…」）。返回按钮 `BACK_FADE_MS = 3000` / `BACK_FADED_ALPHA = 0.2f` 与鸿蒙同值；淡出时点一下只唤回、**不退出**（两次点击才返回）。
- **游戏页切后台只静音，不加 `WebView.onPause()`**：`onPause()` 冻住 Phaser 计时器，回前台追帧 / 卡顿（鸿蒙同样只静音）。静音优先 `WebViewCompat.setAudioMuted`，但 `WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)` **必须写在 `if` 条件里**（写成局部变量 lint `RequiresFeature` 会失效），且必须保留 `window.__pkGame.sound.mute` 降级分支；销毁 WebView 前也先静音。以上由 `guardrails.mjs` 与 lint 检查。
- **游戏页右上角打靶指标面板（canvas 补丁 / DOM 载入 / 计时 / 重载 / 退出）是 P0–P2 判据产物，⚠️ 发布前必须挪到 debug 开关后面**（目前 debug/release 都常驻——待办）。返回按钮因此在左上角，别为「对齐鸿蒙」搬回右上角（两个浮控件会互相吃点击）。
- **存档导出（游戏内「导出数据」）主路径是「在页面里拦下载」**（`preventDefault`），不是 `DownloadListener`：游戏用 `URL.createObjectURL` + `<a download>`，部分 WebView 不回调 `onDownloadStart`（症状：点了没反应、无日志）。`DownloadListener` 只作 `blob:` 兜底（`web/DownloadBridge.kt`），两条路径不能双发。
- **导出落盘零权限且文件名 / URL 均不可信**：API 29+ 写 `MediaStore.Downloads`（`IS_PENDING` 两阶段、失败删半成品，分支标 `@RequiresApi(Q)` 否则 lint `NewApi` error）；API 26–28 写 `getExternalFilesDir(DIRECTORY_DOWNLOADS)`；**不申请 `WRITE_EXTERNAL_STORAGE` / `MANAGE_EXTERNAL_STORAGE`**。页面传来的名字过 `DownloadBridge.safeFileName`，拼进 JS 字符串过 `jsStringLiteral`，别信 `download` 属性。
- **Auto Backup 是 include 白名单**（`res/xml/backup_rules.xml` + `data_extraction_rules.xml`）：只备 `sharedpref` + `file/saves`；**不加 `<exclude domain="external">`**（有 include 后其余本来就不备，lint 报 `is not in an included path`）。目录名与 XML include / provider paths 已由 `--check` 对账；这里错一次 = 整个备份失败捎带存档一起丢（游戏包 1.5GB vs 配额 25MB）。
- **`WebChromeClient.onShowFileChooser` 的 `callback` 必须恰好回一次值**：玩家取消、连点、页面销毁都要把上一份用 `null` 结掉（`FileChooserSlot.cancel()`），否则那次文件选择永久挂住（`ui/GameScreen.kt`）。
- **应用内自更新**：`apkUrl` 的 APK 落 `getExternalFilesDir()/apk/`，交系统安装器必须走 `FileProvider`（`file://` 在 API 24+ 会异常 / 被静默拒绝）；`res/xml/provider_paths.xml` 只放行 `apk/` 两个路径且与 `ApkUpdater.apkDir` 一致（多放行 = 送出私有目录读权限；改目录不同步 xml 会 `IllegalArgumentException`）。`REQUEST_INSTALL_PACKAGES` 是常规权限，真正门禁是 `ApkUpdater.canInstall()`（`canRequestPackageInstalls()`）+ `ACTION_MANAGE_UNKNOWN_APP_SOURCES` 精准跳转。APK 下载用 `.part` 两阶段写 + `fd.sync()` → `renameTo` + 体积 ≥ 64KB 与魔数校验（`PK\x03\x04` / `05 06` / `07 08`；镜像 404 HTML 也是 200）；**不开前台服务**，取消用 `@Volatile` 标志逐块检查。
- **自更新阶段判定与按钮文案是同一组纯函数**（`appupdate/ApkUpdate.kt` 的 `apkActionOf` / `apkRowLabel` / `apkRowValue`，`ApkUpdateTest` 锁住），首页弹窗与设置页共用，别各写一份（否则一处可取消、一处重新下载，点两下就双开）。安装器在**根组件**（`ui/RootScreen.kt`）按 `LaunchedEffect(phase, fileName)` 拉起，从安装器返回不重复弹。
- **应用自更新只认 `version.json` 的 `android*` 字段**（`androidVersionCode` / `androidVersionName` / `androidMinVersionCode` / `androidChangelog` / `apkUrl`）：缺 `androidVersionCode` 显示「安卓版暂未发布」，绝不拿鸿蒙 `versionCode` 比；有 `apkUrl` 走应用内下载，没有才退回浏览器打开 `pageUrl`。发版对齐见 [`docs/android-port.md`](./docs/android-port.md) §8。
- **`ui/` 里不要写 `Modifier.then(...)`，也不要声明 `fun Modifier.xxx()` 扩展**：本机 lint 版本下 compose lint 会 `NoClassDefFoundError`，直接弄挂 `:app:lintDebug`（`guardrails.mjs` 检查）。用 if/else 选 Modifier。
- **屏幕方向只在游戏页生效**：偏好存 `core/OrientationPref.kt`（键 `orientation`），根组件 `ApplyPageOrientation` 应用；启动器页面手机恒竖屏、平板跟随系统（与鸿蒙 `WindowHolder` 同口径）。
- **日志统一 tag `PokeLauncher`**（`Const.TAG`，`guardrails.mjs` 要求所有 `Log.*` 第一参用它；`adb logcat -s PokeLauncher`），与鸿蒙日志 tag 对齐。
