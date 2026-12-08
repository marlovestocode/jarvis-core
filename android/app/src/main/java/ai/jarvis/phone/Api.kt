package ai.jarvis.phone

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL

/** [path]: the request that failed, for the error log (ErrorLog.kt). */
class ApiError(val status: Int, message: String, val path: String = "") : Exception(message)

// The PC's phone server over Tailscale (src/core/phone/server.js). Only https to the paired ts.net name. The session token lives
// in memory only, like the web app's.
class Api(val host: String) {
    @Volatile var token: String? = null
    private val origin get() = "https://$host"

    suspend fun hello(): JSONObject = withContext(Dispatchers.IO) { request("GET", "/api/hello", null).second }

    /** Jarvis itself answers (not just the Tailscale proxy in front of it, which says 502 while Jarvis is down). */
    suspend fun alive(): Boolean = withContext(Dispatchers.IO) { request("GET", "/api/hello", null, timeoutMs = 8000).first in 200..299 }

    suspend fun post(path: String, body: JSONObject = JSONObject(), timeoutMs: Int = 30000): JSONObject =
        withContext(Dispatchers.IO) {
            val (status, json) = request("POST", path, body, timeoutMs = timeoutMs)
            if (status !in 200..299) throw ApiError(status, json.optString("error", "Error $status"), path)
            json
        }

    /** A POST whose answer is bytes (Jarvis's voice as WAV). */
    suspend fun postBytes(path: String, body: JSONObject): ByteArray = withContext(Dispatchers.IO) {
        val c = open("POST", path, 60000)
        reuse(c) {
            write(c, body)
            val status = c.responseCode
            if (status !in 200..299) throw ApiError(status, parse(read(c, status)).optString("error", "Error $status"), path)
            c.inputStream.use { it.readBytes() }
        }
    }

    /** A chat turn: one JSON line per step (onLine), then the final { reply }. */
    suspend fun stream(path: String, body: JSONObject, onLine: suspend (JSONObject) -> Unit): JSONObject =
        withContext(Dispatchers.IO) {
            val c = open("POST", path, 180000)
            c.setRequestProperty("Accept", "application/x-ndjson")
            reuse(c) {
                write(c, body)
                val status = c.responseCode
                if (status !in 200..299) throw ApiError(status, parse(read(c, status)).optString("error", "Error $status"), path)
                var last = JSONObject()
                c.inputStream.bufferedReader(Charsets.UTF_8).use { r: BufferedReader ->
                    while (true) {
                        val line = r.readLine() ?: break
                        if (line.isBlank()) continue
                        val j = parse(line)
                        last = j
                        onLine(j)
                    }
                }
                last
            }
        }

    private fun open(method: String, path: String, timeoutMs: Int): HttpURLConnection {
        val c = URL("$origin$path").openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 10000
        c.readTimeout = timeoutMs
        c.instanceFollowRedirects = false
        c.setRequestProperty("Origin", origin)
        token?.let { c.setRequestProperty("Authorization", "Bearer $it") }
        return c
    }

    private fun write(c: HttpURLConnection, body: JSONObject) {
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
    }

    private fun read(c: HttpURLConnection, status: Int): String =
        (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""

    private fun parse(s: String): JSONObject = try { JSONObject(s) } catch (e: Exception) { JSONObject().put("error", s.take(200)) }

    private fun request(method: String, path: String, body: JSONObject?, timeoutMs: Int = 30000): Pair<Int, JSONObject> {
        val c = open(method, path, timeoutMs)
        return reuse(c) {
            if (body != null) write(c, body)
            val status = c.responseCode
            status to parse(read(c, status))
        }
    }

    // Keep-alive: an answer read to the end and closed hands its connection back to the pool, so the next request (the unlock's
    // second step, then the five reads that fill Home) skips a fresh TCP and TLS handshake over Tailscale. disconnect() would
    // close the socket every time, so it is only called when something went wrong and the connection's state is unknown.
    private inline fun <T> reuse(c: HttpURLConnection, block: () -> T): T =
        try { block() } catch (e: Throwable) { c.disconnect(); throw e }
}
