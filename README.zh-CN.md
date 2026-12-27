# Herdr Pocket

[English](README.md) · [下载版本](https://github.com/xx025/herdr-pocket/releases)

Herdr Pocket 是独立开发的 Herdr Core Android 客户端。通过 SSH 连接远程主机后，你可以在手机上继续之前的会话、切换终端或启动新的 Shell。

**v0.1.0 的应用界面为简体中文。**

## 安装与校验

需要 Android 9 或更高版本及较新的 Android System WebView。若启动时提示版本过旧，请更新 WebView 后重新打开应用。部分 Android 9 设备使用 Chrome 提供 WebView，需要更新 Chrome。

从 [GitHub Releases](https://github.com/xx025/herdr-pocket/releases) 下载 `herdr-pocket-0.1.0.apk` 和配套的 `.sha256` 文件。在下载目录执行以下命令。第二条命令需要 Android SDK Build Tools。

```sh
sha256sum -c herdr-pocket-0.1.0.apk.sha256
apksigner verify --print-certs herdr-pocket-0.1.0.apk
```

确认文件校验通过，并核对签名证书的 SHA-256 与发布说明中的证书指纹一致。在手机上打开 APK 安装。

## 连接主机

1. 确认手机能访问 SSH 服务，远程账号能运行 `herdr-core connect` 或 `hc connect`。若 SSH 会话找不到命令，请在主机设置中填写可执行文件的绝对路径。
2. 点「添加主机」，填写地址、端口和用户名。选择「密码」「私钥」或「交互验证」。你可以导入私钥，也可以在设备上生成 Ed25519 密钥。
3. 首次连接时，先向服务器管理员核对主机密钥指纹，确认一致后再信任。应用会保存指纹，若指纹发生变化则阻止连接。
4. 若服务器要求在密码或密钥认证后进行第二步验证，请按 SSH 交互提示输入一次性验证码或批准推送请求。登录后，选择已有会话或点「新建终端」。

## 从源码构建

安装 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。在仓库根目录运行 Gradle 8.11.1 Wrapper。

```sh
./gradlew clean :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug :app:assembleRelease
```

- **调试版**可直接安装 `app/build/outputs/apk/debug/app-debug.apk`。
- **发布版**位于 `app/build/outputs/apk/release/app-release-unsigned.apk`，安装前需使用 `apksigner` 和自己的密钥签名。

## 第三方组件

[随 APK 分发的许可](app/src/main/assets/vendor/) 涵盖 JSch、Bouncy Castle、xterm.js、FitAddon、DM Sans 和 Material Symbols。Kotlin 标准库、JetBrains Annotations 和 Gradle Wrapper 使用 [Apache 2.0](gradle/wrapper/LICENSE)，另见 [Gradle 声明](gradle/wrapper/NOTICE)。
