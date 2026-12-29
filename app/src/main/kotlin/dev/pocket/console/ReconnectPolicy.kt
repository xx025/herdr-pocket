package dev.pocket.console

import java.util.concurrent.ConcurrentHashMap

/** Pure retry policy: only hosts that completed non-interactive key login may auto-reconnect. */
internal class ReconnectPolicy(
    private val backoffMs: LongArray = longArrayOf(2_000L, 5_000L, 10_000L)
) {
    private val eligible = ConcurrentHashMap.newKeySet<String>()
    private val attempts = ConcurrentHashMap<String, Int>()
    private val suppressed = ConcurrentHashMap.newKeySet<String>()
    private val waitingForNetwork = ConcurrentHashMap.newKeySet<String>()

    fun recordManualConnect(hostId: String) {
        eligible.remove(hostId)
        suppressed.remove(hostId)
        attempts.remove(hostId)
        waitingForNetwork.remove(hostId)
    }

    fun recordConnected(hostId: String, nonInteractiveKey: Boolean) {
        attempts.remove(hostId)
        suppressed.remove(hostId)
        waitingForNetwork.remove(hostId)
        if (nonInteractiveKey) eligible.add(hostId)
        else eligible.remove(hostId)
    }

    fun recordManualDisconnect(hostId: String) {
        suppressed.add(hostId)
        attempts.remove(hostId)
        waitingForNetwork.remove(hostId)
    }

    fun recordHostRemoved(hostId: String) {
        eligible.remove(hostId)
        suppressed.remove(hostId)
        attempts.remove(hostId)
        waitingForNetwork.remove(hostId)
    }

    fun recordInteractiveOrAuthStop(hostId: String) {
        eligible.remove(hostId)
        suppressed.add(hostId)
        attempts.remove(hostId)
        waitingForNetwork.remove(hostId)
    }

    fun markWaitingForNetwork(hostId: String) {
        if (isEligible(hostId)) waitingForNetwork.add(hostId)
    }

    fun isWaitingForNetwork(hostId: String): Boolean = hostId in waitingForNetwork

    fun drainWaitingForNetwork(): List<String> {
        val result = waitingForNetwork.filter { isEligible(it) }
        waitingForNetwork.clear()
        return result
    }

    fun prepareNetworkSwitch(activeHostIds: Collection<String>): List<String> {
        val targets = (activeHostIds + waitingForNetwork).distinct().filter { isEligible(it) }
        waitingForNetwork.clear()
        for (id in targets) attempts.remove(id)
        return targets
    }

    sealed class RetryDecision {
        object Stop : RetryDecision()
        object WaitForNetwork : RetryDecision()
        data class RetryAfter(val delayMs: Long) : RetryDecision()
    }

    fun nextDecision(
        hostId: String,
        reason: String,
        allowReconnect: Boolean,
        networkAvailable: Boolean = true
    ): RetryDecision {
        if (!allowReconnect || hostId in suppressed || hostId !in eligible) return RetryDecision.Stop
        if (!isTransient(reason)) {
            if (reason in STOP_REASONS) recordInteractiveOrAuthStop(hostId)
            return RetryDecision.Stop
        }
        if (!networkAvailable) {
            waitingForNetwork.add(hostId)
            return RetryDecision.WaitForNetwork
        }
        val used = attempts.getOrDefault(hostId, 0)
        if (used >= backoffMs.size) return RetryDecision.Stop
        attempts[hostId] = used + 1
        return RetryDecision.RetryAfter(backoffMs[used])
    }

    fun nextDelayMs(
        hostId: String,
        reason: String,
        allowReconnect: Boolean,
        networkAvailable: Boolean = true
    ): Long? = (nextDecision(hostId, reason, allowReconnect, networkAvailable) as? RetryDecision.RetryAfter)?.delayMs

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
