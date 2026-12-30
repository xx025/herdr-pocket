package dev.pocket.console

import org.junit.Assert.*
import org.junit.Test

class NetworkMonitorPolicyTest {
    @Test fun resumeSnapshotCoversOfflineStartupAndMissedSwitches() {
        val monitor = NetworkMonitorPolicy()
        assertEquals(NetworkMonitorPolicy.Event.INITIAL, monitor.snapshot(null))
        assertFalse(monitor.hasNetwork)
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.onAvailable(10))
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.snapshot(20))
        assertEquals(NetworkMonitorPolicy.Event.UNCHANGED, monitor.onLost(10))
        assertEquals(NetworkMonitorPolicy.Event.LOST, monitor.snapshot(null))
    }

    @Test fun deduplicatesInitialAndDuplicateCallbacksAndIgnoresStaleLost() {
        val monitor = NetworkMonitorPolicy()
        assertEquals(NetworkMonitorPolicy.Event.INITIAL, monitor.onAvailable(100L))
        assertTrue(monitor.hasNetwork)
        assertEquals(NetworkMonitorPolicy.Event.UNCHANGED, monitor.onAvailable(100L))

        // Switch Wi-Fi (100) -> Cellular (200)
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.onAvailable(200L))
        assertEquals(200L, monitor.snapshotNetworkId())

        // Stale onLost from old Wi-Fi must not mark offline
        assertEquals(NetworkMonitorPolicy.Event.UNCHANGED, monitor.onLost(100L))
        assertTrue(monitor.hasNetwork)

        // Real onLost for current network marks offline
        assertEquals(NetworkMonitorPolicy.Event.LOST, monitor.onLost(200L))
        assertFalse(monitor.hasNetwork)
        assertNull(monitor.snapshotNetworkId())

        // Returning network fires CHANGED
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.onAvailable(300L))
        assertTrue(monitor.hasNetwork)
    }

    @Test fun waitingWithoutDefaultNetworkDoesNotBurnRetryBackoffAndRespectsEligibility() {
        val policy = ReconnectPolicy(longArrayOf(2000L, 5000L, 10000L))
        policy.recordConnected("keyHost", nonInteractiveKey = true)
        policy.recordConnected("otpHost", nonInteractiveKey = false)
        policy.recordConnected("manualHost", nonInteractiveKey = true)
        policy.recordManualDisconnect("manualHost")

        // No default network -> WaitForNetwork (distinct from Stop!) without consuming backoff attempts
        assertEquals(
            ReconnectPolicy.RetryDecision.WaitForNetwork,
            policy.nextDecision("keyHost", "sshDisconnected", allowReconnect = true, networkAvailable = false)
        )
        assertEquals(0, policy.attemptsUsed("keyHost"))
        assertEquals(listOf("keyHost"), policy.drainWaitingForNetwork())

        // Ineligible hosts return Stop and never enter waitingForNetwork
        assertEquals(
            ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("otpHost", "sshDisconnected", allowReconnect = true, networkAvailable = false)
        )
        assertEquals(
            ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("manualHost", "sshDisconnected", allowReconnect = true, networkAvailable = false)
        )
        assertTrue(policy.drainWaitingForNetwork().isEmpty())

        // Once network returns, full backoff budget is still intact
        assertEquals(
            ReconnectPolicy.RetryDecision.RetryAfter(2000L),
            policy.nextDecision("keyHost", "sshDisconnected", allowReconnect = true, networkAvailable = true)
        )
        assertEquals(1, policy.attemptsUsed("keyHost"))
    }

    @Test fun networkSwitchRecoveryResetsAttemptsOnlyForEligibleHosts() {
        val policy = ReconnectPolicy(longArrayOf(2000L, 5000L, 10000L))
        policy.recordConnected("keyHost", nonInteractiveKey = true)
        policy.recordConnected("changedKeyHost", nonInteractiveKey = true)
        assertNull(policy.nextDelayMs("changedKeyHost", "hostKeyChanged", allowReconnect = true))

        // Exhaust one attempt on old network
        assertEquals(2000L, policy.nextDelayMs("keyHost", "sshDisconnected", allowReconnect = true))
        assertEquals(1, policy.attemptsUsed("keyHost"))

        // Network switch resets attempts only for still-eligible keyHost
        val recovered = policy.prepareNetworkSwitch(listOf("keyHost", "changedKeyHost"))
        assertEquals(listOf("keyHost"), recovered)
        assertEquals(0, policy.attemptsUsed("keyHost"))
    }

    @Test fun consecutiveSwitchesAndWaitingCancelPreserveExactEligibility() {
        val monitor = NetworkMonitorPolicy()
        val policy = ReconnectPolicy(longArrayOf(2000L, 5000L, 10000L))
        policy.recordConnected("h1", nonInteractiveKey = true)

        assertEquals(NetworkMonitorPolicy.Event.INITIAL, monitor.onAvailable(10L))
        // Two consecutive switches: 10 -> 20 -> 30
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.onAvailable(20L))
        assertEquals(NetworkMonitorPolicy.Event.CHANGED, monitor.onAvailable(30L))
        // Stale loss of 20 ignored; real loss of 30 transitions to waiting
        assertEquals(NetworkMonitorPolicy.Event.UNCHANGED, monitor.onLost(20L))
        assertEquals(NetworkMonitorPolicy.Event.LOST, monitor.onLost(30L))
        policy.markWaitingForNetwork("h1")
        assertTrue(policy.isWaitingForNetwork("h1"))

        // Manual cancel while waiting-only clears waiting flag and blocks auto recovery
        policy.recordManualDisconnect("h1")
        assertFalse(policy.isWaitingForNetwork("h1"))
        assertTrue(policy.prepareNetworkSwitch(emptyList()).isEmpty())
    }
}
