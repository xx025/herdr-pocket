package dev.pocket.console

import org.json.JSONObject
import java.net.URI

internal data class MediaBinding(val tab: String, val address: String, val createdMs: Long, val generation: Long) {
    companion object {
        fun from(data: JSONObject): MediaBinding? {
            val tab = data.opt("tab") as? String ?: return null
            val address = data.opt("address") as? String ?: return null
            val created = data.mediaInteger("createdMs") ?: return null
            val generation = data.mediaInteger("generation") ?: return null
            if (tab.length !in 1..256 || address.length !in 1..256 || tab.any(::unsafeCharacter) ||
                address.any(::unsafeCharacter)) return null
            return MediaBinding(tab, address, created, generation)
        }
    }
}

internal fun JSONObject.mediaInteger(key: String): Long? = when (val value = opt(key)) {
    is Int -> value.toLong()
    is Long -> value
    else -> null
}?.takeIf { it in 1..9_007_199_254_740_991L }

internal sealed interface TerminalMediaTarget {
    val text: String
    data class Image(override val text: String, val format: String) : TerminalMediaTarget
    data class Link(override val text: String) : TerminalMediaTarget

    companion object {
        fun parse(kind: String, target: String): TerminalMediaTarget? {
            if (target.length !in 1..2048 || target.any(::unsafeCharacter) || '\\' in target ||
                !Charsets.UTF_8.newEncoder().canEncode(target)) return null
            return when (kind) {
                "image" -> {
                    if (!target.startsWith('/') || target.toByteArray().size > 1024 ||
                        target.drop(1).split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
                    val extension = target.substringAfterLast('.', "").lowercase()
                    if (extension !in setOf("png", "jpg", "jpeg", "webp", "gif")) return null
                    Image(target, if (extension == "jpeg") "jpg" else extension)
                }
                "link" -> {
                    val uri = try { URI(target) } catch (_: java.net.URISyntaxException) { return null }
                    if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrEmpty() ||
                        uri.rawUserInfo != null || uri.port !in -1..65535 ||
                        listOf(uri.path, uri.query, uri.fragment).filterNotNull().any { part ->
                            part.any(::unsafeCharacter) || '\\' in part
                        }) return null
                    Link(target)
                }
                else -> null
            }
        }
    }
}

private fun unsafeCharacter(char: Char): Boolean =
    char.isISOControl() || Character.getType(char) == Character.FORMAT.toInt() || char == '\uFFFD'

/** A focus ticket is revoked permanently on focus loss, even if the same pane is shown again. */
internal class TerminalMediaFocus {
    class Ticket(val connection: Any, val tab: String, val generation: Long)

    @Volatile private var current: Ticket? = null

    @Synchronized
    fun update(connection: Any, tab: String, generation: Long?, active: Boolean) {
        val previous = current
        val matches = previous?.connection === connection && previous.tab == tab &&
            (generation == null || previous.generation == generation)
        if (active && generation != null) {
            if (!matches) current = Ticket(connection, tab, generation)
        } else if (matches || active) current = null
    }

    fun capture(connection: Any, binding: MediaBinding): Ticket? = current?.takeIf {
        it.connection === connection && it.tab == binding.tab && it.generation == binding.generation
    }

    fun owns(ticket: Ticket): Boolean = current === ticket

    @Synchronized
    fun clear() { current = null }
}
