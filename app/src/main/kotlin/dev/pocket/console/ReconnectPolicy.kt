package dev.pocket.console

/** Pure retry policy: only hosts that completed non-interactive key login may auto-reconnect. */
internal class ReconnectPolicy(
    private val backoffMs: LongArray = longArrayOf(2_000L, 5_000L, 10_000L)
) {
    // All transitions belong to the activity's main thread, including host queue delivery.
    private val attempts = mutableMapOf<String, Int>()
    private val waitingForNetwork = mutableSetOf<String>()
    private val exhausted = mutableSetOf<String>()

    fun recordConnected(hostId: String, nonInteractiveKey: Boolean) {
        recordManualDisconnect(hostId)
        if (nonInteractiveKey) attempts[hostId] = 0
    }

    fun recordManualDisconnect(hostId: String) {
        attempts.remove(hostId)
        waitingForNetwork.remove(hostId)
        exhausted.remove(hostId)
    }

    fun recordManualConnect(hostId: String) = recordManualDisconnect(hostId)
    fun recordInteractiveOrAuthStop(hostId: String) = recordManualDisconnect(hostId)

    /** Clears pending network/exhaustion flags for a manual retry while keeping auto eligibility. */
    fun clearTransientState(hostId: String) {
        waitingForNetwork.remove(hostId)
        exhausted.remove(hostId)
    }

    /** Restores previously verified non-interactive hosts without overwriting newer state. */
    fun restoreDesired(hostIds: Collection<String>): List<String> {
        val restored = mutableListOf<String>()
        for (id in hostIds) {
            if (id.isEmpty() || id in attempts) continue
            attempts[id] = 0
            exhausted.remove(id)
            waitingForNetwork.remove(id)
            restored.add(id)
        }
        return restored
    }

    fun markWaitingForNetwork(hostId: String) {
        if (isEligible(hostId)) waitingForNetwork.add(hostId)
    }

    fun isWaitingForNetwork(hostId: String): Boolean = hostId in waitingForNetwork
    fun isExhausted(hostId: String): Boolean = hostId in exhausted
    fun exhaustedIds(): Set<String> = exhausted.toSet()

    fun drainWaitingForNetwork(): List<String> {
        val result = waitingForNetwork.filter { isEligible(it) }
        waitingForNetwork.clear()
        return result
    }

    /** Gives exhausted desired hosts one bounded retry opportunity when returning to foreground. */
    fun prepareResumeRetry(activeOrPendingHostIds: Collection<String>): List<String> {
        val targets = exhausted.filter { it !in activeOrPendingHostIds && isEligible(it) }
        val lastAttempt = (backoffMs.size - 1).coerceAtLeast(0)
        for (id in targets) {
            exhausted.remove(id)
            attempts[id] = lastAttempt
        }
        return targets
    }

    fun prepareNetworkSwitch(
        activeHostIds: Collection<String>,
        excludedHostIds: Collection<String> = emptyList()
    ): List<String> {
        val excluded = excludedHostIds.toSet()
        val targets = (activeHostIds + waitingForNetwork + exhausted)
            .distinct()
            .filter { it !in excluded && isEligible(it) }
        waitingForNetwork.removeAll(targets.toSet())
        exhausted.removeAll(targets.toSet())
        for (id in targets) attempts[id] = 0
        return targets
    }

    sealed class RetryDecision {
        object Stop : RetryDecision()
        object WaitForForeground : RetryDecision()
        object WaitForNetwork : RetryDecision()
        data class RetryAfter(val delayMs: Long) : RetryDecision()
    }

    fun nextDecision(
        hostId: String,
        reason: String,
        allowReconnect: Boolean,
        networkAvailable: Boolean = true
    ): RetryDecision {
        if (!isEligible(hostId)) return RetryDecision.Stop
        if (!isTransient(reason)) {
            recordInteractiveOrAuthStop(hostId)
            return RetryDecision.Stop
        }
        if (!networkAvailable) {
            waitingForNetwork.add(hostId)
            return RetryDecision.WaitForNetwork
        }
        waitingForNetwork.remove(hostId)
        val used = attempts.getValue(hostId)
        if (used >= backoffMs.size) {
            exhausted.add(hostId)
            return RetryDecision.Stop
        }
        attempts[hostId] = used + 1
        if (!allowReconnect) return RetryDecision.WaitForForeground
        return RetryDecision.RetryAfter(backoffMs[used])
    }

    fun nextDelayMs(
        hostId: String,
        reason: String,
        allowReconnect: Boolean,
        networkAvailable: Boolean = true
    ): Long? = (nextDecision(hostId, reason, allowReconnect, networkAvailable) as? RetryDecision.RetryAfter)?.delayMs

    fun attemptsUsed(hostId: String): Int = attempts.getOrDefault(hostId, 0)
    fun isEligible(hostId: String): Boolean = hostId in attempts

    companion object {
        private val TRANSIENT_REASONS = setOf(
            "sshDisconnected", "coreTimeout", "sshWriteFailed", "loginTimeout", "sshUnreachable",
            "unknownHost", "coreHandshakeTimeout"
        )

        fun isTransient(reason: String): Boolean = reason in TRANSIENT_REASONS
    }
}
