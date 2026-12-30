package dev.pocket.console

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The profile index, each private key, and each pinned fingerprint are separate AES-GCM records. */
internal class Vault(context: Context) : SshAuth.Pins {
    private val records = context.getSharedPreferences("pocket", Context.MODE_PRIVATE)
    private val preferencesDirectory = File(context.dataDir, "shared_prefs")

    // Android can return an empty map if the preferences XML was truncated.
    // A fresh vault has never written an index or a backup.
    private fun requireNewVault() {
        if (records.all.isNotEmpty() || File(preferencesDirectory, "pocket.xml").exists() ||
            File(preferencesDirectory, "pocket.xml.bak").exists()) throw UserError("storageError")
    }

    private val key: SecretKey by lazy {
        val alias = "pocket.v1"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(alias)) {
            store.getKey(alias, null) as SecretKey
        } else {
            // A transferred vault can outlive its device-bound key.
            requireNewVault()
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            val purpose = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            generator.init(
                KeyGenParameterSpec.Builder(alias, purpose)
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build()
            )
            generator.generateKey()
        }
    }

    private fun encrypt(name: String, data: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(name.toByteArray())
        val encoder = Base64.getEncoder()
        return encoder.encodeToString(cipher.iv) + "." + encoder.encodeToString(cipher.doFinal(data))
    }

    private fun read(name: String): ByteArray? {
        val raw = records.getString(name, null) ?: return null
        val parts = raw.split('.', limit = 2)
        if (parts.size != 2) throw UserError("storageError")
        val decoder = Base64.getDecoder()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, decoder.decode(parts[0])))
        cipher.updateAAD(name.toByteArray())
        return cipher.doFinal(decoder.decode(parts[1]))
    }

    private fun index(): JSONObject {
        val bytes = read("index")
        if (bytes == null) {
            requireNewVault()
            return json("hosts" to JSONArray(), "keys" to JSONArray())
        }
        return JSONObject(bytes.toString(Charsets.UTF_8)).apply {
            getJSONArray("hosts")
            getJSONArray("keys")
        }
    }

    private fun save(data: JSONObject, edit: SharedPreferences.Editor = records.edit()) {
        val payload = encrypt("index", data.toString().toByteArray())
        // Preview 41 stored a list of successful logins. Pauses now belong to the saved profiles.
        if (!edit.remove("reconnect").putString("index", payload).commit()) throw UserError("storageWriteFailed")
    }

    private fun JSONArray.position(id: String) =
        (0 until length()).firstOrNull { getJSONObject(it).text("id") == id }

    @Synchronized fun snapshot(): JSONObject {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        for (i in 0 until hosts.length()) {
            val profile = hosts.getJSONObject(i)
            profile.put("startupPaused", profile.optBoolean("startupPaused"))
            find(Host(profile).endpoint)?.let { profile.put("fingerprint", it) }
        }
        return data
    }

    @Synchronized fun host(id: String): Host {
        val hosts = index().getJSONArray("hosts")
        val at = hosts.position(id) ?: throw UserError("hostNotFound")
        return Host(hosts.getJSONObject(at))
    }

    @Synchronized fun saveHost(host: Host) {
        val data = index()
        validate(host.key.isEmpty() || data.getJSONArray("keys").position(host.key) != null, "selectKey")
        val hosts = data.getJSONArray("hosts")
        val position = hosts.position(host.id) ?: hosts.length()
        val profile = host.profile()
        if (hosts.optJSONObject(position)?.optBoolean("startupPaused") == true) {
            profile.put("startupPaused", true)
        }
        hosts.put(position, profile)
        save(data)
    }

    @Synchronized fun deleteHost(id: String) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        hosts.remove(hosts.position(id) ?: return)
        save(data)
    }

    // Disconnect all applies to the latest stored profiles, including queued edits.
    @Synchronized fun setStartupPaused(ids: Set<String>?, paused: Boolean) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        val targets = ids ?: hosts.startupHostIds()
        if (hosts.setStartupPaused(targets, paused)) save(data)
    }

    @Synchronized fun addKey(label: String, bytes: ByteArray): String {
        try {
            validate(label.length in 1..64, "keyNameRequired")
            val metadata = Identities.describe(label, bytes)
            val id = metadata.getString("id")
            val data = index()
            data.getJSONArray("keys").put(metadata)
            val name = "identity.$id"
            save(data, records.edit().putString(name, encrypt(name, bytes)))
            return id
        } finally {
            bytes.fill(0)
        }
    }

    @Synchronized fun privateKey(host: Host): ByteArray? {
        if (host.key.isEmpty()) return null
        return read("identity.${host.key}") ?: throw UserError("keyNotFound")
    }

    @Synchronized fun publicKey(id: String): String {
        val keys = index().getJSONArray("keys")
        val at = keys.position(id) ?: throw UserError("keyNotFound")
        val value = keys.getJSONObject(at).text("publicKey")
        validate(value.isNotEmpty(), "publicKeyUnavailable")
        return value
    }

    @Synchronized fun deleteKey(id: String) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        validate((0 until hosts.length()).none { hosts.getJSONObject(it).text("key") == id }, "keyInUse")
        val keys = data.getJSONArray("keys")
        keys.remove(keys.position(id) ?: return)
        save(data, records.edit().remove("identity.$id"))
    }

    private fun pinRecord(endpoint: String) = "pin." + fingerprint(endpoint.toByteArray())

    @Synchronized override fun find(endpoint: String): String? = try {
        read(pinRecord(endpoint))?.toString(Charsets.UTF_8)
    } catch (e: Exception) {
        throw UserError("fingerprintReadFailed", e)
    }

    @Synchronized override fun remember(endpoint: String, fingerprint: String): Boolean {
        find(endpoint)?.let { return it == fingerprint }
        val name = pinRecord(endpoint)
        val record = encrypt(name, fingerprint.toByteArray())
        if (!records.edit().putString(name, record).commit()) throw UserError("fingerprintWriteFailed")
        return true
    }

    @Synchronized fun forgetPin(host: Host) {
        if (!records.edit().remove(pinRecord(host.endpoint)).commit()) {
            throw UserError("fingerprintRemoveFailed")
        }
    }
}

/** Older installations have no pause field. All their profiles get a first connection attempt. */
internal fun JSONArray.startupHostIds(): Set<String> = buildSet {
    for (i in 0 until length()) {
        val profile = getJSONObject(i)
        if (!profile.optBoolean("startupPaused")) add(profile.text("id"))
    }
}

internal fun JSONArray.setStartupPaused(ids: Set<String>, paused: Boolean): Boolean {
    var changed = false
    for (i in 0 until length()) {
        val profile = getJSONObject(i)
        if (profile.text("id") in ids && profile.optBoolean("startupPaused") != paused) {
            profile.put("startupPaused", paused)
            changed = true
        }
    }
    return changed
}
