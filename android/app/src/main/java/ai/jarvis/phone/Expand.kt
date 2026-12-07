package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.animation.core.spring
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier

// Tap to expand: a card and the screen it opens share one key, so the card grows into the screen and shrinks back into its place.
@OptIn(ExperimentalSharedTransitionApi::class)
val LocalShared = compositionLocalOf<SharedTransitionScope?> { null }
val LocalAnim = compositionLocalOf<AnimatedVisibilityScope?> { null }

@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
fun Modifier.expand(key: String): Modifier {
    val s = LocalShared.current ?: return this
    val a = LocalAnim.current ?: return this
    return with(s) {
        this@expand.sharedBounds(
            rememberSharedContentState(key), a,
            boundsTransform = { _, _ -> spring(dampingRatio = 0.86f, stiffness = 340f) },
            // scaled, not re-laid out each frame: a full detail screen measured 60 times a second is what stuttered
            resizeMode = SharedTransitionScope.ResizeMode.ScaleToBounds(androidx.compose.ui.layout.ContentScale.FillWidth, androidx.compose.ui.Alignment.TopCenter),
        )
    }
}
