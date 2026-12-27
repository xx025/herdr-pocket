package dev.pocket.console

import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.concurrent.CancellationException

class SshAuthTest {
    private val host = Host(json("address" to "BOX.local", "port" to 2200, "user" to "tester"))
    private val pins = mutableMapOf<String, String>()
    private val requests = mutableListOf<Challenge>()
    private val notices = mutableListOf<String>()
    private var answers: Array<String>? = emptyArray()

    private fun newAuth() = SshAuth(host, object : SshAuth.Pins {
        override fun find(endpoint: String) = pins[endpoint]
        override fun remember(endpoint: String, fingerprint: String): Boolean {
            return pins.getOrPut(endpoint) { fingerprint } == fingerprint
        }
    }, object : SshAuth.Interaction {
        override fun request(challenge: Challenge): Array<String>? {
            requests.add(challenge)
            return answers
        }

        override fun notice(message: String) {
            notices.add(message)
        }
    })

    private fun hostKey(): ByteArray {
        val pair = KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
        return try {
            pair.publicKeyBlob
        } finally {
            pair.dispose()
        }
    }

    @Test fun decliningFirstTrustSavesNothing() {
        answers = null
        assertThrows(CancellationException::class.java) { newAuth().check(host.address, hostKey()) }
        assertTrue(pins.isEmpty())
    }

    @Test fun pinIsScopedToEndpointAndChangedKeyFailsBeforeAuthentication() {
        val first = hostKey()
        assertEquals(HostKeyRepository.OK, newAuth().check(host.address, first))
        assertEquals(Challenge.Kind.HOST_KEY, requests.single().kind)
        assertEquals("ssh-ed25519", requests.single().algorithm)
        assertEquals(fingerprint(first), requests.single().fingerprint)
        assertEquals(fingerprint(first), pins["[box.local]:2200"])
        assertEquals(HostKeyRepository.OK, newAuth().check(host.address, first))
        assertEquals(HostKeyRepository.CHANGED, newAuth().check(host.address, hostKey()))
        assertEquals(1, requests.size)
        assertEquals(fingerprint(first), pins[host.endpoint])
    }

    @Test fun passwordAndKeyPassphraseAreConsumedOnceAndNeverReusedAsOtp() {
        val auth = newAuth()
        answers = arrayOf("synthetic-password")
        assertTrue(auth.promptPassword(""))
        assertEquals("synthetic-password", auth.getPassword())
        assertNull(auth.getPassword())
        answers = arrayOf("synthetic-passphrase")
        auth.promptPassphrase("")
        assertEquals("synthetic-passphrase", auth.getPassphrase())
        assertNull(auth.getPassphrase())
        answers = arrayOf("018291")
        val response = auth.promptKeyboardInteractive("", "", "", arrayOf("Verification code:"), booleanArrayOf(false))
        assertArrayEquals(arrayOf("018291"), response)
        assertEquals(listOf(Challenge.Kind.PASSWORD, Challenge.Kind.PASSPHRASE, Challenge.Kind.INTERACTIVE),
            requests.map { it.kind })
        assertEquals("Verification code:", requests.last().prompts.single().label)
    }

    @Test fun pastedOtpKeepsLeadingZerosAndOnlyRemovesFormattingFromNumericCodes() {
        val auth = newAuth()
        val grouped = " 001\u202F020\r\n"
        for (prompt in listOf("Verification code:", "OTP:", "Google Authenticator code", "请输入验证码", "One-time password:")) {
            answers = arrayOf(grouped, grouped)
            val response = auth.promptKeyboardInteractive("", "", "", arrayOf("Password:", prompt),
                booleanArrayOf(false, false))
            assertArrayEquals(arrayOf(grouped, "001020"), response)
        }
        val field = Prompt("TOTP")
        assertEquals("00100203", field.response("\u200E0010\u00A00203\u200B"))
        assertEquals("000123", field.response("000 123"))
        for (text in listOf("", "12 34", "abcdef gh", "123-456", "otp: 000 123", "123456 123456")) {
            assertEquals(text, field.response(text))
        }
        for (prompt in listOf("Password:", "Response:", "Duo OTP", "OTP or backup code", "Password + OTP", "恢复验证码")) {
            assertEquals(grouped, Prompt(prompt).response(grouped))
        }
    }

    @Test fun preservesMultiFieldEchoFlagsAndIndependentRounds() {
        val auth = newAuth()
        answers = arrayOf("choice", "answer")
        val fields = arrayOf("Method:", "Password:")
        val first = auth.promptKeyboardInteractive("", "Login", "Pick one", fields, booleanArrayOf(true, false))
        assertArrayEquals(answers, first)
        val challenge = requests.single()
        assertEquals("Login\nPick one", challenge.details)
        assertEquals(listOf(Prompt("Method:", true), Prompt("Password:", false)), challenge.prompts)
        answers = arrayOf("")
        assertEquals("", auth.promptKeyboardInteractive("", "", "", arrayOf("Confirm"), booleanArrayOf(false)).single())
        assertEquals(2, requests.size)
    }

    @Test fun pushAcknowledgesAnInformationOnlyRoundWithoutRequestingInput() {
        val response = newAuth().promptKeyboardInteractive("", "Duo", "Check device", emptyArray(), booleanArrayOf())
        assertTrue(response.isEmpty())
        assertEquals(listOf("Duo\nCheck device"), notices)
        assertTrue(requests.isEmpty())
    }

    @Test fun cancelledOrIncompleteChallengeCannotFallThroughToAnotherCredential() {
        for (answer in listOf(null, emptyArray<String>())) {
            answers = answer
            assertThrows(CancellationException::class.java) {
                newAuth().promptKeyboardInteractive("", "", "", arrayOf("Code"), booleanArrayOf(false))
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            newAuth().promptKeyboardInteractive("", "", "", arrayOf("Code"), booleanArrayOf())
        }
    }

    @Test fun ed25519ImportPreservesTheOriginalFileAndOnlyExposesPublicMetadata() {
        val privateKey = Identities.generate()
        val original = privateKey.copyOf()
        val metadata = Identities.describe("fixture", privateKey)
        assertArrayEquals(original, privateKey)
        assertTrue(metadata.getString("publicKey").startsWith("ssh-ed25519 "))
        assertFalse(metadata.getBoolean("encrypted"))
        assertFalse(metadata.toString().contains("PRIVATE KEY"))
        val pair = KeyPair.load(JSch(), privateKey, null)
        try {
            val buffer = ByteArrayOutputStream()
            pair.writeOpenSSHv1PrivateKey(buffer, "fixture passphrase".toByteArray())
            val locked = Identities.describe("encrypted fixture", buffer.toByteArray())
            assertTrue(locked.getBoolean("encrypted"))
            assertEquals(metadata.text("fingerprint"), locked.text("fingerprint"))
            assertEquals(metadata.text("publicKey"), locked.text("publicKey"))
        } finally {
            pair.dispose()
        }
    }
}
