package com.starcore.mobile.widgets

import android.graphics.Color
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.starcore.mobile.sync.SyncRules
import java.util.concurrent.Executors

/**
 * The app's side of the home screen widget (src/widgets/): it hands over the active server's
 * origin and session when signed in, the accent when it changes, and makes the widget forget
 * everything when signing out. Keystore and preference work runs off the JS thread.
 */
class StarCoreWidgetsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private val store by lazy { WidgetStore(reactApplicationContext) }

    override fun getName(): String = "StarCoreWidgets"

    @ReactMethod
    fun handOver(address: String, token: String, promise: Promise) = background(promise) {
        val origin = SyncRules.origin(address)
            ?: throw IllegalArgumentException("the server's address must be http or https, with nothing after the host")
        require(token.isNotBlank()) { "no session to hand over" }
        store.saveServer(origin, token, store.accent())
        if (StarCoreWidgetProvider.ids(reactApplicationContext).isNotEmpty()) {
            WidgetRefreshWorker.schedule(reactApplicationContext)
            WidgetRefreshWorker.runNow(reactApplicationContext)
        }
    }

    @ReactMethod
    fun setAccent(color: String, promise: Promise) = background(promise) {
        store.saveAccent(Color.parseColor(color))
        StarCoreWidgetProvider.drawAll(reactApplicationContext)
    }

    @ReactMethod
    fun forget(promise: Promise) = background(promise) {
        store.forget()
        WidgetRefreshWorker.cancel(reactApplicationContext)
        StarCoreWidgetProvider.drawAll(reactApplicationContext)
    }

    private fun background(promise: Promise, work: () -> Unit) {
        worker.execute {
            try {
                work()
                promise.resolve(null)
            } catch (error: Exception) {
                promise.reject("widgets", error.message, error)
            }
        }
    }
}
