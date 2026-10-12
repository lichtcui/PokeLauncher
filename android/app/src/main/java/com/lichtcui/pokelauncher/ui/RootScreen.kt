package com.lichtcui.pokelauncher.ui

import android.util.Log
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.lichtcui.pokelauncher.appupdate.ApkUpdatePhase
import com.lichtcui.pokelauncher.appupdate.ApkUpdater
import com.lichtcui.pokelauncher.appupdate.UNKNOWN_SOURCES_TEXT
import com.lichtcui.pokelauncher.core.Const

/**
 * 应用根：主题 + 页面路由 + 屏幕方向 + 返回键。
 *
 * 路由用几个布尔量而不是 navigation-compose：页面总数只有六个
 * （首页 / 游戏页 / 设置页 / 参数调整页 / 法律页 / 开发者诊断页），
 * 引库会多一层依赖与混淆面，收益为负。层级关系：
 *
 * ```
 *                                 ┌→ 参数调整页
 * 首页 ─→ 设置页 ─┼→ 法律页
 *   └→ 开发者诊断页   └→ 开发者诊断页
 * 首页 ─→ 游戏页
 * ```
 *
 * 三条不变量：
 * 0. **根组件必须套 `Surface(THEME.background)`**：Compose 的 `Text` 不写 `color` 时取
 *    `LocalContentColor`，而它的兜底是**纯黑**（`0x000000`）——首页那几行不写 color 的标题
 *    在真机上就是这么渲染成 `#000000` 的（鸿蒙那边是 `#333333`）。包一层 Surface 后
 *    兜底变成 `contentColorFor(background) = onBackground = textPrimary`，两端同色。
 * 1. **只有游戏页用「屏幕方向」偏好**（[ApplyPageOrientation]），其余页面手机上恒竖屏；
 *    **游戏页还要把状态栏区域也刷成游戏底色**（[ApplyPageStatusBar]）——两条都是窗口级属性，
 *    都只在游戏页生效，所以并排放在根组件里；
 * 2. **只有一个 [BackHandler]**，其 `when` 分支顺序必须与下面显示用的 `when` 完全一致。
 *    用多个 BackHandler 时，`showCheats` 与 `showSettings` 同时为真会出现
 *    「退出设置却还停在参数调整页」的抢事件问题。
 */
@Composable
fun PokeLauncherApp(controller: SpikeController) {
    PokeTheme {
        var showCheats by remember { mutableStateOf(false) }
        var showSettings by remember { mutableStateOf(false) }
        var showLegal by remember { mutableStateOf(false) }
        var showSpike by remember { mutableStateOf(false) }

        ApplyPageOrientation(gamePageActive = controller.showGame)
        ApplyPageStatusBar(gamePageActive = controller.showGame)

        // 自更新包下载完就交给系统安装器（与当前在哪个页面无关，所以放在根组件）。
        // 键是「阶段 + 文件名」：从安装器返回后阶段不变，不会重复弹安装器（否则会变成死循环）。
        val context = LocalContext.current
        LaunchedEffect(controller.apkState.phase, controller.apkState.fileName) {
            val state = controller.apkState
            if (state.phase != ApkUpdatePhase.READY || state.fileName.isEmpty()) return@LaunchedEffect
            if (ApkUpdater.canInstall(context)) {
                launchApkInstaller(context, state.fileName)
            } else {
                // 没权限时不自动跳设置页：先告诉用户为什么，再由他点一下（避免莫名被带走）
                Toast.makeText(context, UNKNOWN_SOURCES_TEXT, Toast.LENGTH_LONG).show()
                Log.i(Const.TAG, "apk update: install permission missing，file=${state.fileName}")
            }
        }

        BackHandler(
            enabled = controller.showGame || showLegal || showCheats || showSettings || showSpike
        ) {
            when {
                controller.showGame -> controller.exitGame()
                // 参数调整页 / 法律页 / 诊断页都是从设置页进的，先回设置页
                showLegal -> showLegal = false
                showCheats -> showCheats = false
                showSpike -> showSpike = false
                else -> showSettings = false
            }
        }

        Surface(color = THEME.background, modifier = Modifier.fillMaxSize()) {
            when {
                controller.showGame -> GameScreen(controller)
                showLegal -> LegalScreen(onBack = { showLegal = false })
                showCheats -> CheatScreen(onBack = { showCheats = false })
                showSettings -> SettingsScreen(
                    spike = controller,
                    onBack = { showSettings = false },
                    onOpenCheats = { showCheats = true },
                    onOpenLegal = { showLegal = true },
                    onOpenSpike = { showSpike = true },
                    onTriggerUpdate = {
                        // 回首页后由首页发起下载（只有首页能申请通知权限：需要 Activity 的 launcher）
                        controller.requestUpdate()
                        showSettings = false
                    }
                )
                showSpike -> SpikeScreen(controller, onBack = { showSpike = false })
                else -> HomeScreen(
                    controller = controller,
                    onOpenSettings = { showSettings = true },
                    onOpenCheats = { showCheats = true },
                    onOpenDiagnostics = { showSpike = true }
                )
        }
        }
    }
}
