# 确定性护栏（会直接把校验 / 构建变红）

> 按「信任倒金字塔」（Lauren Tan / 土豆姐）：可执行约束从底向上分层——**架构/API 消除 > 编译器/类型/lint/测试/构建期校验 > 运行期验证 > 文字约定**。本文件只列「不靠人记、错了会红」的部分；[`../AGENTS.md`](../AGENTS.md) 只保留操作步骤与无法自动判定的判断规则。

## 一条命令跑自动校验

```bash
node scripts/verify.mjs                # Node 护栏 + 鸿蒙向量 + 安卓 JVM 单测 + :app:lintDebug
node scripts/verify.mjs --node-only    # 只跑 Node 部分（秒级，提交前够用）
node scripts/verify.mjs --android-only # 只跑安卓单测 + lint
```

CI 在 [`.github/workflows/verify.yml`](../.github/workflows/verify.yml) 用 JDK 17 + Android SDK 跑同一条命令。**真机判据不在里面**（没有设备不能替代真机证据，见 AGENTS.md）。

## 护栏清单

| 层 / 脚本 | 检查什么 | 错了怎么修 |
| --- | --- | --- |
| `scripts/guardrails.mjs`（由 `gen-shared --check` 调用） | ① `android/.../ui/` 不出现 `Modifier.then(...)` 或 `fun Modifier.xxx()` 扩展（compose lint 会 `NoClassDefFoundError`）；② 源码字符串与 `shared/**/*.json` 不出现「作弊」字样（用户可见文案统一叫「参数调整」）；③ `pendingUpdate` 只允许设置页/SpikeController 置位、首页消费（鸿蒙 `Index.ets` / 安卓 `HomeScreen.kt`）；④ 安卓不调用 `WebView.onPause()`，且保留 `MUTE_AUDIO` 的 `if` 条件判定与 `game.sound.mute` 降级；⑤ 安卓 `Log.*` 第一参必须是 `Const.TAG`（= `PokeLauncher`）；⑥ 安卓不访问 `cacheDir` / 不调用 `clearStorage` / `deleteAllData`，清缓存走 `WebCache.clearCache(true)`；⑦ 安卓不引 `material-icons` / `Icons.*`；⑧ `build-profile.json5` 的 `compatibleSdkVersion = "5.0.0(12)"`、`targetSdkVersion = "6.1.1(24)"`，不许悄悄抬高 | 报错会带 `file:line` + 原因 + 替代写法；按提示改。红线变化时同步更新 `scripts/guardrails.mjs` 与文档 |
| `scripts/gen-shared.mjs --check` | 生成物过期、`shared/` 结构校验（cheats / legal / mime / ui / theme / cases）、共享 JS 可嵌性（禁 `$` `"""` 反引号）、反向防内联（`checkNoInline` / `checkUiUsage` / `checkCaseUsage`）、两端常量对账（端口 / 镜像 / 测速参数 / 存储系数 / 动画节奏 / USER_AGENT 白名单）、JS 桥 / 虚拟端点 / 注入链顺序、手写 `version.json` 结构与版本对齐、鸿蒙 release 混淆 `-keep-property-name` 白名单、安卓备份/FileProvider 白名单、视觉令牌（禁写死颜色 / 僵尸令牌 / 鸿蒙 `Text.fontColor` / 安卓角色与 `Surface` / 弹窗按钮钉色 / `ApplyPageStatusBar`） | 改了 `shared/**` 先跑 `node scripts/gen-shared.mjs`；契约不一致按报错改实现，不要改生成物 |
| `scripts/check-harmony-vectors.mjs` | 把鸿蒙纯函数从 `.ets` 剪出来，在 Node 里喂 `shared/cases/*.json` 的同一套向量（paths / format / version / cache / download / mime / cheat） | 修鸿蒙实现或向量（向量是两端共享期望值）；**没设备时的替代证据，不是 ohosTest 的替代品** |
| 鸿蒙 `hvigorfile.ts` 的 `checkSharedCode` 插件 | 配置阶段强制跑 `node scripts/gen-shared.mjs --check` | 构建前直接失败；按输出修 |
| 安卓 `:app:checkSharedCode`（`preBuild` 依赖） | 同上（`NODE_BIN` 可覆盖 node 路径） | 同上 |
| 安卓 `:app:testDebugUnitTest` | 纯函数逻辑（路径 / 格式化 / 版本 / MIME / 下载源 / 缓存语义 / 参数格式 / HomeState / GameState / 应用更新 / 导出文件名等）遍历 `shared/cases` 向量与手写边角 | 修逻辑或测试；期望值不要另抄一份 |
| 安卓 `:app:lintDebug` | 0 error（`MissingPermission` / `NewApi` / `RequiresFeature` 等），另含 compose lint | 按 lint 提示修；不要压告警 |
| 鸿蒙 `entry@ohosTest`（真机） | 同一套向量 + 法律页文案 + 路径/Cache-Control（`List.test.ets` 注册的 5 个套件） | `Failure: 0, Error: 0` 才算过；命令见 AGENTS.md |
| `scripts/build-release-app.sh` | 发布前显式再跑一次 `gen-shared --check`，签 HAP + App Pack 并 `verify-app` | 修完再发；签名材料不入库 |

## 新增一条约束时

1. 能靠**架构/API 消除**就别加检查（例如让错误写法没有入口）。
2. 不能消除就写成**会失败**的检查：优先纯函数/单测/构建期校验，把报错写成「位置 + 为什么 + 怎么改」——报错就是 agent 的修复提示。
3. 少往 `AGENTS.md` 加口头规定；确实无法自动判定的（真机现象、审核判断、发布流程）才放文档，并写清判据。
4. 反向验证一次：故意改坏 → 确认检查真的变红且提示准确 → 还原。

## 自动化不了的部分（仍需真机 / 人工）

- 鸿蒙真机「编译 → 安装 → 重启 → 截图观察」闭环、像素对账（`scripts/sample-screenshot-colors.mjs`）；
- 安卓 P0–P4 的真机验收（WebView / 下载 / 注入 / 存档导出 / Auto Backup / 应用更新等）；
- 发布签名材料与证书流程（`harmonyos-release-check` / `harmonyos-release-signing` skill）；
- 游戏更新后的注入失效风险（依赖 Phaser 内部方法名）与 UI 观感判断。
