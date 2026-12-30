package dev.pocket.console

/** Tracks default network identity and deduplicates callbacks across Wi-Fi/cellular switches. */
internal class NetworkMonitorPolicy {
    enum class Event { INITIAL, UNCHANGED, CHANGED, LOST }

    private var currentNetworkId: Long? = null
    @Volatile var hasNetwork: Boolean = true
        private set

    @Synchronized fun snapshot(networkId: Long?): Event {
        if (networkId != null) return onAvailable(networkId)
        currentNetworkId?.let { return onLost(it) }
        if (!hasNetwork) return Event.UNCHANGED
        hasNetwork = false
        sawInitial = true
        return Event.INITIAL
    }

    @Synchronized fun onAvailable(networkId: Long): Event {
        val previous = currentNetworkId
        if (previous == networkId && hasNetwork) return Event.UNCHANGED
        currentNetworkId = networkId
        hasNetwork = true
        return if (previous == null && !sawInitial) {
            sawInitial = true
            Event.INITIAL
        } else {
            sawInitial = true
            Event.CHANGED
        }
    }

    @Synchronized fun onLost(networkId: Long): Event {
        if (currentNetworkId != networkId) return Event.UNCHANGED
        currentNetworkId = null
        hasNetwork = false
        return Event.LOST
    }

    @Synchronized fun snapshotNetworkId(): Long? = currentNetworkId

    private var sawInitial = false

    companion object {
        const val STABILIZE_MS = 450L
    }
}
