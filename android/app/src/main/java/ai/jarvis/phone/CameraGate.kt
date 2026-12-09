package ai.jarvis.phone

// When to open the system camera for one photo (Chat.kt, Grocery.kt), kept free of Android types so it can be tested.
// The app declares CAMERA for Look's live camera (Look.kt). Once an app declares it, Android refuses ACTION_IMAGE_CAPTURE
// with a SecurityException unless the permission is granted, so the camera button must ask first (it crashed on 2026-12-08).
object CameraGate {
    enum class Step { Open, Ask }

    /** Open the camera only when the permission is held; otherwise ask for it first. */
    fun step(granted: Boolean): Step = if (granted) Step.Open else Step.Ask

    const val DENIED = "Jarvis needs camera access to take a photo. Turn it on in Settings > Apps > Jarvis > Permissions, or choose a photo instead."
    const val NO_APP = "No camera app could take the photo. Choose a photo instead."

    /** The words for a camera that would not open: no camera app, or the permission was taken away. */
    fun failWords(noCameraApp: Boolean): String = if (noCameraApp) NO_APP else DENIED
}
