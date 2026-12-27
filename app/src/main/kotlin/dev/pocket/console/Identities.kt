package dev.pocket.console

import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.KeyPair
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.UUID

internal object Identities {
    const val LIMIT = 128 * 1024

    fun generate(): ByteArray {
        val pair = KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
        try {
            pair.publicKeyComment = "herdr-pocket"
            val out = ByteArrayOutputStream()
            pair.writeOpenSSHv1PrivateKey(out, null)
            return out.toByteArray()
        } finally {
            pair.dispose()
        }
    }

    fun describe(label: String, data: ByteArray): JSONObject {
        require(data.size in 1..LIMIT) { "请选择不超过 128 KB 的 SSH 私钥文件" }
        val copy = data.copyOf()
        val pair = try {
            KeyPair.load(JSch(), copy, null) ?: throw JSchException("invalid privatekey")
        } finally {
            copy.fill(0)
        }
        try {
            // Some encrypted PEM files only expose the public key after decryption.
            val blob = pair.publicKeyBlob
            val publicKey = if (blob == null) "" else {
                val out = ByteArrayOutputStream()
                pair.writePublicKey(out, "herdr-pocket")
                out.toString("UTF-8").trim()
            }
            return json(
                "id" to UUID.randomUUID().toString(), "name" to label,
                "algorithm" to pair.keyTypeString.ifBlank { "PKCS#8" }, "encrypted" to pair.isEncrypted,
                "publicKey" to publicKey, "fingerprint" to (blob?.let(::fingerprint) ?: "")
            )
        } finally {
            pair.dispose()
        }
    }
}
