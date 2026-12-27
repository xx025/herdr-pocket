package dev.pocket.console

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.Locale

class AppLanguageTest {
    private fun messages(directory: String) =
        JSONObject(File("src/main/res/$directory/messages.json").readText())

    @Test fun systemLanguageMapsAllChineseVariantsToSimplifiedChinese() {
        for (tag in listOf("zh", "zh-Hans-CN", "zh-Hant-TW", "zh-HK")) {
            assertEquals(Locale.SIMPLIFIED_CHINESE, interfaceLocale("system", Locale.forLanguageTag(tag)))
        }
        for (locale in listOf(Locale.US, Locale.FRANCE, Locale.JAPAN, Locale.ROOT)) {
            assertEquals(Locale.ENGLISH, interfaceLocale("system", locale))
        }
    }

    @Test fun explicitChoiceOverridesTheSystemAndUnknownChoicesFollowIt() {
        assertEquals(Locale.ENGLISH, interfaceLocale("en", Locale.CHINA))
        assertEquals(Locale.SIMPLIFIED_CHINESE, interfaceLocale("zh-CN", Locale.US))
        assertEquals(Locale.SIMPLIFIED_CHINESE, interfaceLocale("unknown", Locale.CHINA))
    }

    @Test fun bothCatalogsDefineTheSameMessagesAndPlaceholders() {
        val english = messages("raw")
        val chinese = messages("raw-zh")
        val keys = english.keys().asSequence().toSet()
        assertEquals(keys, chinese.keys().asSequence().toSet())
        fun fields(text: String) = Regex("""\{\w+}""").findAll(text).map { it.value }.sorted().toList()
        for (key in keys) {
            val en = english.getString(key)
            val zh = chinese.getString(key)
            assertTrue(key, en.isNotBlank() && zh.isNotBlank())
            assertEquals(key, fields(en), fields(zh))
        }
    }

    @Test fun nativeAndWebLabelsComeFromTheSameLanguage() {
        val catalog = AppLanguage.Catalog("system", Locale.SIMPLIFIED_CHINESE, messages("raw-zh"))
        val payload = JSONObject(catalog.payload)
        assertEquals("system", payload.getString("preference"))
        assertEquals("zh-CN", payload.getString("tag"))
        assertEquals(BuildConfig.VERSION_NAME, payload.getString("version"))
        assertEquals("确认主机指纹", catalog["verifyFingerprint"])
        assertEquals(catalog["verifyFingerprint"], payload.getJSONObject("messages").getString("verifyFingerprint"))
        val invalid = assertThrows(UserError::class.java) {
            Host(json("address" to "example.org", "user" to "tester", "port" to 65536))
        }
        assertEquals("invalidPort", invalid.key)
        assertEquals("端口需要在 1 到 65535 之间", catalog[invalid.key])
    }
}
