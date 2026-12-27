package dev.pocket.console

import org.junit.Assert.*
import org.junit.Test

class HostTest {
    private fun profile() = json("address" to "host.example", "user" to "tester")

    @Test fun connectionSettingsRoundTripWithoutCredentials() {
        val host = Host(profile().put("password", "sample").put("otp", "sample"))
        val restored = Host(host.profile())
        assertEquals(host.id, restored.id)
        assertEquals("[host.example]:22", restored.endpoint)
        assertFalse(host.profile().toString().contains("sample"))
        assertEquals("password,keyboard-interactive", restored.authenticationOrder)
    }

    @Test fun allLoginModesCanAnswerKeyboardInteractive() {
        val key = Host(profile().put("key", "id").put("mode", "key"))
        assertEquals("publickey,keyboard-interactive,password", key.authenticationOrder)
        val interactive = Host(profile().put("mode", "interactive"))
        assertEquals("keyboard-interactive,password", interactive.authenticationOrder)
        assertThrows(IllegalArgumentException::class.java) { Host(profile().put("mode", "key")) }
    }

    @Test fun hostAndPortValidationSupportsIpv6AndRejectsMalformedValues() {
        val host = Host(profile().put("address", "[2001:db8::7]").put("port", "2222"))
        assertEquals("2001:db8::7", host.address)
        assertEquals("[2001:db8::7]:2222", host.endpoint)
        for (bad in listOf("box:22", "", "a/b", "host abc", "user@host")) {
            assertThrows(IllegalArgumentException::class.java) { Host(profile().put("address", bad)) }
        }
        for (bad in listOf("0", 65536, 22.5, "twenty-two")) {
            assertThrows(IllegalArgumentException::class.java) { Host(profile().put("port", bad)) }
        }
    }

    @Test fun onlyValidatedCoreArgumentsReachTheRemoteExecChannel() {
        val host = Host(profile().put("executable", "/opt/cli/hc").put("session", "work-2"))
        assertEquals("/opt/cli/hc connect --session work-2", host.command())
        assertEquals("herdr-core connect", Host(profile().put("executable", "herdr-core")).command())
        for (bad in listOf("../hc", "sh", "/usr/bin/hc;echo", "hc\necho", "~/bin/hc", "--version")) {
            assertThrows(IllegalArgumentException::class.java) { Host(profile().put("executable", bad)) }
        }
        for (bad in listOf("-bad", "bad;echo", "a/b", "a b", "a\nb", "a".repeat(65))) {
            assertThrows(IllegalArgumentException::class.java) { Host(profile().put("session", bad)) }
        }
    }
}
