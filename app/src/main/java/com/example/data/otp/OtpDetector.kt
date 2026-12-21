package com.example.data.otp

/**
 * Deteksi kode OTP secara deterministik dari teks SMS asli.
 * Tidak pernah mengarang atau memodifikasi kode OTP.
 */
object OtpDetector {
    private val contextualOtpRegex = Regex(
        pattern = """(?:otp|kode|code|pin|verifikasi|verification|rahasia)[^0-9]{0,24}(\b\d{4,8}\b)""",
        option = RegexOption.IGNORE_CASE
    )
    private val fallbackDigitsRegex = Regex("""\b(\d{6}|\d{4})\b""")

    fun detectOtp(messageBody: String): String? {
        if (messageBody.isBlank()) return null
        val contextualMatch = contextualOtpRegex.find(messageBody)?.groupValues?.getOrNull(1)
        if (!contextualMatch.isNullOrBlank()) return contextualMatch
        return fallbackDigitsRegex.find(messageBody)?.groupValues?.getOrNull(1)
    }

    fun maskOtp(code: String): String = "•".repeat(code.length.coerceAtLeast(4))

    fun maskIndonesianNumber(e164Number: String): String {
        if (e164Number.length <= 7) return e164Number
        val prefix = e164Number.take(6)
        val suffix = e164Number.takeLast(3)
        return "$prefix••••$suffix"
    }
}
