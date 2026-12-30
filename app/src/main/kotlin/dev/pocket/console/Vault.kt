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
        if (!edit.putString("index", payload).commit()) throw UserError("storageWriteFailed")
    }

    private fun JSONArray.position(id: String) =
        (0 until length()).firstOrNull { getJSONObject(it).text("id") == id }

    @Synchronized fun snapshot(): JSONObject {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        for (i in 0 until hosts.length()) {
            val profile = hosts.getJSONObject(i)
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
        hosts.put(hosts.position(host.id) ?: hosts.length(), host.profile())
        val edit = records.edit()
        removeReconnectIds(setOf(host.id), edit)
        save(data, edit)
    }

    @Synchronized fun deleteHost(id: String) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        hosts.remove(hosts.position(id) ?: return)
        val edit = records.edit()
        removeReconnectIds(setOf(id), edit)
        save(data, edit)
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
        val matching = try {
            val hosts = index().getJSONArray("hosts")
            (0 until hosts.length()).mapNotNull { i ->
                val candidate = try { Host(hosts.getJSONObject(i)) } catch (_: Exception) { null }
                candidate?.takeIf { it.endpoint == host.endpoint }?.id
            }.toSet()
        } catch (_: Exception) {
            setOf(host.id)
        }
        val edit = records.edit().remove(pinRecord(host.endpoint))
        removeReconnectIds(matching, edit)
        if (!edit.commit()) throw UserError("fingerprintRemoveFailed")
    }

    private fun readReconnectIdsOrNull(): Set<String>? {
        if (!records.contains(RECONNECT_RECORD)) return emptySet()
        val bytes = try {
            read(RECONNECT_RECORD)
        } catch (_: Exception) {
            return null
        } ?: return emptySet()
        return ReconnectIntents.decodeOrNull(bytes.toString(Charsets.UTF_8))
    }

    private fun writeReconnectIds(ids: Set<String>, edit: SharedPreferences.Editor) {
        if (ids.isEmpty()) {
            edit.remove(RECONNECT_RECORD)
        } else {
            edit.putString(RECONNECT_RECORD, encrypt(RECONNECT_RECORD, ReconnectIntents.encode(ids).toByteArray(Charsets.UTF_8)))
        }
    }

    private fun removeReconnectIds(ids: Set<String>, edit: SharedPreferences.Editor) {
        if (ids.isEmpty()) return
        val current = readReconnectIdsOrNull()
        if (current == null) {
            // Fail closed: never skip revocation when the stored intent record cannot be read.
            edit.remove(RECONNECT_RECORD)
            return
        }
        val updated = current - ids
        if (updated != current) writeReconnectIds(updated, edit)
    }

    @Synchronized fun removeReconnectHosts(ids: Collection<String>) {
        val targets = ids.filter { it.isNotEmpty() }.toSet()
        if (targets.isEmpty()) return
        val edit = records.edit()
        removeReconnectIds(targets, edit)
        if (!edit.commit()) throw UserError("storageWriteFailed")
    }

    /** Returns only host IDs previously saved with reconnect intent that still exist as key-mode hosts. */
    @Synchronized fun reconnectHosts(): Set<String> {
        val saved = readReconnectIdsOrNull() ?: return emptySet()
        if (saved.isEmpty()) return emptySet()
        val hosts = index().getJSONArray("hosts")
        val eligible = mutableSetOf<String>()
        for (i in 0 until hosts.length()) {
            val host = try { Host(hosts.getJSONObject(i)) } catch (_: Exception) { continue }
            if (host.id in saved && host.mode == "key") eligible.add(host.id)
        }
        return eligible
    }

    @Synchronized fun addReconnectHost(id: String) {
        if (id.isEmpty()) return
        val current = readReconnectIdsOrNull()
        val base = current ?: emptySet()
        val hosts = index().getJSONArray("hosts")
        val exists = (0 until hosts.length()).any { i ->
            val host = try { Host(hosts.getJSONObject(i)) } catch (_: Exception) { return@any false }
            host.id == id && host.mode == "key"
        }
        val updated = if (exists) base + id else base - id
        if (current != null && updated == current) return
        val edit = records.edit()
        writeReconnectIds(updated, edit)
        if (!edit.commit()) throw UserError("storageWriteFailed")
    }

    private companion object {
        const val RECONNECT_RECORD = "reconnect"
    }
}

/** Pure JSON codec for the protected reconnect-intent host ID set. */
internal object ReconnectIntents {
    fun decodeOrNull(raw: String): Set<String>? = try {
        val array = JSONArray(raw)
        buildSet {
            for (i in 0 until array.length()) {
                val id = array.optString(i, "").trim()
                if (id.isNotEmpty()) add(id)
            }
        }
    } catch (_: Exception) {
        null
    }

    fun encode(ids: Set<String>): String = JSONArray().apply {
        ids.sorted().forEach { put(it) }
    }.toString()
}
