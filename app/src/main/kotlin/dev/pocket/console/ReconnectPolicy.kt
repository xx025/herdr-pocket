package dev.pocket.console

import java.util.concurrent.ConcurrentHashMap

/** Pure retry policy: only hosts that completed non-interactive key login may auto-reconnect. */
internal class ReconnectPolicy(
    private val backoffMs: LongArray = longArrayOf(2_000L, 5_000L, 10_000L)
) {
    private val eligible = ConcurrentHashMap.newKeySet<String>()
    private val attempts = ConcurrentHashMap<String, Int>()
    private val suppressed = ConcurrentHashMap.newKeySet<String>()

    fun recordManualConnect(hostId: String) {
        eligible.remove(hostId)
        suppressed.remove(hostId)
        attempts.remove(hostId)
    }

    fun recordConnected(hostId: String, nonInteractiveKey: Boolean) {
        attempts.remove(hostId)
        suppressed.remove(hostId)
        if (nonInteractiveKey) eligible.add(hostId)
        else eligible.remove(hostId)
    }

    fun recordManualDisconnect(hostId: String) {
        suppressed.add(hostId)
        attempts.remove(hostId)
    }

    fun recordHostRemoved(hostId: String) {
        eligible.remove(hostId)
        suppressed.remove(hostId)
        attempts.remove(hostId)
    }

    fun recordInteractiveOrAuthStop(hostId: String) {
        eligible.remove(hostId)
        suppressed.add(hostId)
        attempts.remove(hostId)
    }

    fun nextDelayMs(hostId: String, reason: String, allowReconnect: Boolean): Long? {
        if (!allowReconnect || hostId in suppressed || hostId !in eligible) return null
        if (!isTransient(reason)) {
            if (reason in STOP_REASONS) recordInteractiveOrAuthStop(hostId)
            return null
        }
        val used = attempts.getOrDefault(hostId, 0)
        if (used >= backoffMs.size) return null
        attempts[hostId] = used + 1
        return backoffMs[used]
    }

    fun attemptsUsed(hostId: String): Int = attempts.getOrDefault(hostId, 0)
    fun isEligible(hostId: String): Boolean = hostId in eligible && hostId !in suppressed

    companion object {
        private val TRANSIENT_REASONS = setOf(
            "sshDisconnected", "coreTimeout", "sshWriteFailed", "loginTimeout", "sshUnreachable"
        )
        private val STOP_REASONS = setOf(
            "hostKeyChanged", "authFailed", "invalidPrivateKey", "authInterrupted",
            "tooManyChallenges", "invalidChallenge", "sshIncompatible", "selectKey"
        )

        fun isTransient(reason: String): Boolean = reason in TRANSIENT_REASONS
    }
}
