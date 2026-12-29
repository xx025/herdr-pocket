package dev.pocket.console

import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import org.json.JSONObject
import java.util.Locale

/** Local errors carry a catalog key. Text from an SSH server never goes through this lookup. */
internal class UserError(val key: String, cause: Throwable? = null) : IllegalArgumentException(key, cause)

internal fun validate(condition: Boolean, key: String) {
    if (!condition) throw UserError(key)
}

internal fun interfaceLocale(preference: String, system: Locale): Locale = when (preference) {
    "en" -> Locale.ENGLISH
    "zh-CN" -> Locale.SIMPLIFIED_CHINESE
    else -> if (system.language == "zh") Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
}

/** The native dialogs and the offline UI share one immutable catalog per language. */
internal class AppLanguage(private val context: Context) {
    private val settings = context.getSharedPreferences("display", Context.MODE_PRIVATE)

    class Catalog(preference: String, val locale: Locale, private val messages: JSONObject) {
        val payload = json(
            "preference" to preference, "tag" to locale.toLanguageTag(),
            "version" to BuildConfig.VERSION_NAME, "messages" to messages
        ).toString()

        operator fun get(key: String): String = messages.getString(key)
    }

    @Volatile
    var current = load(settings.getString("language", null) ?: "system")
        private set

    // App resources can promote a secondary language when the first one lacks a matching script.
    private fun preferredLocale(): Locale {
        if (Build.VERSION.SDK_INT >= 33) {
            context.getSystemService(LocaleManager::class.java)?.let { manager ->
                val appLocales = manager.applicationLocales
                return if (appLocales.isEmpty) manager.systemLocales[0] else appLocales[0]
            }
        }
        return Resources.getSystem().configuration.locales[0]
    }

    private fun load(preference: String): Catalog {
        val locale = interfaceLocale(preference, preferredLocale())
        val configuration = Configuration().apply { setLocale(locale) }
        val resources = context.createConfigurationContext(configuration).resources
        val messages = resources.openRawResource(R.raw.messages).bufferedReader().use { JSONObject(it.readText()) }
        return Catalog(preference, locale, messages)
    }

    fun select(preference: String) {
        validate(preference in setOf("system", "en", "zh-CN"), "invalidInput")
        val selected = load(preference)
        if (!settings.edit().putString("language", preference).commit()) throw UserError("storageWriteFailed")
        current = selected
    }
}
