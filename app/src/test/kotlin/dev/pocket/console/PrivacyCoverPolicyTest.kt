package dev.pocket.console

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivacyCoverPolicyTest {
    @Test fun coversOnDirectRecentsSwitchWithoutPause() {
        assertFalse(PrivacyCoverPolicy.shouldShow(
            topResumed = true, paused = false, stopped = false, userLeft = false, inMultiWindow = false
        ))
        // API 35 direct swipe to Recents emits onTopResumedActivityChanged(false) without onPause.
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = false, stopped = false, userLeft = false, inMultiWindow = false
        ))
        // Returning to foreground removes the cover cleanly.
        assertFalse(PrivacyCoverPolicy.shouldShow(
            topResumed = true, paused = false, stopped = false, userLeft = false, inMultiWindow = false
        ))
    }

    @Test fun coversOnHomePauseAndStopAndClearsOnResume() {
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = false, stopped = false, userLeft = true, inMultiWindow = false
        ))
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = true, stopped = false, userLeft = true, inMultiWindow = false
        ))
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = true, stopped = true, userLeft = true, inMultiWindow = false
        ))
        assertFalse(PrivacyCoverPolicy.shouldShow(
            topResumed = true, paused = false, stopped = false, userLeft = false, inMultiWindow = false
        ))
    }

    @Test fun preservesSplitScreenVisibilityUntilPausedOrStopped() {
        assertFalse(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = false, stopped = false, userLeft = false, inMultiWindow = true
        ))
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = true, stopped = false, userLeft = false, inMultiWindow = true
        ))
        assertTrue(PrivacyCoverPolicy.shouldShow(
            topResumed = false, paused = true, stopped = true, userLeft = false, inMultiWindow = true
        ))
    }
}
