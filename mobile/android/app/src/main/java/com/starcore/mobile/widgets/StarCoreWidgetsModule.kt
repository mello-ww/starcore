package com.starcore.mobile.widgets

import android.graphics.Color
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.starcore.mobile.sync.SyncRules
import java.util.concurrent.Executors

/**
 * The app's side of the home screen widget (src/widgets/): it hands over the active server's
 * origin and a widget credential the app asked for (limited to the home screen widgets), the
 * accent when it changes, and makes the widget forget everything when signing out. Keystore and
 * preference work runs off the JS thread.
 */
class StarCoreWidgetsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private val store by lazy { WidgetStore(reactApplicationContext) }

    override fun getName(): String = "StarCoreWidgets"

    override fun getConstants(): Map<String, Any> =
        mapOf("deviceName" to listOf(Build.MANUFACTURER, Build.MODEL).filter { !it.isNullOrBlank() }.joinToString(" "))

    @ReactMethod
    fun needsCredential(address: String, promise: Promise) = background(promise) {
        store.needsCredential(origin(address))
    }

    @ReactMethod
    fun handOver(address: String, token: String, sessionId: String?, promise: Promise) = background(promise) {
        require(token.isNotBlank()) { "no credential to hand over" }
        store.saveServer(origin(address), token, sessionId, store.accent())
        refresh()
        null
    }

    @ReactMethod
    fun full(address: String, promise: Promise) = background(promise) {
        store.markFull(origin(address))
        StarCoreWidgetProvider.drawAll(reactApplicationContext)
        null
    }

    @ReactMethod
    fun setAccent(color: String, promise: Promise) = background(promise) {
        store.saveAccent(Color.parseColor(color))
        StarCoreWidgetProvider.drawAll(reactApplicationContext)
        null
    }

    /**
     * Signing out of the server at `address`, or removing it from the app: forgotten when it is
     * the one the widgets read (whatever they read, without an address). A widget that reads
     * another server keeps it, and the answer is null.
     */
    @ReactMethod
    fun forget(address: String?, promise: Promise) = background(promise) {
        if (!WidgetRules.reads(store.origin(), address, address?.let(SyncRules::origin))) {
            null
        } else {
            val sessionId = store.forget()
            WidgetRefreshWorker.cancel(reactApplicationContext)
            StarCoreWidgetProvider.drawAll(reactApplicationContext)
            sessionId
        }
    }

    private fun origin(address: String): String = SyncRules.origin(address)
        ?: throw IllegalArgumentException("the server's address must be http or https, with nothing after the host")

    private fun refresh() {
        if (StarCoreWidgetProvider.ids(reactApplicationContext).isNotEmpty()) {
            WidgetRefreshWorker.schedule(reactApplicationContext)
            WidgetRefreshWorker.runNow(reactApplicationContext)
        }
    }

    private fun background(promise: Promise, work: () -> Any?) {
        worker.execute {
            try {
                promise.resolve(work())
            } catch (error: Exception) {
                promise.reject("widgets", error.message, error)
            }
        }
    }
}
