package com.example

import com.example.data.adapter.NumberProviderRegistry
import com.example.data.functions.NumberRequestCallableHelper
import com.example.data.model.RequestStatus
import com.example.data.model.SmsMessage
import com.example.data.model.VirtualNumber
import com.example.data.model.WhatsappSupportStatus
import com.example.data.otp.OtpDetector
import com.example.data.worker.WorkerConfigHelper
import com.example.ui.screens.isMessageFromVerifiedOwnedNumber
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivateNumberLogicTest {

    @Test
    fun otpDetector_extractsContextualAndStandaloneCodesOnlyWhenPresent() {
        assertEquals("482910", OtpDetector.detectOtp("Kode OTP Anda adalah 482910. Jangan bagikan."))
        assertEquals("7319", OtpDetector.detectOtp("PIN verifikasi: 7319"))
        assertNull(OtpDetector.detectOtp("Halo, terima kasih sudah menghubungi layanan."))
        assertEquals("••••••", OtpDetector.maskOtp("482910"))
    }

    @Test
    fun otpDetector_masksIndonesianNumber() {
        assertEquals("+62812••••890", OtpDetector.maskIndonesianNumber("+6281234567890"))
    }

    @Test
    fun requestStatus_and_whatsappSupportStatus_parseSafely() {
        assertEquals(
            RequestStatus.PROVIDER_NOT_CONFIGURED,
            RequestStatus.fromRaw("PROVIDER_NOT_CONFIGURED")
        )
        assertEquals(
            RequestStatus.PENDING_PROVIDER,
            RequestStatus.fromRaw("UNKNOWN_STATUS")
        )
        assertEquals(
            WhatsappSupportStatus.UNVERIFIED,
            WhatsappSupportStatus.fromRaw("INVALID")
        )
    }

    @Test
    fun verifiedNumberOwnershipGate_blocksMismatchedOwnerOrUnregisteredNumber() {
        val owned = VirtualNumber(
            id = "num_1",
            userId = "uid_alice",
            e164Number = "+6281200000000",
            exclusive = true,
            inboundSmsSupported = true
        )
        val validMsg = SmsMessage(
            id = "msg_1",
            userId = "uid_alice",
            virtualNumberId = "num_1",
            recipientNumber = "+6281200000000",
            body = "Kode OTP 123456"
        )
        val wrongOwnerMsg = validMsg.copy(userId = "uid_bob")
        val wrongNumberMsg = validMsg.copy(recipientNumber = "+6281299999999")
        val nonExclusive = owned.copy(exclusive = false)

        assertTrue(isMessageFromVerifiedOwnedNumber(validMsg, "uid_alice", listOf(owned)))
        assertFalse(isMessageFromVerifiedOwnedNumber(wrongOwnerMsg, "uid_alice", listOf(owned)))
        assertFalse(isMessageFromVerifiedOwnedNumber(wrongNumberMsg, "uid_alice", listOf(owned)))
        assertFalse(isMessageFromVerifiedOwnedNumber(validMsg, "uid_alice", listOf(nonExclusive)))
    }

    @Test
    fun providerRegistry_reportsNotConfiguredAndNoWhatsappProof() {
        assertFalse(NumberProviderRegistry.IS_FREE_PERMANENT_AVAILABLE)
        assertEquals("none_configured", NumberProviderRegistry.ACTIVE_ADAPTER_KEY)
        assertTrue(NumberProviderRegistry.providers.all { !it.whatsappOfficialProof })
    }

    @Test
    fun callableRequestId_isSafeAndDeterministicFormat() {
        val id = NumberRequestCallableHelper.generateRequestId()
        assertTrue(NumberRequestCallableHelper.isValidRequestId(id))
        assertFalse(NumberRequestCallableHelper.isValidRequestId("../escape"))
        assertFalse(NumberRequestCallableHelper.isValidRequestId(""))
    }

    @Test
    fun callableParser_handlesAllStatusesAndNeverClaimsFulfilledWithoutNumberId() {
        val pnc = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_1", "status" to "PROVIDER_NOT_CONFIGURED", "idempotentReplay" to false),
            "req_fallback"
        )
        assertEquals(RequestStatus.PROVIDER_NOT_CONFIGURED, pnc.status)
        assertTrue(
            NumberRequestCallableHelper.formatStatusMessage(pnc)
                .contains("belum dikonfigurasi", ignoreCase = true)
        )

        val processing = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_2", "status" to "PROCESSING", "idempotentReplay" to true),
            "req_fallback"
        )
        assertEquals(RequestStatus.PROCESSING, processing.status)
        assertTrue(processing.idempotentReplay)

        val pending = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_3", "status" to "PENDING_PROVIDER"),
            "req_fallback"
        )
        assertEquals(RequestStatus.PENDING_PROVIDER, pending.status)

        val unavailable = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_4", "status" to "UNAVAILABLE", "statusNote" to "Stok habis"),
            "req_fallback"
        )
        assertEquals(RequestStatus.UNAVAILABLE, unavailable.status)
        assertEquals("Stok habis", unavailable.statusNote)

        // FULFILLED tanpa numberId wajib diturunkan ke UNAVAILABLE
        val fakeFulfilled = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_5", "status" to "FULFILLED"),
            "req_fallback"
        )
        assertEquals(RequestStatus.UNAVAILABLE, fakeFulfilled.status)
        assertNull(fakeFulfilled.numberId)

        // FULFILLED nyata dengan numberId dan tanpa bukti WhatsApp resmi
        val realFulfilled = NumberRequestCallableHelper.parseCallableResult(
            mapOf(
                "requestId" to "req_6",
                "status" to "FULFILLED",
                "numberId" to "num_req_6",
                "whatsappEligible" to true,
                "whatsappSupportStatus" to "UNVERIFIED"
            ),
            "req_fallback"
        )
        assertEquals(RequestStatus.FULFILLED, realFulfilled.status)
        assertEquals("num_req_6", realFulfilled.numberId)
        assertFalse(realFulfilled.whatsappEligible)

        // Status tidak dikenal -> fail closed ke UNAVAILABLE
        val unknown = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_7", "status" to "UNKNOWN_MAGIC"),
            "req_fallback"
        )
        assertEquals(RequestStatus.UNAVAILABLE, unknown.status)
    }

    @Test
    fun callableErrorMapper_translatesAuthRateLimitAndNotDeployedCodes() {
        assertTrue(
            NumberRequestCallableHelper.mapCallableErrorCode("UNAUTHENTICATED", null)
                .contains("login", ignoreCase = true)
        )
        assertTrue(
            NumberRequestCallableHelper.mapCallableErrorCode("RESOURCE_EXHAUSTED", null, 12L)
                .contains("12 detik")
        )
        assertTrue(
            NumberRequestCallableHelper.mapCallableErrorCode("NOT_FOUND", null)
                .contains("belum di-deploy", ignoreCase = true)
        )
        assertTrue(
            NumberRequestCallableHelper.mapCallableErrorCode("DEADLINE_EXCEEDED", null)
                .contains("waktu tunggu", ignoreCase = true)
        )
    }

    @Test
    fun workerConfigHelper_enforcesHttpsAndMapsErrorsSafely() {
        assertEquals(
            "https://nameless-term-6278.dikaand81.workers.dev",
            WorkerConfigHelper.normalizeWorkerBaseUrl("https://nameless-term-6278.dikaand81.workers.dev/")
        )
        assertEquals(
            "https://private-number-62-worker.example.workers.dev",
            WorkerConfigHelper.normalizeWorkerBaseUrl("https://private-number-62-worker.example.workers.dev/")
        )
        assertNull(WorkerConfigHelper.normalizeWorkerBaseUrl("http://insecure.workers.dev"))
        assertNull(WorkerConfigHelper.normalizeWorkerBaseUrl(""))
        assertNull(WorkerConfigHelper.normalizeWorkerBaseUrl("https://REPLACE_WITH_SUBDOMAIN.workers.dev"))

        assertEquals(
            "Bearer abc.def.ghi",
            WorkerConfigHelper.buildAuthorizationHeader("  abc.def.ghi  ")
        )
        assertTrue(WorkerConfigHelper.mapHttpError(401, null).contains("kedaluwarsa", ignoreCase = true))
        assertTrue(WorkerConfigHelper.mapHttpError(429, null, 14L).contains("14 detik"))
        assertTrue(WorkerConfigHelper.isRetryableRequestFailure(503))
        assertFalse(WorkerConfigHelper.isRetryableRequestFailure(400))

        val pendingReplay = NumberRequestCallableHelper.parseCallableResult(
            mapOf("requestId" to "req_p", "status" to "PENDING_PROVIDER", "idempotentReplay" to true),
            "req_fallback"
        )
        assertEquals(
            "Permintaan tercatat dan menunggu penyedia resmi (permintaan yang sama).",
            NumberRequestCallableHelper.formatStatusMessage(pendingReplay)
        )
    }

    @Test
    fun replacementModels_and_voipbinExclusion_behaveHonestlyAndPreserveOldSmsOwnership() {
        assertEquals(
            com.example.data.model.ReplacementStatus.REPLACEMENT_PENDING,
            com.example.data.model.ReplacementStatus.fromRaw("REPLACEMENT_PENDING")
        )
        assertEquals(
            com.example.data.model.ReplacementStatus.REPLACING,
            com.example.data.model.ReplacementStatus.fromRaw("REPLACING")
        )
        assertEquals(
            com.example.data.model.ReplacementStatus.REPLACED,
            com.example.data.model.ReplacementStatus.fromRaw("REPLACED")
        )
        assertEquals(
            com.example.data.model.ReplacementStatus.REPLACEMENT_FAILED,
            com.example.data.model.ReplacementStatus.fromRaw("REPLACEMENT_FAILED")
        )
        assertNull(com.example.data.model.ReplacementStatus.fromRaw("UNKNOWN"))

        assertEquals(
            com.example.data.model.CostModel.FREE,
            com.example.data.model.CostModel.fromRaw("FREE")
        )
        assertEquals(
            com.example.data.model.CostModel.PAID,
            com.example.data.model.CostModel.fromRaw("PAID")
        )
        assertEquals(
            com.example.data.model.CostModel.UNKNOWN,
            com.example.data.model.CostModel.fromRaw("BAD_VALUE")
        )

        val voipbin = NumberProviderRegistry.providers.first {
            it.key == NumberProviderRegistry.VOIPBIN_ADAPTER_KEY
        }
        assertFalse(voipbin.supportsExternalSms)
        assertFalse(voipbin.supportsInboundSmsWebhook)
        assertFalse(voipbin.eligibleForAutoReplacement)
        assertFalse(voipbin.whatsappOfficialProof)

        // Histori SMS nomor lama yang sudah digantikan tetap valid hanya untuk UID pemiliknya
        val oldReplacedOwned = VirtualNumber(
            id = "num_old",
            userId = "uid_alice",
            e164Number = "+6281200001111",
            status = "EXPIRED",
            exclusive = true,
            replacementStatus = "REPLACED",
            replacedByNumberId = "num_new"
        )
        val oldSms = SmsMessage(
            id = "msg_old",
            userId = "uid_alice",
            virtualNumberId = "num_old",
            recipientNumber = "+6281200001111",
            body = "OTP Lama 123456"
        )
        val foreignSms = oldSms.copy(userId = "uid_bob")

        assertTrue(isMessageFromVerifiedOwnedNumber(oldSms, "uid_alice", listOf(oldReplacedOwned)))
        assertFalse(isMessageFromVerifiedOwnedNumber(foreignSms, "uid_alice", listOf(oldReplacedOwned)))
    }
}
