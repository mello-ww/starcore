package com.starcore.mobile.files

import android.app.Service
import android.content.Intent
import android.os.IBinder

/**
 * The dataSync foreground service that keeps a followed transfer going while the app is in the
 * background; its notification is TransferNotices', which starts and stops it. It does no work
 * of its own: the files module transfers, on its own thread.
 */
class TransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        TransferNotices.started(this)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        TransferNotices.destroyed(this)
        super.onDestroy()
    }
}
