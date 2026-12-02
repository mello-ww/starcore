package com.starcore.mobile.widgets

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The server the widgets read: its origin, the widget credential and the app's accent colour. */
data class ServerRef(val origin: String, val token: String, val accent: Int)

/**
 * What the home screen widgets keep between refreshes: the server they read (its credential
 * sealed with a key in the Android Keystore, like the background backup's), each widget's
 * choice, and the last good snapshot. Signing out forgets all of it.
 */
class WidgetStore(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** A widget credential for `origin` (its session id kept to revoke it when signing out). */
    fun saveServer(origin: String, token: String, sessionId: String?, accent: Int) {
        val previous = prefs.getString(ORIGIN, null)
        val editor = prefs.edit().putString(ORIGIN, origin).putString(TOKEN, seal(token)).putInt(ACCENT, accent)
            .putBoolean(WIDGET_CREDENTIAL, true).remove(FETCH)
        if (sessionId != null) editor.putString(SESSION_ID, sessionId) else editor.remove(SESSION_ID)
        // another server: nothing read from the previous one may show
        if (previous != null && previous != origin) editor.remove(SNAPSHOT)
        editor.apply()
    }

    /** The server at `origin` refused one more device credential: the widgets say so. */
    fun markFull(origin: String) {
        val previous = prefs.getString(ORIGIN, null)
        val editor = prefs.edit().putString(ORIGIN, origin).remove(TOKEN).remove(SESSION_ID)
            .remove(WIDGET_CREDENTIAL).putString(FETCH, Fetch.FULL.name)
        if (previous != null && previous != origin) editor.remove(SNAPSHOT)
        editor.apply()
    }

    fun needsCredential(origin: String): Boolean =
        WidgetRules.needsCredential(
            heldOrigin = prefs.getString(ORIGIN, null)?.takeIf { prefs.contains(TOKEN) },
            widgetCredential = prefs.getBoolean(WIDGET_CREDENTIAL, false),
            last = lastFetch(),
            origin = origin,
        )

    fun saveAccent(accent: Int) {
        prefs.edit().putInt(ACCENT, accent).apply()
    }

    fun server(): ServerRef? {
        val origin = prefs.getString(ORIGIN, null) ?: return null
        val token = prefs.getString(TOKEN, null)?.let(::open) ?: return null
        return ServerRef(origin, token, prefs.getInt(ACCENT, DEFAULT_ACCENT))
    }

    fun accent(): Int = prefs.getInt(ACCENT, DEFAULT_ACCENT)

    /** The origin of the server the widgets read (or were refused one more device by), or null. */
    fun origin(): String? = prefs.getString(ORIGIN, null)

    /** Whether the app has handed over a server, without opening its credential. */
    fun hasServer(): Boolean = prefs.contains(ORIGIN) && prefs.contains(TOKEN)

    /**
     * Signing out: the server, its credential and everything read from it; the credential's
     * session id, to revoke, or null. Each widget's choice stays.
     */
    fun forget(): String? {
        val sessionId = prefs.getString(SESSION_ID, null)
        prefs.edit().remove(ORIGIN).remove(TOKEN).remove(SESSION_ID).remove(WIDGET_CREDENTIAL).remove(SNAPSHOT)
            .putString(FETCH, Fetch.SIGNED_OUT.name).apply()
        return sessionId
    }

    fun saveInstance(appWidgetId: Int, config: InstanceConfig) {
        prefs.edit().putString("$INSTANCE$appWidgetId", config.toJson().toString()).apply()
    }

    fun instance(appWidgetId: Int): InstanceConfig? {
        val raw = prefs.getString("$INSTANCE$appWidgetId", null) ?: return null
        return try { InstanceConfig.fromJson(JSONObject(raw)) } catch (_: Exception) { null }
    }

    fun removeInstance(appWidgetId: Int) {
        prefs.edit().remove("$INSTANCE$appWidgetId").apply()
    }

    fun saveResult(fetch: Fetch, snapshot: Snapshot?) {
        val editor = prefs.edit().putString(FETCH, fetch.name)
        if (snapshot != null) editor.putString(SNAPSHOT, snapshot.toJson().toString())
        editor.apply()
    }

    fun snapshot(): Snapshot? {
        val raw = prefs.getString(SNAPSHOT, null) ?: return null
        return try { Snapshot.fromJson(JSONObject(raw)) } catch (_: Exception) { null }
    }

    fun lastFetch(): Fetch = prefs.getString(FETCH, null)?.let { name -> Fetch.values().firstOrNull { it.name == name } }
        ?: Fetch.UNREACHABLE

    private fun seal(token: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)
    }

    private fun open(value: String): String? = try {
        val (iv, sealed) = value.split(":", limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        String(cipher.doFinal(sealed), Charsets.UTF_8)
    } catch (_: Exception) {
        null
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    companion object {
        private const val PREFS = "starcore.widgets"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "starcore.widgets.credential"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val ORIGIN = "server.origin"
        private const val TOKEN = "server.token"
        private const val SESSION_ID = "server.session"
        // the token is a widget credential, not the app's session handed over before
        private const val WIDGET_CREDENTIAL = "server.widgets"
        private const val ACCENT = "server.accent"
        private const val SNAPSHOT = "snapshot"
        private const val FETCH = "fetch"
        private const val INSTANCE = "instance."

        /** StarCore's default accent (mobile/src/theme/tokens.ts) until the app hands over its own. */
        const val DEFAULT_ACCENT = 0xFFB76FFF.toInt()
    }
}
