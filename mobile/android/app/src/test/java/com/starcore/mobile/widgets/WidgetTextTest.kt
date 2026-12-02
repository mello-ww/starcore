package com.starcore.mobile.widgets

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class WidgetTextTest {
    @Test
    fun labelsAreShownInCapitalsAndValuesAsWritten() {
        assertEquals("UPTIME", WidgetText.shown("Uptime", WidgetText.LABEL))
        assertEquals("1h 2m", WidgetText.shown("1h 2m", WidgetText.METRIC_VALUE))
        assertEquals("Healthy", WidgetText.shown("Healthy", WidgetText.STATUS_LABEL))
    }

    @Test
    fun capitalsDoNotDependOnThePhoneLanguage() {
        val before = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"))
            assertEquals("SATELLITES", WidgetText.shown("satellites", WidgetText.LABEL))
        } finally {
            Locale.setDefault(before)
        }
    }

    @Test
    fun numbersAreDrawnInDotoAndLabelsInSpaceMono() {
        assertEquals(Face.DOTO, WidgetText.METRIC_VALUE.face)
        assertEquals(Face.MONO, WidgetText.LABEL.face)
        assertEquals(Face.GROTESK_SEMIBOLD, WidgetText.STATUS_LABEL.face)
    }

    @Test
    fun onlyTheMessageWraps() {
        assertEquals(3, WidgetText.MESSAGE.maxLines)
        assertEquals(1, WidgetText.TEXT.maxLines)
        assertEquals(1, WidgetText.METRIC_VALUE.maxLines)
    }

    @Test
    fun aLabelGetsTheWidthItsValueLeaves() {
        assertEquals(430, WidgetText.labelWidth(contentPx = 600, valuePx = 150, gapPx = 20))
        assertEquals(0, WidgetText.labelWidth(contentPx = 100, valuePx = 150, gapPx = 20))
    }

    @Test
    fun theContentIsTheWidgetLessItsPadding() {
        assertEquals(288, WidgetText.contentWidthDp(320))
        assertEquals(148, WidgetText.contentWidthDp(0)) // a launcher that gives no width: the widget's minimum
    }

    @Test
    fun theFormsFiguresAreDotoAtTheMockupsSizes() {
        assertEquals(Face.DOTO to 30f, WidgetText.ROUND_VALUE.face to WidgetText.ROUND_VALUE.sizeSp)
        assertEquals(Face.DOTO to 40f, WidgetText.DISC_VALUE.face to WidgetText.DISC_VALUE.sizeSp)
        assertEquals(Face.DOTO to 22f, WidgetText.PILL_VALUE.face to WidgetText.PILL_VALUE.sizeSp)
        assertEquals(Face.DOTO to 22f, WidgetText.COLUMN_VALUE.face to WidgetText.COLUMN_VALUE.sizeSp)
        assertEquals(Face.GROTESK_SEMIBOLD to 15f, WidgetText.HEADER_LARGE.face to WidgetText.HEADER_LARGE.sizeSp)
        assertEquals("BACKUP", WidgetText.shown("backup", WidgetText.CHIP))
        assertEquals(Face.MONO to 9f, WidgetText.CHIP.face to WidgetText.CHIP.sizeSp)
    }
}
