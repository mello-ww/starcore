package com.starcore.mobile.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.audiofx.BassBoost
import android.media.audiofx.DynamicsProcessing
import android.media.audiofx.Equalizer
import android.media.audiofx.LoudnessEnhancer
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

/** Effects on the real playback path: they attach to the player's own audio session. */
class StarCoreAudioModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val main = Handler(Looper.getMainLooper())
    private var session = 0
    private var equalizer: Equalizer? = null
    private var bassBoost: BassBoost? = null
    private var loudness: LoudnessEnhancer? = null
    private var normalizer: DynamicsProcessing? = null
    private val covers = Executors.newSingleThreadExecutor()

    override fun getName() = "StarCoreAudio"

    private fun <T> onMain(promise: Promise, work: () -> T) {
        main.post {
            try {
                promise.resolve(work())
            } catch (error: Exception) {
                promise.resolve(result(false, error.message ?: "unsupported"))
            }
        }
    }

    private fun result(applied: Boolean, reason: String? = null) = Arguments.createMap().apply {
        putBoolean("applied", applied)
        if (reason != null) putString("reason", reason)
    }

    private fun ensureSession(): Boolean {
        val current = PlayerRegistry.audioSessionId()
        if (current == 0) return false
        if (current != session) {
            release()
            session = current
        }
        return true
    }

    private fun release() {
        listOf(equalizer, bassBoost, loudness, normalizer).forEach { effect ->
            try {
                effect?.release()
            } catch (_: Exception) {
            }
        }
        equalizer = null
        bassBoost = null
        loudness = null
        normalizer = null
    }

    @ReactMethod
    fun setEqualizer(enabled: Boolean, bands: ReadableArray, preampDb: Double, promise: Promise) = onMain(promise) {
        if (!ensureSession()) return@onMain result(false, "no-player")
        val eq = equalizer ?: Equalizer(0, session).also { equalizer = it }
        if (!enabled) {
            eq.enabled = false
            return@onMain result(true)
        }
        val gains = (0 until bands.size()).map { bands.getDouble(it) }
        val (low, high) = eq.bandLevelRange.let { it[0].toInt() to it[1].toInt() }
        for (band in 0 until eq.numberOfBands) {
            val centerHz = eq.getCenterFreq(band.toShort()) / 1000.0
            val gain = interpolate(gains, centerHz) + preampDb
            val millibels = (gain * 100).roundToInt().coerceIn(low, high)
            eq.setBandLevel(band.toShort(), millibels.toShort())
        }
        eq.enabled = true
        result(true)
    }

    @ReactMethod
    fun setBassBoost(strength: Double, promise: Promise) = onMain(promise) {
        if (!ensureSession()) return@onMain result(false, "no-player")
        val boost = bassBoost ?: BassBoost(0, session).also { bassBoost = it }
        if (!boost.strengthSupported) return@onMain result(false, "unsupported")
        val value = (strength.coerceIn(0.0, 12.0) / 12.0 * 1000).roundToInt()
        boost.setStrength(value.toShort())
        boost.enabled = value > 0
        result(true)
    }

    @ReactMethod
    fun setLoudness(gainMillibels: Int, promise: Promise) = onMain(promise) {
        if (!ensureSession()) return@onMain result(false, "no-player")
        val enhancer = loudness ?: LoudnessEnhancer(session).also { loudness = it }
        enhancer.setTargetGain(gainMillibels.coerceIn(0, 1200))
        enhancer.enabled = gainMillibels > 0
        result(true)
    }

    /**
     * Normalize volume: a gentle full-band compressor with make-up gain, then a limiter, the
     * settings of Mission Control's own (threshold -24 dB, ratio 3, knee 12 dB, attack 20 ms,
     * release 400 ms, +4 dB; the limiter at -1 dB). DynamicsProcessing needs Android 9.
     */
    @ReactMethod
    fun setNormalize(enabled: Boolean, promise: Promise) = onMain(promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return@onMain result(false, "unsupported")
        if (!ensureSession()) return@onMain result(false, "no-player")
        val current = normalizer
        if (!enabled) {
            current?.enabled = false
            return@onMain result(true)
        }
        val processor = current ?: DynamicsProcessing(0, session, normalizeConfig()).also { normalizer = it }
        processor.enabled = true
        result(true)
    }

    private fun normalizeConfig(): DynamicsProcessing.Config {
        val config = DynamicsProcessing.Config.Builder(
            DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION, 2,
            false, 0, true, 1, false, 0, true,
        ).build()
        val band = DynamicsProcessing.MbcBand(true, 20000f, 20f, 400f, 3f, -24f, 12f, -90f, 1f, 0f, 4f)
        config.setMbcAllChannelsTo(DynamicsProcessing.Mbc(true, true, 1).apply { setBand(0, band) })
        config.setLimiterAllChannelsTo(DynamicsProcessing.Limiter(true, true, 0, 3f, 100f, 20f, -1f, 0f))
        return config
    }

    @ReactMethod
    fun setPlaybackParameters(speed: Double, semitones: Double, promise: Promise) = onMain(promise) {
        val pitch = 2.0.pow(semitones.coerceIn(-12.0, 12.0) / 12.0).toFloat()
        val applied = PlayerRegistry.setPlaybackParameters(speed.coerceIn(0.5, 2.0).toFloat(), pitch)
        result(applied, if (applied) null else "no-player")
    }

    /**
     * The most telling colour of the cover at [url] (http or https, with [headers] such as the
     * session's Authorization), as #rrggbb, or null when it can't be read. Off the main thread.
     */
    @ReactMethod
    fun artworkColour(url: String, headers: ReadableMap?, promise: Promise) {
        val fields = headers?.toHashMap().orEmpty().mapValues { it.value?.toString().orEmpty() }
        covers.execute {
            promise.resolve(
                try {
                    readColour(url, fields)
                } catch (_: Exception) {
                    null
                },
            )
        }
    }

    private fun readColour(url: String, headers: Map<String, String>): String? {
        val address = URL(url)
        if (address.protocol != "http" && address.protocol != "https") return null
        val connection = address.openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
            if (connection.responseCode !in 200..299) return null
            val picture = connection.inputStream.use { BitmapFactory.decodeStream(it) } ?: return null
            val small = Bitmap.createScaledBitmap(picture, ArtworkPalette.SIZE, ArtworkPalette.SIZE, true)
            val pixels = IntArray(ArtworkPalette.SIZE * ArtworkPalette.SIZE)
            small.getPixels(pixels, 0, ArtworkPalette.SIZE, 0, 0, ArtworkPalette.SIZE, ArtworkPalette.SIZE)
            if (small !== picture) small.recycle()
            picture.recycle()
            return ArtworkPalette.colour(pixels)
        } finally {
            connection.disconnect()
        }
    }

    @ReactMethod
    fun getSessionInfo(promise: Promise) = onMain(promise) {
        Arguments.createMap().apply {
            putInt("audioSessionId", PlayerRegistry.audioSessionId())
            putBoolean("player", PlayerRegistry.player != null)
            putInt("equalizerBands", equalizer?.numberOfBands?.toInt() ?: 0)
        }
    }

    @ReactMethod
    fun getNetworkType(promise: Promise) {
        try {
            val manager = reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val capabilities = manager.getNetworkCapabilities(manager.activeNetwork)
            promise.resolve(
                when {
                    capabilities == null -> "none"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    else -> "other"
                },
            )
        } catch (error: Exception) {
            promise.resolve("unknown")
        }
    }

    /**
     * Whether the network in use is metered, as Android itself counts it: mobile data, a
     * hotspot marked as such, and a VPN over either. null without a network to ask about.
     */
    @ReactMethod
    fun isNetworkMetered(promise: Promise) {
        try {
            val manager = reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val capabilities = manager.getNetworkCapabilities(manager.activeNetwork)
            if (capabilities == null || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                promise.resolve(null)
            } else {
                promise.resolve(!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
            }
        } catch (error: Exception) {
            promise.resolve(null)
        }
    }

    override fun invalidate() {
        main.post { release() }
        covers.shutdown()
        super.invalidate()
    }

    companion object {
        val UI_BANDS = doubleArrayOf(31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0)

        /** The ten UI bands spread over however many bands this device's equalizer has. */
        fun interpolate(gains: List<Double>, hz: Double): Double {
            if (gains.size != UI_BANDS.size) return 0.0
            if (hz <= UI_BANDS.first()) return gains.first()
            if (hz >= UI_BANDS.last()) return gains.last()
            val position = log10(hz)
            for (index in 0 until UI_BANDS.size - 1) {
                val low = log10(UI_BANDS[index])
                val high = log10(UI_BANDS[index + 1])
                if (position in low..high) {
                    val ratio = (position - low) / (high - low)
                    return gains[index] + (gains[index + 1] - gains[index]) * ratio
                }
            }
            return 0.0
        }
    }
}
