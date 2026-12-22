package app.umbra.vpn

import androidx.core.view.HapticFeedbackConstantsCompat as Haptic

// Keep the intent of each touch all the way to the phone. Android 14+ can tune
// each effect to the motor. ViewCompat supplies the equivalents on older phones.
internal fun hapticEffect(kind: String): Int = when (kind) {
    "toggleOn" -> Haptic.TOGGLE_ON
    "toggleOff" -> Haptic.TOGGLE_OFF
    "thresholdOn" -> Haptic.GESTURE_THRESHOLD_ACTIVATE
    "thresholdOff" -> Haptic.GESTURE_THRESHOLD_DEACTIVATE
    "selection" -> Haptic.SEGMENT_TICK
    "tick" -> Haptic.SEGMENT_FREQUENT_TICK
    "success" -> Haptic.CONFIRM
    "error", "warning" -> Haptic.REJECT
    "light" -> Haptic.KEYBOARD_TAP
    "medium" -> Haptic.VIRTUAL_KEY
    "heavy" -> Haptic.LONG_PRESS
    else -> Haptic.NO_HAPTICS
}
