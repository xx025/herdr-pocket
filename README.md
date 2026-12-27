# Herdr Pocket

[简体中文](README.zh-CN.md) · [Releases](https://github.com/xx025/herdr-pocket/releases)

Herdr Pocket is an independent Android client for Herdr Core. Connect over SSH to resume a remote session, switch between terminals, or start a new shell from your phone.

The **v0.1.0 interface is in Simplified Chinese**. The steps below include the labels you’ll see in the app.

## Install and verify

You need Android 9 or later and a recent Android System WebView. If the app displays an update prompt, update WebView and reopen Herdr Pocket. Some Android 9 devices use Chrome as the WebView provider and require a Chrome update.

Download `herdr-pocket-0.1.0.apk` and its `.sha256` file from [GitHub Releases](https://github.com/xx025/herdr-pocket/releases). Run these commands in the download directory. The second command requires Android SDK Build Tools.

```sh
sha256sum -c herdr-pocket-0.1.0.apk.sha256
apksigner verify --print-certs herdr-pocket-0.1.0.apk
```

Check that the checksum passes and the signer certificate SHA-256 matches the fingerprint in the release notes. Open the APK on your phone to install it.

## Connect to a host

1. Check that your phone can reach the SSH server and your remote account can run `herdr-core connect` or `hc connect`. If the SSH session can’t find the executable, enter its absolute path in the host settings.
2. Tap **添加主机** (Add host). Enter the address, port, and username. Choose **密码** (password), **私钥** (private key), or **交互验证** (keyboard-interactive). You can import a private key or generate an Ed25519 key on the device.
3. On first connection, compare the host key fingerprint with one you obtained from the server administrator before accepting it. Herdr Pocket saves the fingerprint and blocks connections if it changes.
4. If the server requires a second factor after a password or key, follow the SSH keyboard-interactive prompts to enter a one-time code or approve a push request. Select an existing session or tap **新建终端** (New terminal).

## Build from source

Install JDK 17, Android SDK Platform 35, and Build Tools 35.0.0. Set `JAVA_HOME` and `ANDROID_HOME`, then run the Gradle 8.11.1 wrapper from the repository root.

```sh
./gradlew clean :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug :app:assembleRelease
```

- **Debug** — Install `app/build/outputs/apk/debug/app-debug.apk` directly.
- **Release** — Sign `app/build/outputs/apk/release/app-release-unsigned.apk` with your own key using `apksigner` before installation.

## Third-party software

The APK includes [license files](app/src/main/assets/vendor/) for JSch, Bouncy Castle, xterm.js, FitAddon, DM Sans, and Material Symbols. The Kotlin standard library, JetBrains Annotations, and Gradle Wrapper use the [Apache License 2.0](gradle/wrapper/LICENSE). See also the [Gradle notice](gradle/wrapper/NOTICE).
