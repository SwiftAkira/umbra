package app.umbra.vpn

import androidx.core.view.HapticFeedbackConstantsCompat as Haptic
import org.junit.Assert.assertEquals
import org.junit.Test

class HapticsTest {
    @Test fun switchAndGestureDirectionsAreDistinct() {
        assertEquals(Haptic.TOGGLE_ON, hapticEffect("toggleOn"))
        assertEquals(Haptic.TOGGLE_OFF, hapticEffect("toggleOff"))
        assertEquals(Haptic.GESTURE_THRESHOLD_ACTIVATE, hapticEffect("thresholdOn"))
        assertEquals(Haptic.GESTURE_THRESHOLD_DEACTIVATE, hapticEffect("thresholdOff"))
    }

    @Test fun scrubbingUsesTheSoftTickAndUnknownEventsStaySilent() {
        assertEquals(Haptic.SEGMENT_FREQUENT_TICK, hapticEffect("tick"))
        assertEquals(Haptic.SEGMENT_TICK, hapticEffect("selection"))
        assertEquals(Haptic.CONFIRM, hapticEffect("success"))
        assertEquals(Haptic.REJECT, hapticEffect("error"))
        assertEquals(Haptic.NO_HAPTICS, hapticEffect("unknown"))
    }
}
