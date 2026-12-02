package com.starcore.mobile.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import com.starcore.mobile.R

/**
 * Shown when a StarCore widget is placed (or reconfigured): the widgets every enabled Satellite
 * declares, and black and white or the app's accent. Built from the last snapshot, or from a
 * read of the server when there is none yet.
 */
class WidgetConfigActivity : Activity() {
    private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID
    private lateinit var store: WidgetStore
    private lateinit var content: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        appWidgetId = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            ?: AppWidgetManager.INVALID_APPWIDGET_ID
        // leaving without a choice removes the widget the launcher was placing
        setResult(RESULT_CANCELED, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
        // the activity is exported for the launcher: only one of this app's own widgets is configured
        val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)?.provider
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID ||
            provider != ComponentName(this, StarCoreWidgetProvider::class.java)
        ) {
            finish()
            return
        }
        store = WidgetStore(this)
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(32))
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(0xFF000000.toInt())
            addView(content)
        })

        val snapshot = store.snapshot()
        when {
            !store.hasServer() -> showSignedOut()
            snapshot != null -> showChoices(snapshot)
            else -> {
                showMessage("Reading your StarCore…")
                Thread {
                    val server = store.server()
                    val (fetch, fresh) = if (server != null) WidgetClient(server.origin, server.token).fetch(null, emptySet()) else Fetch.SIGNED_OUT to null
                    store.saveResult(fetch, fresh)
                    runOnUiThread {
                        when {
                            fetch == Fetch.SIGNED_OUT -> showSignedOut()
                            fresh != null -> showChoices(fresh)
                            else -> showMessage("StarCore could not be reached. Try again when the server is up.")
                        }
                    }
                }.start()
            }
        }
    }

    private fun showChoices(snapshot: Snapshot) {
        content.removeAllViews()
        header()
        val choices = WidgetRules.available(snapshot)
        if (choices.isEmpty()) {
            content.addView(text("No enabled Satellite declares a widget yet.", 15f, 0xFFA6A8B1.toInt(), font(R.font.space_grotesk_regular)))
            return
        }
        val current = store.instance(appWidgetId)
        val group = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        choices.forEachIndexed { index, decl ->
            group.addView(RadioButton(this).apply {
                id = View.generateViewId()
                tag = index
                text = "${decl.title}  ·  ${decl.satellite}"
                setTextColor(0xFFFFFFFF.toInt())
                textSize = 16f
                typeface = font(R.font.space_grotesk_regular)
                setPadding(dp(8), dp(12), dp(8), dp(12))
                isChecked = current?.let { it.satellite == decl.satellite && it.widgetId == decl.id } ?: (index == 0)
            })
        }
        content.addView(group)

        val mono = CheckBox(this).apply {
            text = "Black and white"
            setTextColor(0xFFE6E7EB.toInt())
            textSize = 15f
            typeface = font(R.font.space_grotesk_regular)
            isChecked = current?.mono ?: false
            setPadding(dp(8), dp(16), dp(8), dp(16))
        }
        content.addView(mono)

        content.addView(Button(this).apply {
            text = if (current == null) "Add widget" else "Save"
            isAllCaps = false
            textSize = 16f
            typeface = font(R.font.space_grotesk_semibold)
            setTextColor(0xFF141215.toInt())
            background = GradientDrawable().apply {
                cornerRadius = dp(999).toFloat()
                setColor(store.accent())
            }
            minHeight = dp(52)
            setOnClickListener {
                val chosen = group.findViewById<RadioButton>(group.checkedRadioButtonId) ?: return@setOnClickListener
                val decl = choices[chosen.tag as Int]
                store.saveInstance(appWidgetId, InstanceConfig(decl.satellite, decl.id, mono.isChecked))
                StarCoreWidgetProvider.draw(this@WidgetConfigActivity, AppWidgetManager.getInstance(this@WidgetConfigActivity), appWidgetId)
                WidgetRefreshWorker.schedule(this@WidgetConfigActivity)
                WidgetRefreshWorker.runNow(this@WidgetConfigActivity)
                setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
                finish()
            }
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(24)
        })
    }

    private fun showSignedOut() {
        showMessage("Sign in to your StarCore in the app first, then add the widget again.")
        content.addView(Button(this).apply {
            text = "Open StarCore"
            isAllCaps = false
            setOnClickListener {
                packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
                finish()
            }
        })
    }

    private fun showMessage(message: String) {
        content.removeAllViews()
        header()
        content.addView(text(message, 15f, 0xFFA6A8B1.toInt(), font(R.font.space_grotesk_regular)))
    }

    private fun header() {
        content.addView(text("STARCORE WIDGET", 11f, 0xFFA6A8B1.toInt(), font(R.font.space_mono_regular)).apply {
            letterSpacing = 0.12f
        })
        content.addView(text("What should it show?", 24f, 0xFFFFFFFF.toInt(), font(R.font.space_grotesk_semibold)).apply {
            setPadding(0, dp(8), 0, dp(20))
        })
    }

    private fun text(value: String, size: Float, color: Int, face: Typeface?): TextView = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        typeface = face
        gravity = Gravity.START
    }

    private fun font(id: Int): Typeface? = try { ResourcesCompat.getFont(this, id) } catch (_: Exception) { null }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
