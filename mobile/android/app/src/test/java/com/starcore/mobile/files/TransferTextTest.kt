package com.starcore.mobile.files

import com.starcore.mobile.files.TransferText.Finished
import com.starcore.mobile.files.TransferText.Result
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferTextTest {
    @Test
    fun readsSizesAsTheAppsDo() {
        assertEquals("0 B", TransferText.bytes(0))
        assertEquals("512 B", TransferText.bytes(512))
        assertEquals("2 KB", TransferText.bytes(2048))
        assertEquals("1.5 KB", TransferText.bytes(1536))
        assertEquals("4.2 MB", TransferText.bytes(4_404_019))
        assertEquals("3 GB", TransferText.bytes(3L * 1024 * 1024 * 1024))
    }

    @Test
    fun showsHowFarItIs() {
        assertEquals("512 B of 2 KB · 25%", TransferText.progressText(512, 2048))
        assertEquals("1.5 KB", TransferText.progressText(1536, 0))
        assertEquals("", TransferText.progressText(0, -1))
        assertEquals(100, TransferText.percent(3000, 2048))
        assertEquals(0, TransferText.percent(10, 0))
        assertEquals("Downloading notes.txt", TransferText.ongoingTitle("notes.txt", upload = false))
        assertEquals("Uploading a.jpg", TransferText.ongoingTitle("a.jpg", upload = true))
    }

    @Test
    fun updatesAtMostOncePerInterval() {
        assertTrue(TransferText.due(0, 100, 500))
        assertFalse(TransferText.due(1_000, 1_400, 500))
        assertTrue(TransferText.due(1_000, 1_500, 500))
    }

    @Test
    fun saysWhatHappenedToOne() {
        assertEquals(Result("Downloaded notes.txt", null, false, false), TransferText.result(listOf(Finished("notes.txt", false, null))))
        assertEquals(
            Result("Couldn't upload big.iso", "too large", true, true),
            TransferText.result(listOf(Finished("big.iso", true, "too large"))),
        )
    }

    @Test
    fun saysWhatHappenedToSeveral() {
        val uploads = listOf(Finished("a", true, null), Finished("b", true, null))
        assertEquals(Result("Uploaded 2 files", null, false, true), TransferText.result(uploads))
        val mixed = listOf(Finished("a", true, null), Finished("b", false, null), Finished("c", false, "the server answered 404"))
        assertEquals(Result("Couldn't transfer 1 of 3 files", "c", true, false), TransferText.result(mixed))
        val downloads = listOf(Finished("a", false, null), Finished("b", false, null), Finished("c", false, null))
        assertEquals("Downloaded 3 files", TransferText.result(downloads)?.title)
    }

    @Test
    fun goesWhenEveryOneWasCancelled() {
        assertNull(TransferText.result(emptyList()))
    }
}
