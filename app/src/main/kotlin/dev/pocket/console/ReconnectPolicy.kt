package dev.pocket.console

/** Per-launch foreground failure budget and recovery state for established unattended SSH sessions. */
internal class ReconnectPolicy(
    private val backoffMs: LongArray = longArrayOf(2_000L, 5_000L, 10_000L)
) {
    // All transitions belong to the activity's main thread, including host queue delivery.
    private val attempts = mutableMapOf<String, Int>()
    private val opening = mutableSetOf<String>()
    private val openAttempted = mutableSetOf<String>()
    private val waitingForNetwork = mutableSetOf<String>()
    private val exhausted = mutableSetOf<String>()

    fun recordConnected(hostId: String, nonInteractiveKey: Boolean) {
        recordManualDisconnect(hostId)
        if (nonInteractiveKey) {
            openAttempted.remove(hostId)
            attempts[hostId] = 0
        } else {
            openAttempted.add(hostId)
        }
    }

    fun recordManualDisconnect(hostId: String) {
        attempts.remove(hostId)
        clearTransientState(hostId)
    }

    fun recordManualConnect(hostId: String) = recordManualDisconnect(hostId)
    fun recordInteractiveOrAuthStop(hostId: String) {
        openAttempted.add(hostId)
        recordManualDisconnect(hostId)
    }

    /** Clears pending network/exhaustion flags for a manual retry while keeping established eligibility. */
    fun clearTransientState(hostId: String) {
        if (hostId in opening) attempts.remove(hostId)
        opening.remove(hostId)
        waitingForNetwork.remove(hostId)
        exhausted.remove(hostId)
    }

    /** Each cold launch allows at most one bounded failure round per offline, unpaused host. */
    fun prepareOpen(saved: Set<String>, busy: Set<String>): List<String> {
        val targets = saved.filter {
            it.isNotEmpty() && it !in busy && it !in openAttempted && it !in attempts
        }
        for (id in targets) {
            openAttempted.add(id)
            opening.add(id)
            attempts[id] = 0
            exhausted.remove(id)
            waitingForNetwork.remove(id)
        }
        return targets
    }

    fun markWaitingForNetwork(hostId: String) {
        if (isEligible(hostId)) waitingForNetwork.add(hostId)
    }

    fun isWaitingForNetwork(hostId: String): Boolean = hostId in waitingForNetwork
    fun isExhausted(hostId: String): Boolean = hostId in exhausted

    // A network handoff can interrupt an active login before its failure callback arrives.
    // Waiting for a network or for a timer has not started a new login yet.
    fun exhaustedOnHandoff(hostId: String): Boolean =
        hostId in opening && reserveRetry(hostId) == null

    private fun reserveRetry(hostId: String): Long? {
        val used = attempts.getValue(hostId)
        if (used >= backoffMs.size || (hostId in opening && used >= MAX_OPEN_RETRIES)) {
            exhausted.add(hostId)
            return null
        }
        attempts[hostId] = used + 1
        return backoffMs[used]
    }

    fun drainWaitingForNetwork(): List<String> {
        val result = waitingForNetwork.filter { isEligible(it) }
        waitingForNetwork.clear()
        return result
    }

    fun prepareNetworkSwitch(
        activeHostIds: Collection<String>,
        excludedHostIds: Collection<String> = emptyList()
    ): List<String> {
        val excluded = excludedHostIds.toSet()
        val targets = (activeHostIds + waitingForNetwork + exhausted)
            .distinct()
            .filter { it !in excluded && isEligible(it) && !(it in opening && it in exhausted) }
        waitingForNetwork.removeAll(targets.toSet())
        exhausted.removeAll(targets.toSet())
        for (id in targets) if (id !in opening) attempts[id] = 0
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
            if (hostId in opening && reserveRetry(hostId) == null) return RetryDecision.Stop
            waitingForNetwork.add(hostId)
            return RetryDecision.WaitForNetwork
        }
        waitingForNetwork.remove(hostId)
        val delay = reserveRetry(hostId) ?: return RetryDecision.Stop
        if (!allowReconnect) return RetryDecision.WaitForForeground
        return RetryDecision.RetryAfter(delay)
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
        // The initial login counts as attempt one. Established sessions keep their own backoff.
        private const val MAX_OPEN_RETRIES = 2

        private val TRANSIENT_REASONS = setOf(
            "sshDisconnected", "coreTimeout", "sshWriteFailed", "loginTimeout", "sshUnreachable",
            "unknownHost", "coreHandshakeTimeout"
        )

        fun isTransient(reason: String): Boolean = reason in TRANSIENT_REASONS
    }
}
