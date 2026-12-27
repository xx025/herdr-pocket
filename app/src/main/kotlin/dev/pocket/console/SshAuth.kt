package dev.pocket.console

import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.HostKeyRepository.CHANGED
import com.jcraft.jsch.HostKeyRepository.NOT_INCLUDED
import com.jcraft.jsch.HostKeyRepository.OK
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.UIKeyboardInteractive
import com.jcraft.jsch.UserInfo
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CancellationException

internal fun fingerprint(key: ByteArray): String {
    val hash = MessageDigest.getInstance("SHA-256").digest(key)
    return "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(hash)
}

internal data class Prompt(val label: String = "", val echo: Boolean = false)

internal data class Challenge(
    val kind: Kind,
    val details: String = "",
    val prompts: List<Prompt> = emptyList(),
    val fingerprint: String? = null,
    val algorithm: String = ""
) {
    enum class Kind { HOST_KEY, INTERACTIVE, PASSWORD, PASSPHRASE }
}

/** A fresh callback object belongs to one SSH handshake, including any partial successes. */
internal class SshAuth(
    private val host: Host,
    private val pins: Pins,
    private val interaction: Interaction
) : UserInfo, UIKeyboardInteractive, HostKeyRepository {
    interface Pins {
        fun find(endpoint: String): String?
        fun remember(endpoint: String, fingerprint: String): Boolean
    }

    interface Interaction {
        // null cancels the entire attempt. An empty answer may be required by a push service.
        fun request(challenge: Challenge): Array<String>?
        fun notice(message: String)
    }

    private var password: String? = null
    private var passphrase: String? = null
    private var accepted: String? = null
    private var rounds = 0

    override fun check(ignored: String, key: ByteArray): Int {
        val candidate = fingerprint(key)
        val previous = accepted ?: pins.find(host.endpoint)
        if (previous != null) {
            if (candidate != previous) return CHANGED
            accepted = previous
            return OK
        }
        val algorithm = try {
            HostKey(host.address, key).type
        } catch (_: JSchException) {
            return NOT_INCLUDED
        }
        ask(Challenge(Challenge.Kind.HOST_KEY, fingerprint = candidate, algorithm = algorithm))
        if (!pins.remember(host.endpoint, candidate)) return CHANGED
        accepted = candidate
        return OK
    }

    private fun ask(challenge: Challenge): Array<String> {
        validate(++rounds <= 20, "tooManyChallenges")
        val answers = interaction.request(challenge)
        if (answers == null || answers.size != challenge.prompts.size) throw CancellationException()
        return answers
    }

    override fun promptKeyboardInteractive(
        destination: String, name: String, instruction: String, prompts: Array<String>, echo: BooleanArray
    ): Array<String> {
        validate(prompts.size <= 16 && prompts.size == echo.size, "invalidChallenge")
        val description = "$name\n$instruction".trim().take(8192)
        if (prompts.isEmpty()) {
            // Acknowledge information-only rounds immediately while the user approves a push.
            if (description.isNotEmpty()) interaction.notice(description)
            return emptyArray()
        }
        val fields = prompts.mapIndexed { index, text -> Prompt(text.take(4096), echo[index]) }
        return ask(Challenge(Challenge.Kind.INTERACTIVE, description, fields))
    }

    override fun promptPassword(message: String): Boolean {
        password = ask(Challenge(Challenge.Kind.PASSWORD, prompts = listOf(Prompt()))).single()
        return true
    }

    override fun getPassword() = password.also { password = null }

    override fun promptPassphrase(message: String): Boolean {
        passphrase = ask(Challenge(Challenge.Kind.PASSPHRASE, prompts = listOf(Prompt()))).single()
        return true
    }

    override fun getPassphrase() = passphrase.also { passphrase = null }
    override fun showMessage(message: String) = interaction.notice(message.take(4096))

    // Only check() can accept a candidate. A generic yes/no prompt never establishes trust.
    override fun promptYesNo(message: String) = false
    override fun getHostKey() = emptyArray<HostKey>()
    override fun getHostKey(name: String?, type: String?) = emptyArray<HostKey>()
    override fun getKnownHostsRepositoryID() = "Herdr Pocket"
    override fun add(key: HostKey, ui: UserInfo?) = Unit
    override fun remove(name: String?, type: String?) = Unit
    override fun remove(name: String?, type: String?, key: ByteArray?) = Unit
}
