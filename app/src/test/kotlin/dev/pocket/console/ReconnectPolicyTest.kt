package dev.pocket.console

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
}
