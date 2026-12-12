package com.starcore.mobile

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.load
import com.facebook.react.defaults.DefaultReactNativeHost
import com.facebook.soloader.SoLoader
import com.brentvatne.react.ReactNativeVideoManager
import com.starcore.mobile.cleanup.CleanupPackage
import com.starcore.mobile.files.StarCoreFilesPackage
import com.starcore.mobile.glyph.GlyphPackage
import com.starcore.mobile.media.MediaPackage
import com.starcore.mobile.media.PlayerRegistry
import com.starcore.mobile.privacy.PrivacyPackage
import com.starcore.mobile.buildinfo.BuildInfoPackage
import com.starcore.mobile.sync.SyncPackage
import com.starcore.mobile.sync.SyncScheduler
import com.starcore.mobile.widgets.StarCoreWidgetsPackage

/**
 * Standard React Native application bootstrap - autolinking (via
 * `PackageList`) is what wires in the native halves of react-native-keychain
 * and react-native-biometrics (see src/platform/), so neither is
 * hand-registered here. The one exception is the app's own audio package
 * (src/media/native.ts), which has no npm package to autolink from, and
 * its react-native-video plugin hook that gives it the player's session,
 * and the Privacy package (FLAG_SECURE and image-cache eviction for private
 * content), BuildInfo (Settings > About), and StarCoreFiles (the shared
 * interface's download and share actions, src/files/), Sync (the background backup of the
 * phone's media, src/sync/), Glyph (a Satellite's own icons, src/components/Glyph.tsx) and
 * StarCoreWidgets (the home screen widget's hand-over, src/widgets/).
 */
class MainApplication : Application(), ReactApplication {

    override val reactNativeHost: ReactNativeHost =
        object : DefaultReactNativeHost(this) {
            override fun getPackages(): List<ReactPackage> = PackageList(this).packages + MediaPackage() + PrivacyPackage() + BuildInfoPackage() + StarCoreFilesPackage() + SyncPackage() + CleanupPackage() + GlyphPackage() + StarCoreWidgetsPackage()

            override fun getJSMainModuleName(): String = "index"

            override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG

            override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
            override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
        }

    override fun onCreate() {
        super.onCreate()
        SoLoader.init(this, false)
        PlayerRegistry.context = applicationContext
        ReactNativeVideoManager.getInstance().registerPlugin(PlayerRegistry)
        if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
            load()
        }
        // the background backup catches up on media changed while the process was dead
        SyncScheduler.catchUp(this)
    }
}
