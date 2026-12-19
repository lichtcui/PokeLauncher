package com.lichtcui.pokelauncher.core

import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * 全 App 共享的 OkHttpClient。
 *
 * 下载仓库（服务 + 控制面各建一份）、应用更新检查、APK 更新包下载如果各自 new，
 * 会重复持有连接池、Dispatcher 与后台线程；这里用一个共享实例，
 * 需要更长读超时的调用方用 [withReadTimeout] 派生（newBuilder 仍共享同一个连接池/Dispatcher）。
 */
object HttpClients {

    val shared: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    /** 派生长读超时的客户端（共享连接池与线程池） */
    fun withReadTimeout(seconds: Long): OkHttpClient =
        shared.newBuilder().readTimeout(seconds, TimeUnit.SECONDS).build()
}
