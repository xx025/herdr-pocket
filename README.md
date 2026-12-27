# Herdr Pocket

独立开发的 Android 客户端。通过 SSH 连接运行 Herdr Core 的电脑，在手机上查看会话、切换终端和输入命令。

运行环境需要 Android 9 或更高版本及较新的 WebView。若启动时提示版本过旧，请更新 Android System WebView 后重新打开应用。部分 Android 9 设备需更新 Chrome。

## 连接主机

1. 安装 [Releases](https://github.com/xx025/herdr-pocket/releases) 中的 APK。可用 `sha256sum` 核对下载文件与发布页的 SHA-256。
2. 确认手机能访问电脑的 SSH 服务，登录账号可运行 `herdr-core connect` 或 `hc connect`。
3. 点「添加主机」，填写地址、端口、用户名和认证方式。支持私钥、密码和交互式认证。若 SSH 找不到命令，填写可执行文件的绝对路径。
4. 首次连接时与电脑上的 SSH 主机密钥指纹核对，确认一致后再信任。选择已有会话或新建终端。

## 本地构建

安装 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。在项目根目录运行以下命令。

```sh
./gradlew clean :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease
```

Gradle Wrapper 固定为 8.11.1。调试包位于 `app/build/outputs/apk/debug/app-debug.apk`。发布包位于 `app/build/outputs/apk/release/app-release-unsigned.apk`，安装前需使用 Android SDK 的 `apksigner` 和自己的密钥签名。

## 第三方组件

[随 APK 分发的许可](app/src/main/assets/vendor/) 涵盖 JSch、Bouncy Castle、xterm.js、FitAddon、DM Sans 和 Material Symbols。Kotlin 标准库、JetBrains Annotations 和 Gradle Wrapper 使用 [Apache 2.0](gradle/wrapper/LICENSE)，另见 [Gradle 声明](gradle/wrapper/NOTICE)。
