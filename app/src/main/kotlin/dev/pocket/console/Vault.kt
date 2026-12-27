package dev.pocket.console

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The profile index, each private key, and each pinned fingerprint are separate AES-GCM records. */
internal class Vault(context: Context) : SshAuth.Pins {
    private val records = context.getSharedPreferences("pocket", Context.MODE_PRIVATE)
    private val key: SecretKey by lazy {
        val alias = "pocket.v1"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(alias)) {
            store.getKey(alias, null) as SecretKey
        } else {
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
        check(parts.size == 2) { "本机存储格式异常" }
        val decoder = Base64.getDecoder()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, decoder.decode(parts[0])))
        cipher.updateAAD(name.toByteArray())
        return cipher.doFinal(decoder.decode(parts[1]))
    }

    private fun index(): JSONObject {
        val bytes = read("index") ?: return json("hosts" to JSONArray(), "keys" to JSONArray())
        return JSONObject(bytes.toString(Charsets.UTF_8))
    }

    private fun save(data: JSONObject, edit: SharedPreferences.Editor = records.edit()) {
        val payload = encrypt("index", data.toString().toByteArray())
        check(edit.putString("index", payload).commit()) { "本机存储写入失败" }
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
        val at = requireNotNull(hosts.position(id)) { "找不到这台主机" }
        return Host(hosts.getJSONObject(at))
    }

    @Synchronized fun saveHost(host: Host) {
        val data = index()
        require(host.key.isEmpty() || data.getJSONArray("keys").position(host.key) != null) {
            "请选择可用的私钥"
        }
        val hosts = data.getJSONArray("hosts")
        hosts.put(hosts.position(host.id) ?: hosts.length(), host.profile())
        save(data)
    }

    @Synchronized fun deleteHost(id: String) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        hosts.remove(hosts.position(id) ?: return)
        save(data)
    }

    @Synchronized fun addKey(label: String, bytes: ByteArray): String {
        try {
            require(label.length in 1..64) { "请填写密钥名称" }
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
        return requireNotNull(read("identity.${host.key}")) { "私钥已删除，请重新选择" }
    }

    @Synchronized fun publicKey(id: String): String {
        val keys = index().getJSONArray("keys")
        val at = requireNotNull(keys.position(id)) { "密钥已删除" }
        val value = keys.getJSONObject(at).text("publicKey")
        require(value.isNotEmpty()) { "这把私钥没有可用的公钥" }
        return value
    }

    @Synchronized fun deleteKey(id: String) {
        val data = index()
        val hosts = data.getJSONArray("hosts")
        require((0 until hosts.length()).none { hosts.getJSONObject(it).text("key") == id }) {
            "主机仍在使用这把密钥，请先修改它的登录方式"
        }
        val keys = data.getJSONArray("keys")
        keys.remove(keys.position(id) ?: return)
        save(data, records.edit().remove("identity.$id"))
    }

    private fun pinRecord(endpoint: String) = "pin." + fingerprint(endpoint.toByteArray())

    @Synchronized override fun find(endpoint: String): String? = try {
        read(pinRecord(endpoint))?.toString(Charsets.UTF_8)
    } catch (e: Exception) {
        throw IllegalStateException("无法读取已保存的主机指纹", e)
    }

    @Synchronized override fun remember(endpoint: String, fingerprint: String): Boolean {
        find(endpoint)?.let { return it == fingerprint }
        val name = pinRecord(endpoint)
        val record = encrypt(name, fingerprint.toByteArray())
        check(records.edit().putString(name, record).commit()) { "无法保存主机指纹" }
        return true
    }

    @Synchronized fun forgetPin(host: Host) {
        check(records.edit().remove(pinRecord(host.endpoint)).commit()) { "无法移除主机指纹" }
    }
}
