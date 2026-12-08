package ai.jarvis.phone

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream

// Photos for the PC: a receipt to read (Grocery.kt) or a picture to ask about in chat (Chat.kt). Both go as one JPEG,
// at most 1600 px on its long side and under 1.4 MB, turned upright, as base64 (the PC's /api/photo and
// /api/receipt/read take 1.5 MB at most). Nothing here writes to disk: the camera's temp file is deleted by the caller.

/** A photo → base64 JPEG for the PC, or null when it can't be opened. Run off the main thread. */
fun photoJpeg(ctx: Context, uri: Uri): String? {
    val bmp = upright(ctx, uri, 1600) ?: return null
    return jpegFor(bmp)   // ScreenRead.kt: the same size limits for a screenshot
}

/** A small upright copy (at most [px] on its long side) for the chat bubble; kept in memory only, like the chat. */
fun photoThumb(ctx: Context, uri: Uri, px: Int = 480): ImageBitmap? = upright(ctx, uri, px)?.asImageBitmap()

// decode no bigger than needed (a power-of-two sample), scale to [max], and turn by the EXIF orientation
private fun upright(ctx: Context, uri: Uri, max: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val long = maxOf(bounds.outWidth, bounds.outHeight)
    if (long <= 0) return null
    var sample = 1
    while (long / (sample * 2) >= max) sample *= 2
    val raw = ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
    val turn = ctx.contentResolver.openInputStream(uri)?.use {
        when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f; ExifInterface.ORIENTATION_ROTATE_180 -> 180f; ExifInterface.ORIENTATION_ROTATE_270 -> 270f; else -> 0f
        }
    } ?: 0f
    val scale = minOf(1f, max.toFloat() / maxOf(raw.width, raw.height))
    val m = Matrix().apply { if (scale < 1f) postScale(scale, scale); if (turn != 0f) postRotate(turn) }
    return if (scale < 1f || turn != 0f) Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true) else raw
}

/** A frame already in memory (the live camera, Look.kt) → base64 JPEG for the PC, at most [max] px on its long side. Off the main thread. */
fun bitmapJpeg(src: Bitmap, max: Int = 1280): String? {
    val scale = minOf(1f, max.toFloat() / maxOf(src.width, src.height).coerceAtLeast(1))
    val bmp = if (scale < 1f) Bitmap.createScaledBitmap(src, (src.width * scale).toInt().coerceAtLeast(1), (src.height * scale).toInt().coerceAtLeast(1), true) else src
    var q = 82
    var bytes: ByteArray
    do {
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, q, out)
        bytes = out.toByteArray(); q -= 10
    } while (bytes.size > 1_400_000 && q >= 35)
    if (bmp !== src) bmp.recycle()
    return if (bytes.size > 1_500_000) null else Base64.encodeToString(bytes, Base64.NO_WRAP)
}

/**
 * The system camera for one photo, asking for CAMERA first when it isn't held (CameraGate). The picture goes to
 * cache/receipts/[name] behind the FileProvider; onShot gets it (and must delete the file), onFail gets words for a note.
 * Returns what the camera button calls.
 */
@Composable
fun rememberCamera(name: String, onShot: (Uri, File) -> Unit, onFail: (String) -> Unit): () -> Unit {
    val ctx = LocalContext.current
    var shot by remember { mutableStateOf<File?>(null) }
    fun uriOf(f: File) = FileProvider.getUriForFile(ctx, "${ctx.packageName}.receipts", f)
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = shot; shot = null
        if (ok && f != null) onShot(uriOf(f), f) else f?.delete()
    }
    fun open() {
        val f = File(File(ctx.cacheDir, "receipts").apply { mkdirs() }, name).apply { delete() }
        shot = f
        try { camera.launch(uriOf(f)) }
        catch (e: ActivityNotFoundException) { shot = null; f.delete(); onFail(CameraGate.failWords(noCameraApp = true)) }
        catch (e: SecurityException) { shot = null; f.delete(); onFail(CameraGate.failWords(noCameraApp = false)) }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) open() else onFail(CameraGate.DENIED) }
    return {
        val granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        when (CameraGate.step(granted)) {
            CameraGate.Step.Open -> open()
            CameraGate.Step.Ask -> ask.launch(Manifest.permission.CAMERA)
        }
    }
}
