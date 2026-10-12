package com.lichtcui.pokelauncher.ui

import android.graphics.Color
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import androidx.core.view.WindowCompat
import com.lichtcui.pokelauncher.core.SharedUi

/**
 * 系统栏底色随页面切（游戏页连状态栏一起变暗），对应鸿蒙版的
 * `WindowHolder.setWindowBackground()` —— 那边在 `GamePage.onPageShow()` 里调
 * `setWindowBackground(GAME_BG_COLOR)`，`WindowHolder` 的注释写得很清楚：
 * 「会显示在安全区/系统栏留白处」。
 *
 * 安卓这边状态栏是透明的（`themes.xml` 的 `statusBarColor = @android:color/transparent`），
 * **API 35 以下不强制 edge-to-edge**，所以那条留白显示的是窗口背景（`start_window_background`
 * = 白）——真机像素对账时一眼就看出来了：游戏页顶带 `#ffffff`、底带 `#484050`，
 * 与鸿蒙的「整屏 `#484050`」不一致（[ApplyPageOrientation] 那边同源，都是窗口级属性）。
 *
 * 两条注意：
 * 1. 状态栏图标要跟着翻成浅色：`#484050` 底上再画深色图标就是一团看不清的墨点，
 *    离开游戏页时必须还原（否则首页白底上图标也变白 → 同样看不见）；
 * 2. API 35+ 上应用已被强制 edge-to-edge，`statusBarColor` 会被系统忽略——那时游戏页的
 *    `Box(GAME_BG_COLOR)` 本来就会铺到状态栏下面，颜色自然对；图标那条仍然生效、仍然需要。
 */
@Suppress("DEPRECATION") // API 35+ 上被系统忽略（有 edge-to-edge 兜底，见 KDoc 第 2 条）
@Composable
internal fun ApplyPageStatusBar(gamePageActive: Boolean) {
    val activity = LocalContext.current.findActivity()
    DisposableEffect(gamePageActive, activity) {
        val window = activity?.window
        val previousColor = window?.statusBarColor
        val controller = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        val previousLightIcons = controller?.isAppearanceLightStatusBars

        if (window != null) {
            window.statusBarColor = if (gamePageActive) SharedUi.GAME_BG_COLOR else Color.TRANSPARENT
        }
        controller?.isAppearanceLightStatusBars = !gamePageActive

        onDispose {
            if (previousColor != null) {
                window?.statusBarColor = previousColor
            }
            if (previousLightIcons != null) {
                controller?.isAppearanceLightStatusBars = previousLightIcons
            }
        }
    }
}
