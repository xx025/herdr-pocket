package dev.pocket.console

import org.json.JSONObject
import java.util.UUID

internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().apply {
    fields.forEach { (key, value) -> put(key, value) }
}

internal fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key, "")

/** Only profile settings can cross the UI boundary. A profile has no credential fields. */
internal class Host(input: JSONObject) {
    val id = input.text("id").let { if (it.isEmpty()) UUID.randomUUID() else UUID.fromString(it) }.toString()
    val name = input.text("name").trim()
    val address = input.text("address").trim().removeSurrounding("[", "]")
    val port = if (input.has("port")) input.text("port").toIntOrNull() ?: 0 else 22
    val user = input.text("user").trim()
    val mode = input.optString("mode", "password")
    val key = if (mode == "key") input.text("key") else ""
    val session = input.text("session").trim()
    val executable = input.text("executable").trim()
    val endpoint = "[${address.lowercase()}]:$port"

    init {
        require(address.length in 1..253 && address.matches(Regex("""[\p{L}\p{N}._:%-]+""")) &&
            address.count { it == ':' } != 1) { "请填写主机名或 IP 地址，端口请单独填写" }
        require(user.length in 1..128 && user.none { it.isISOControl() || it.isWhitespace() }) {
            "请填写 SSH 用户名"
        }
        require(name.length <= 64) { "主机名称过长" }
        require(port in 1..65535) { "端口需要在 1 到 65535 之间" }
        require(mode in listOf("key", "password", "interactive")) { "请选择登录方式" }
        require(mode != "key" || key.isNotEmpty()) { "请选择 SSH 私钥" }
        require(session.isEmpty() || session.matches(Regex("[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}"))) {
            "Herdr 会话名只支持字母、数字、下划线或短横线"
        }
        require(executable.isEmpty() || executable.matches(Regex("(/([a-zA-Z0-9_.+-]+/)*)?(hc|herdr-core)"))) {
            "请输入 hc、herdr-core 或它们的绝对路径"
        }
    }

    val authenticationOrder: String
        get() = when (mode) {
            "key" -> "publickey,keyboard-interactive,password"
            "interactive" -> "keyboard-interactive,password"
            else -> "password,keyboard-interactive"
        }

    fun command(): String {
        val args = if (session.isEmpty()) " connect" else " connect --session $session"
        if (executable.isNotEmpty()) return executable + args
        // An SSH exec shell may omit the desktop app's install directories from PATH.
        return "for bin in \"\$HOME/.local/bin/herdr-core\" \"\$HOME/.local/bin/hc\" " +
            "herdr-core /opt/homebrew/bin/herdr-core /usr/local/bin/herdr-core " +
            "\"/Applications/Herdr.app/Contents/MacOS/herdr-core\" hc; do " +
            "if command -v \"\$bin\" >/dev/null 2>&1; then exec \"\$bin\"$args; fi; done; exit 127"
    }

    fun profile() = json(
        "id" to id, "name" to name, "address" to address, "port" to port, "user" to user,
        "mode" to mode, "key" to key, "session" to session, "executable" to executable
    )
}
