package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraGateTest {
    // the 2026-12-08 crash: the camera was opened without CAMERA while the manifest declares it
    @Test fun withoutThePermissionItAsksInsteadOfOpening() = assertEquals(CameraGate.Step.Ask, CameraGate.step(granted = false))

    @Test fun withThePermissionItOpensTheCamera() = assertEquals(CameraGate.Step.Open, CameraGate.step(granted = true))

    @Test fun aRefusalPointsToSettingsAndThePicker() {
        val w = CameraGate.failWords(noCameraApp = false)
        assertTrue(w.contains("Settings")); assertTrue(w.contains("choose a photo"))
    }

    @Test fun noCameraAppOffersThePicker() = assertTrue(CameraGate.failWords(noCameraApp = true).contains("Choose a photo"))
}
