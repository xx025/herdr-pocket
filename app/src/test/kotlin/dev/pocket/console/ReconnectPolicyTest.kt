package dev.pocket.console

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ReconnectPolicyTest {
    @Test fun retriesTransientDropOnlyForVerifiedNonInteractiveKeyHost() {
        val policy = ReconnectPolicy(longArrayOf(1000L, 2000L, 4000L))
        // Unverified host must not auto-reconnect
        assertNull(policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))

        // Verified non-interactive key host gets bounded backoff retries
        policy.recordConnected("h1", nonInteractiveKey = true)
        assertEquals(1000L, policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))
        assertEquals(2000L, policy.nextDelayMs("h1", "coreTimeout", allowReconnect = true))
        assertEquals(4000L, policy.nextDelayMs("h1", "sshUnreachable", allowReconnect = true))
        assertNull(policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))

        // A successful reconnect resets retry count
        policy.recordConnected("h1", nonInteractiveKey = true)
        assertEquals(0, policy.attemptsUsed("h1"))
        assertEquals(1000L, policy.nextDelayMs("h1", "sshWriteFailed", allowReconnect = true))
    }

    @Test fun stopsOnManualDisconnectHostKeyChangeAuthPromptOrBackgroundWithoutService() {
        val policy = ReconnectPolicy()
        policy.recordConnected("h1", nonInteractiveKey = true)
        // Background without Background SSH blocks auto-reconnect
        assertNull(policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = false))

        // Manual disconnect suppresses retries; manual connect clears old eligibility until login succeeds
        policy.recordManualDisconnect("h1")
        assertNull(policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))
        policy.recordManualConnect("h1")
        assertFalse(policy.isEligible("h1"))
        policy.recordConnected("h1", nonInteractiveKey = true)
        assertTrue(policy.isEligible("h1"))

        // Host key change permanently revokes eligibility
        assertNull(policy.nextDelayMs("h1", "hostKeyChanged", allowReconnect = true))
        assertFalse(policy.isEligible("h1"))
        assertNull(policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))

        // Password/OTP/interactive login is never eligible
        policy.recordConnected("h2", nonInteractiveKey = false)
        assertFalse(policy.isEligible("h2"))
        assertNull(policy.nextDelayMs("h2", "sshDisconnected", allowReconnect = true))

        // Server starting to prompt interactively during reconnect revokes eligibility
        policy.recordConnected("h3", nonInteractiveKey = true)
        policy.recordInteractiveOrAuthStop("h3")
        assertFalse(policy.isEligible("h3"))
        assertNull(policy.nextDelayMs("h3", "sshDisconnected", allowReconnect = true))
    }

    @Test fun deferredLossAndSwitchDuringBackoffRetainOnlyVerifiedHosts() {
        val policy = ReconnectPolicy()
        for (host in listOf("paused", "timer", "cancelled", "auth")) policy.recordConnected(host, true)
        assertEquals(ReconnectPolicy.RetryDecision.WaitForForeground,
            policy.nextDecision("paused", "unknownHost", false))
        assertEquals(2000L, policy.nextDelayMs("timer", "coreHandshakeTimeout", true))
        policy.nextDecision("cancelled", "sshDisconnected", true, false)
        policy.recordManualDisconnect("cancelled")
        assertEquals(ReconnectPolicy.RetryDecision.Stop, policy.nextDecision("auth", "authFailed", false, false))
        val pending = listOf("paused", "timer", "cancelled", "auth")
        assertEquals(listOf("paused", "timer"), policy.prepareNetworkSwitch(pending))
        assertEquals(0, policy.attemptsUsed("timer"))
        pending.forEach(policy::recordManualDisconnect)
        assertTrue(policy.prepareNetworkSwitch(pending).isEmpty())
    }

    @Test fun automaticTransportFailuresAreDistinctFromRejectedOrInteractiveLogin() {
        fun reason(error: Exception, auto: Boolean = true) =
            explainConnectionFailure(error, auto, signedIn = false, ready = false, exitCode = -1)
        for (error in listOf(java.io.EOFException(), java.net.SocketException())) {
            assertEquals("sshUnreachable", reason(Exception(Exception(error))))
            assertEquals("authInterrupted", reason(error, false))
            assertEquals("authFailed", reason(Exception("Auth fail", error)))
        }
        assertEquals("sshUnreachable", reason(Exception(java.io.IOException("End of IO Stream Read"))))
        assertEquals("unknownHost", reason(Exception(java.net.UnknownHostException())))
        assertEquals("hostKeyChanged", reason(Exception(UserError("hostKeyChanged"))))
        assertFalse(ReconnectPolicy.isTransient(reason(Exception("unknown failure"))))
    }

    @Test fun openingIsLimitedToThreeAttemptsEvenWithNetworkChanges() {
        val policy = ReconnectPolicy()
        val hosts = setOf("saved")
        assertEquals(listOf("saved"), policy.prepareOpen(hosts, emptySet()))
        assertEquals(2000L, policy.nextDelayMs("saved", "sshUnreachable", true))
        assertTrue(policy.prepareOpen(hosts, hosts).isEmpty())
        assertEquals(listOf("saved"), policy.prepareNetworkSwitch(hosts))
        assertEquals(5000L, policy.nextDelayMs("saved", "unknownHost", true))
        assertNull(policy.nextDelayMs("saved", "loginTimeout", true))
        assertTrue(policy.isExhausted("saved"))
        assertTrue(policy.prepareNetworkSwitch(emptySet()).isEmpty())

        // Repeated foreground opens or network switches do not grant new attempts.
        assertTrue(policy.prepareOpen(hosts, emptySet()).isEmpty())
        assertTrue(policy.prepareNetworkSwitch(hosts).isEmpty())

        // Losing the network during an attempt spends it, waiting for a route does not.
        val coldPolicy = ReconnectPolicy()
        assertEquals(listOf("saved"), coldPolicy.prepareOpen(hosts, emptySet()))
        assertEquals(ReconnectPolicy.RetryDecision.WaitForNetwork,
            coldPolicy.nextDecision("saved", "sshUnreachable", true, networkAvailable = false))
        assertTrue(coldPolicy.prepareOpen(hosts, emptySet()).isEmpty())
        assertEquals(1, coldPolicy.attemptsUsed("saved"))
        repeat(2) { assertEquals(listOf("saved"), coldPolicy.prepareNetworkSwitch(hosts)) }
        assertFalse(coldPolicy.exhaustedOnHandoff("saved"))
        assertTrue(coldPolicy.exhaustedOnHandoff("saved"))
        assertTrue(coldPolicy.prepareNetworkSwitch(hosts).isEmpty())
        assertTrue(coldPolicy.prepareOpen(hosts, emptySet()).isEmpty())
    }

    @Test fun successfulOpeningRestoresTheEstablishedSessionBudget() {
        val policy = ReconnectPolicy()
        policy.prepareOpen(setOf("saved"), emptySet())
        assertEquals(2000L, policy.nextDelayMs("saved", "sshUnreachable", true))
        policy.recordConnected("saved", nonInteractiveKey = true)
        assertFalse(policy.exhaustedOnHandoff("saved"))
        for (delay in listOf(2000L, 5000L, 10000L)) {
            assertEquals(delay, policy.nextDelayMs("saved", "sshDisconnected", true))
        }
        assertNull(policy.nextDelayMs("saved", "sshDisconnected", true))
        assertEquals(listOf("saved"), policy.prepareNetworkSwitch(emptySet()))
    }

    @Test fun exhaustedHostKeepsIntentWithoutResettingOnReturnOrOtherHostSuccess() {
        val policy = ReconnectPolicy(longArrayOf(1000L, 2000L))
        policy.recordConnected("h1", nonInteractiveKey = true)
        assertEquals(1000L, policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))
        assertEquals(2000L, policy.nextDelayMs("h1", "coreTimeout", allowReconnect = true))
        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h1", "sshUnreachable", allowReconnect = true))
        assertTrue(policy.isEligible("h1"))
        assertTrue(policy.isExhausted("h1"))

        // Returning to foreground, busy state, or another host succeeding must not reset h1.
        val saved = setOf("h1")
        assertTrue(policy.prepareOpen(saved, setOf("h1")).isEmpty())
        assertTrue(policy.prepareOpen(saved, emptySet()).isEmpty())
        policy.recordConnected("h2", nonInteractiveKey = true)
        assertTrue(policy.prepareOpen(saved, emptySet()).isEmpty())
        assertTrue(policy.isExhausted("h1"))
        assertEquals(2, policy.attemptsUsed("h1"))

        // A cold launch starts a fresh policy round.
        val coldLaunch = ReconnectPolicy(longArrayOf(1000L, 2000L))
        assertEquals(listOf("h1"), coldLaunch.prepareOpen(saved, emptySet()))
        assertFalse(coldLaunch.isExhausted("h1"))

        // Manual disconnect clears exhausted desired host completely
        policy.recordManualDisconnect("h1")
        assertFalse(policy.isEligible("h1"))
        assertFalse(policy.isExhausted("h1"))
        assertTrue(policy.prepareNetworkSwitch(emptySet()).isEmpty())
    }

    @Test fun openingChecksAllSavedModesButSkipsBusyHostsAndStopsAtChallenges() {
        val policy = ReconnectPolicy(longArrayOf(1000L, 2000L))
        policy.recordConnected("h1", nonInteractiveKey = true)
        policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true)
        val saved = linkedSetOf("h1", "h2", "h3", "online", "editing")
        val busy = setOf("h1", "online", "editing")
        assertEquals(listOf("h2", "h3"), policy.prepareOpen(saved, busy))
        assertEquals(1, policy.attemptsUsed("h1"))
        assertEquals(0, policy.attemptsUsed("h2"))
        assertEquals(0, policy.attemptsUsed("h3"))

        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h2", "authFailed", allowReconnect = true))
        assertFalse(policy.isEligible("h2"))
        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h3", "autoHostKeyRequired", allowReconnect = true))
        assertFalse(policy.isEligible("h3"))
        assertTrue(policy.prepareNetworkSwitch(listOf("h2", "h3")).isEmpty())
        // Challenges must stay stopped on subsequent foreground returns until manual connect or cold launch.
        assertTrue(policy.prepareOpen(saved, busy).isEmpty())

        // Interactive sessions must not be auto-probed again on foreground returns.
        policy.recordConnected("interactive", nonInteractiveKey = false)
        assertTrue(policy.prepareOpen(setOf("interactive"), emptySet()).isEmpty())
    }

    @Test fun legacyProfilesDefaultToConnectAndExplicitPausesSurviveColdLaunch() {
        val profiles = JSONArray()
        for (mode in listOf("key", "password", "interactive")) {
            profiles.put(json("id" to mode, "mode" to mode, "address" to "same.example"))
        }
        val all = setOf("key", "password", "interactive")
        assertEquals(all, profiles.startupHostIds())
        assertTrue(profiles.setStartupPaused(setOf("key"), true))
        assertFalse(profiles.setStartupPaused(setOf("key", "missing"), true))
        val reopened = JSONArray(profiles.toString())
        assertEquals(setOf("password", "interactive"), reopened.startupHostIds())
        assertTrue(reopened.setStartupPaused(all, true))
        assertTrue(JSONArray(reopened.toString()).startupHostIds().isEmpty())
        assertTrue(reopened.setStartupPaused(setOf("key"), false))
        assertEquals(setOf("key"), JSONArray(reopened.toString()).startupHostIds())
        assertEquals(3, reopened.length())
    }

    @Test fun manualRetryIsProtectedFromNetworkSwitchWhileKeepingAutoEligibility() {
        val policy = ReconnectPolicy(longArrayOf(1000L, 2000L))
        policy.recordConnected("h1", nonInteractiveKey = true)
        policy.markWaitingForNetwork("h1")
        policy.clearTransientState("h1")
        assertTrue(policy.isEligible("h1"))
        assertFalse(policy.isWaitingForNetwork("h1"))
        assertFalse(policy.isExhausted("h1"))
        assertTrue(policy.prepareNetworkSwitch(listOf("h1"), excludedHostIds = listOf("h1")).isEmpty())
        // An ordinary transient failure after manual retry still keeps recovery eligibility
        assertEquals(1000L, policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))
    }

    @Test fun manualRetryFailureAfterOpeningExhaustionDoesNotEnterEstablishedBackoff() {
        val policy = ReconnectPolicy()
        val saved = setOf("h1")
        assertEquals(listOf("h1"), policy.prepareOpen(saved, emptySet()))
        assertEquals(2000L, policy.nextDelayMs("h1", "sshUnreachable", allowReconnect = true))
        assertEquals(5000L, policy.nextDelayMs("h1", "sshUnreachable", allowReconnect = true))
        assertNull(policy.nextDelayMs("h1", "sshUnreachable", allowReconnect = true))
        assertTrue(policy.isExhausted("h1"))

        // Manual retry clears opening budget so a transient failure stops immediately.
        policy.clearTransientState("h1")
        assertFalse(policy.isEligible("h1"))
        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h1", "sshUnreachable", allowReconnect = true))
        assertTrue(policy.prepareNetworkSwitch(saved).isEmpty())
        assertTrue(policy.prepareOpen(saved, emptySet()).isEmpty())

        // Succeeding via manual non-interactive key login restores established session recovery.
        policy.recordConnected("h1", nonInteractiveKey = true)
        assertEquals(2000L, policy.nextDelayMs("h1", "sshDisconnected", allowReconnect = true))
    }

    @Test fun authOrHostKeyFailureAfterSuccessfulLoginStaysStoppedOnForegroundReturn() {
        val policy = ReconnectPolicy()
        val saved = setOf("h1", "h2")
        policy.prepareOpen(saved, emptySet())
        policy.recordConnected("h1", nonInteractiveKey = true)
        policy.recordConnected("h2", nonInteractiveKey = true)

        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h1", "hostKeyChanged", allowReconnect = true))
        assertEquals(ReconnectPolicy.RetryDecision.Stop,
            policy.nextDecision("h2", "authFailed", allowReconnect = true))
        assertTrue(policy.prepareOpen(saved, emptySet()).isEmpty())
        assertTrue(policy.prepareNetworkSwitch(saved).isEmpty())
    }
}
