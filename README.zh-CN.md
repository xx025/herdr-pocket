<h1 align="center"><img src="app/src/main/assets/herdr-pocket.svg" width="42" height="42" align="top" alt=""> Herdr Pocket</h1>

<p align="center">在手机上接着和 AI 写代码。</p>

<p align="center">
  <a href="https://github.com/xx025/herdr-pocket/releases/download/v0.1.1/herdr-pocket-0.1.1.apk"><strong>下载 APK</strong></a> ·
  <a href="#连接主机">连接主机</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="docs/images/demo-zh-CN.png">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/images/session-zh-CN.png">
      <img src="docs/images/demo-zh-CN.png" width="840" alt="在 Herdr Pocket 的 AI 编程会话里，Codex 用 Python 给小羊 Pip 写了一句欢迎语。点开图片可查看首页和三个会话标签页。">
    </picture>
  </a>
</p>

<p align="center"><sub>Pocket Lab 是远程终端里的演示程序。图中的示例回答由主机上的 Codex CLI 生成。</sub></p>

Herdr Pocket 是独立开发的 Herdr Core Android 客户端。通过 SSH 连上远程主机，查看 AI 的工作进度、补充需求，或在多个会话间切换。

## 安装与校验

Herdr Pocket 需要 Android 9 或更高版本及较新的 Android System WebView。若启动时提示版本过旧，请更新 WebView 后重新打开应用。部分 Android 9 设备使用 Chrome 提供 WebView，需要更新 Chrome。

将 [v0.1.1 安装包](https://github.com/xx025/herdr-pocket/releases/download/v0.1.1/herdr-pocket-0.1.1.apk)和 [SHA-256 校验文件](https://github.com/xx025/herdr-pocket/releases/download/v0.1.1/herdr-pocket-0.1.1.apk.sha256)下载到同一目录，在该目录执行以下命令。第二条命令需要 Android SDK Build Tools。

```sh
sha256sum -c herdr-pocket-0.1.1.apk.sha256
apksigner verify --print-certs herdr-pocket-0.1.1.apk
```

确认文件校验通过，并核对签名证书的 SHA-256 与[发布说明](https://github.com/xx025/herdr-pocket/releases/tag/v0.1.1)中的证书指纹一致。在手机上打开 APK 安装。已安装 v0.1.0 的用户可直接覆盖升级，保留已保存的主机和密钥。

## 选择语言

在「设置 → 语言」中选择「English」「简体中文」或「跟随系统」。默认跟随系统，首选语言为中文时显示简体中文，其他语言显示英文。SSH 验证提示和终端输出保留主机发送的原文。

## 连接主机

1. 确认手机能访问 SSH 服务，远程账号能运行 `herdr-core connect` 或 `hc connect`。若 SSH 会话找不到命令，请在「高级设置 → Herdr Core 路径」中填写可执行文件的绝对路径。
2. 点「添加主机」，填写域名或 IP 地址、端口和用户名。选择「密码」「私钥」或「交互验证」。你可以导入私钥，也可以在设备上生成 Ed25519 密钥。
3. 点「保存并连接」。首次连接时，先向服务器管理员核对主机密钥指纹，确认一致后再信任。应用会保存指纹，若指纹发生变化则阻止连接。
4. 若服务器要求两步验证，请按提示输入一次性验证码或批准推送请求。登录后，选择已有会话或点「新建终端」。

## 切换应用时保持 SSH 连接

「后台 SSH 连接」默认关闭。如需启用，请打开「设置 → 后台 SSH 连接」，按提示允许通知。如果通知被阻止，点「通知设置」，允许 Herdr Pocket 和「SSH 连接」通知渠道显示通知，再返回应用设置，重新开启「后台 SSH 连接」。

所有在线连接共用一个 Android 前台服务。通知只显示连接数量。点「返回应用」可回到 Herdr Pocket，点「全部断开」会关闭所有 SSH 连接。如果网络中断导致连接断开，请点「重新连接」继续远程会话。

## 无法读取本机数据时

若启动时无法读取加密数据，应用会持续显示提示。请先解锁设备，再点「重试」。重试会保留已保存的主机和 SSH 密钥。

这些记录由 Android 密钥库中的本机密钥保护，复制加密文件到另一台设备无法还原数据。换机后，请重新添加主机，并导入另行保存的私钥，或生成新密钥并在服务器上授权新公钥。

## 从源码构建

安装 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。在仓库根目录运行 Gradle 8.11.1 Wrapper。

```sh
./gradlew clean :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug :app:assembleRelease
```

- **调试版**可直接安装 `app/build/outputs/apk/debug/app-debug.apk`。
- **发布版**位于 `app/build/outputs/apk/release/app-release-unsigned.apk`，安装前需使用 `apksigner` 和自己的密钥签名。

## 第三方组件

[随 APK 分发的许可](app/src/main/assets/vendor/) 涵盖 JSch、Bouncy Castle、xterm.js、FitAddon、DM Sans 和 Material Symbols。Kotlin 标准库、JetBrains Annotations 和 Gradle Wrapper 使用 [Apache 2.0](gradle/wrapper/LICENSE)，另见 [Gradle 声明](gradle/wrapper/NOTICE)。
