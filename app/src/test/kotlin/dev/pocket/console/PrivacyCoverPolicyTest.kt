package dev.pocket.console

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivacyCoverPolicyTest {
    private fun foregroundState() = PrivacyCoverState().apply {
        onStart()
        onResume()
        onTopResumedChanged(true)
        onWindowFocusChanged(true)
    }

    @Test fun directSwitchArmsOnBroadcastCoversOnTopLossAndDuplicateIsIdempotent() {
        val state = foregroundState()
        assertFalse(state.isCovered)

        // diag2 direct_switch: recentapps x2 while still top/focused -> top=false -> focus=false -> return
        state.onCloseSystemDialogs("recentapps")
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.recentsRequested)
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)

        state.onTopResumedChanged(false)
        assertTrue(state.isCovered)
        assertTrue(state.canShowMark)

        state.onWindowFocusChanged(false)
        assertTrue(state.isCovered)
        assertTrue(state.canShowMark)

        state.onTopResumedChanged(true)
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)

        state.onWindowFocusChanged(true)
        assertFalse(state.isCovered)
    }

    @Test fun gestureOverviewCoversAfterTopFalseWithoutPause() {
        val state = foregroundState()
        // diag2 gesture_overview: top=false -> recentapps (11ms later) -> focus=false -> return
        state.onTopResumedChanged(false)
        assertFalse(state.isCovered)

        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.isCovered)
        assertTrue(state.canShowMark)

        state.onWindowFocusChanged(false)
        assertTrue(state.isCovered)
        assertTrue(state.canShowMark)

        state.onTopResumedChanged(true)
        assertFalse(state.isCovered)
    }

    @Test fun freeformDragNeverCoversAndFreeformToOverviewCoversImmediately() {
        val state = foregroundState()
        // diag2 freeform_drag: top=false -> focus=false (no broadcast) -> return
        state.onTopResumedChanged(false)
        state.onWindowFocusChanged(false)
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)

        // diag2 freeform_then_overview: already top=false, focus=false -> recentapps x2 -> pause -> resume
        state.onCloseSystemDialogs("recentapps")
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.isCovered)
        assertTrue(state.canShowMark)

        state.onPause()
        assertTrue(state.isCovered)
        assertFalse(state.canShowMark)

        state.onResume()
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)
    }

    @Test fun fastSwipeHomeAndLateBroadcastStaySolidAndClearOnReturn() {
        val state = foregroundState()
        // diag2 fast_swipe_home: recentapps -> userLeaveHint -> pause -> focus=false -> stop -> late recentapps
        state.onCloseSystemDialogs("recentapps")
        assertFalse(state.isCovered)

        state.onUserLeaveHint()
        assertTrue(state.isCovered)
        assertFalse(state.canShowMark)

        state.onPause()
        state.onWindowFocusChanged(false)
        state.onStop()
        assertTrue(state.isCovered)
        assertFalse(state.canShowMark)

        // Late broadcast while stopped stays solid and clears on resume.
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.isCovered)
        assertFalse(state.canShowMark)

        state.onStart()
        assertTrue(state.isCovered)
        state.onResume()
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)
    }

    @Test fun strayBroadcastWhileForegroundedClearsWithoutClickThroughOrFocusCover() {
        val state = foregroundState()
        state.onCloseSystemDialogs("homekey")
        state.onCloseSystemDialogs("fs_gesture")
        state.onCloseSystemDialogs(null)
        assertFalse(state.recentsRequested)
        assertFalse(state.isCovered)

        // Stray recentapps while still top/focused stays armed but hidden; normal user interaction disarms it.
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.recentsRequested)
        assertFalse(state.isCovered)
        state.onUserInteraction()
        assertFalse(state.recentsRequested)
        assertFalse(state.isCovered)

        // Subsequent focus loss (e.g., native dialog) must NOT trigger a cover after disarm.
        state.onWindowFocusChanged(false)
        assertFalse(state.isCovered)
    }

    @Test fun receiverUnavailableFallsBackToTopResumedRuleExceptSplitScreen() {
        val state = foregroundState()
        state.onRecentsSignalAvailable(false)

        // Non-multi-window losing topResumed covers without showing the decorative mark.
        state.onTopResumedChanged(false)
        assertTrue(state.isCovered)
        assertFalse(state.canShowMark)

        state.onTopResumedChanged(true)
        assertFalse(state.isCovered)

        // Split-screen stays visible on topResumed loss until paused/stopped.
        state.onMultiWindowChanged(true)
        state.onTopResumedChanged(false)
        assertFalse(state.isCovered)
        state.onPause()
        assertTrue(state.isCovered)
    }

    @Test fun disabledCoverNeverObscuresOrArmsAndClearsStaleSignalOnToggleOff() {
        val state = foregroundState()
        assertTrue(state.enabled)
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.recentsRequested)

        state.setEnabled(false)
        assertFalse(state.enabled)
        assertFalse(state.recentsRequested)
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)

        // While disabled, normal pages never cover, while sensitive dialogs still hide on real leave/Recents.
        state.onRecentsSignalAvailable(false)
        state.onCloseSystemDialogs("recentapps")
        assertTrue(state.recentsRequested)
        assertFalse(state.isBackgroundOrRecents)
        state.onTopResumedChanged(false)
        assertFalse(state.isCovered)
        assertTrue(state.isBackgroundOrRecents)

        // Re-enabling during active Recents preserves protection without briefly exposing content.
        state.setEnabled(true)
        assertTrue(state.recentsRequested)
        assertTrue(state.isCovered)
        assertTrue(state.isBackgroundOrRecents)

        // Toggling off again while still in Recents keeps sensitive dialogs hidden.
        state.setEnabled(false)
        assertTrue(state.recentsRequested)
        assertFalse(state.isCovered)
        assertTrue(state.isBackgroundOrRecents)

        state.onWindowFocusChanged(false)
        state.onUserLeaveHint()
        state.onPause()
        state.onStop()
        assertFalse(state.isCovered)
        assertFalse(state.canShowMark)
        assertTrue(state.isBackgroundOrRecents)

        // Re-enabling while stopped restores full cover immediately.
        state.setEnabled(true)
        assertTrue(state.isCovered)
        assertTrue(state.isBackgroundOrRecents)
        state.onStart()
        state.onResume()
        state.onTopResumedChanged(true)
        assertFalse(state.isCovered)
        assertFalse(state.recentsRequested)
    }
}
