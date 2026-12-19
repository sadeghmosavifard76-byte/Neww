package com.example.live

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * کلاینت شبکه تماس زنده با HttpURLConnection (بدون وابستگی جدید Gradle).
 * تمام درخواست‌ها فقط به HTTPS origin پیکربندی‌شده در baseUrl ارسال می‌شوند.
 */
class LiveApiClient(
    rawBaseUrl: String,
    private val token: String,
) {
    private val baseUrl: String = LiveHelpers.normalizeBaseUrl(rawBaseUrl)

    suspend fun fetchEvents(afterSeq: Long, waitSec: Int = 20): LiveApiResult<LiveEventsResponse> =
        withContext(Dispatchers.IO) {
            val safeAfter = afterSeq.coerceAtLeast(0L)
            val safeWait = waitSec.coerceIn(0, 25)
            val url = "$baseUrl/api/v1/live/events?after=$safeAfter&wait=$safeWait"
            requestGet(url, readTimeoutMs = 35_000) { body ->
                LiveHelpers.parseEventsJson(body)
            }
        }

    suspend fun lookupCustomer(phone: String): LiveApiResult<LiveLookupResult> =
        withContext(Dispatchers.IO) {
            val digits = LiveHelpers.normalizePhoneDigits(phone)
            if (digits.length < 10) {
                return@withContext LiveApiResult.HttpError(400)
            }
            val encoded = URLEncoder.encode(digits, "UTF-8")
            val url = "$baseUrl/api/v1/live/lookup?phone=$encoded"
            requestGet(url, readTimeoutMs = 12_000) { body ->
                LiveHelpers.parseLookupJson(body)
            }
        }

    suspend fun fetchUnreported(): LiveApiResult<List<LiveUnreportedCall>> =
        withContext(Dispatchers.IO) {
            val url = "$baseUrl/api/v1/live/unreported"
            requestGet(url, readTimeoutMs = 12_000) { body ->
                LiveHelpers.parseUnreportedJson(body)
            }
        }

    suspend fun submitReport(payload: LiveReportPayload): LiveApiResult<String> =
        withContext(Dispatchers.IO) {
            val url = "$baseUrl/api/v1/live/report"
            if (!LiveHelpers.isValidBaseUrl(baseUrl) || !LiveHelpers.isSameOriginUrl(baseUrl, url)) {
                return@withContext LiveApiResult.NetworkError("آدرس سرور نامعتبر است")
            }
            var conn: HttpURLConnection? = null
            try {
                val jsonBody = LiveHelpers.buildReportJson(payload)
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 15_000
                    instanceFollowRedirects = false
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("X-Requested-With", "EmperorLeatherApp")
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(jsonBody)
                    writer.flush()
                }
                when (val code = conn.responseCode) {
                    in 200..299 -> {
                        readStream(conn.inputStream)
                        LiveApiResult.Success("ok")
                    }
                    401 -> LiveApiResult.Unauthorized(401)
                    403 -> LiveApiResult.Forbidden(403)
                    else -> LiveApiResult.HttpError(code)
                }
            } catch (_: Exception) {
                LiveApiResult.NetworkError("خطای ارتباط با سرور")
            } finally {
                conn?.disconnect()
            }
        }

    private fun <T> requestGet(
        targetUrl: String,
        readTimeoutMs: Int,
        parser: (String) -> T,
    ): LiveApiResult<T> {
        if (!LiveHelpers.isValidBaseUrl(baseUrl) || !LiveHelpers.isSameOriginUrl(baseUrl, targetUrl)) {
            return LiveApiResult.NetworkError("آدرس سرور نامعتبر است")
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(targetUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = readTimeoutMs
                instanceFollowRedirects = false
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-Requested-With", "EmperorLeatherApp")
            }
            when (val code = conn.responseCode) {
                in 200..299 -> {
                    val body = readStream(conn.inputStream)
                    LiveApiResult.Success(parser(body))
                }
                401 -> LiveApiResult.Unauthorized(401)
                403 -> LiveApiResult.Forbidden(403)
                else -> LiveApiResult.HttpError(code)
            }
        } catch (_: Exception) {
            LiveApiResult.NetworkError("خطای ارتباط با سرور")
        } finally {
            conn?.disconnect()
        }
    }

    private fun readStream(stream: java.io.InputStream?): String {
        if (stream == null) return "{}"
        return BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
    }
}
