const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  LIMITS,
  buildMessageDocId,
  buildNumberRegistryDocId,
  buildWebhookEventDocId,
  evaluateRateLimit,
  extractOtpCode,
  isExpiredMillis,
  isJsonContentType,
  isProcessingLockStale,
  isValidDocId,
  isValidIndonesianE164,
  isValidProviderReferenceId,
  normalizeIndonesianE164,
  timingSafeTokenEqual,
  validateNumberRequestInput,
  validateSmsWebhookPayload,
} = require("../lib/validation");
const {
  createDefaultProviderRegistry,
  meetsStrictFreePermanentRequirements,
} = require("../lib/adapters");

test("Indonesian E.164 validation accepts valid +62 numbers and rejects invalid formats", () => {
  assert.equal(normalizeIndonesianE164("+6281234567890"), "+6281234567890");
  assert.equal(normalizeIndonesianE164("+62 812-3456-7890"), "+6281234567890");
  assert.equal(isValidIndonesianE164("+622112345678"), true);
  assert.equal(isValidIndonesianE164("+628123456789012"), true);

  assert.equal(isValidIndonesianE164("081234567890"), false);
  assert.equal(isValidIndonesianE164("+14155550123"), false);
  assert.equal(isValidIndonesianE164("+620123456789"), false);
  assert.equal(isValidIndonesianE164("+62812"), false);
  assert.equal(isValidIndonesianE164("+628123456789012345"), false);
});

test("Number request input validation checks requestId, preferredType, purpose, and providerKey", () => {
  const ok = validateNumberRequestInput(
    {
      requestId: "req_001-abc",
      preferredType: "EXCLUSIVE_DEDICATED",
      purpose: "Verifikasi layanan pribadi",
      providerKey: "official_dedicated_adapter",
    },
    "none_configured"
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.providerKey, "official_dedicated_adapter");
  }

  assert.equal(
    validateNumberRequestInput({ requestId: "bad/id" }, "none_configured").ok,
    false
  );
  assert.equal(
    validateNumberRequestInput(
      { requestId: "req_1", preferredType: "FREE_FOREVER_FAKE" },
      "none_configured"
    ).ok,
    false
  );
  assert.equal(
    validateNumberRequestInput(
      { requestId: "req_1", purpose: "ab" },
      "none_configured"
    ).ok,
    false
  );
  assert.equal(isValidDocId("safe_doc-123"), true);
  assert.equal(isValidDocId("../escape"), false);
  assert.equal(isValidProviderReferenceId("prov_ref:001.ok"), true);
  assert.equal(isValidProviderReferenceId("bad ref/with spaces"), false);
});

test("Webhook authentication uses timing-safe comparison and rejects wrong Content-Type", () => {
  assert.equal(timingSafeTokenEqual("secret-token-123", "secret-token-123"), true);
  assert.equal(timingSafeTokenEqual("secret-token-123", "secret-token-124"), false);
  assert.equal(timingSafeTokenEqual("secret-token-123", "short"), false);
  assert.equal(timingSafeTokenEqual("", "anything"), false);
  assert.equal(timingSafeTokenEqual("expected", ""), false);

  assert.equal(isJsonContentType("application/json"), true);
  assert.equal(isJsonContentType("application/json; charset=utf-8"), true);
  assert.equal(isJsonContentType("text/plain"), false);
  assert.equal(isJsonContentType(undefined), false);
});

test("Webhook payload validation enforces bounds, Indonesia E.164, and ignores spoofed userId", () => {
  const validPayload = {
    providerKey: "official_dedicated_adapter",
    providerMessageId: "msg_evt_100",
    recipientNumber: "+6281234567890",
    sender: "BANK",
    body: "Kode OTP Anda adalah 482910. Jangan bagikan.",
    receivedAt: new Date(Date.now() - 5000).toISOString(),
    userId: "attacker_spoofed_uid",
  };
  const parsed = validateSmsWebhookPayload(validPayload, 256);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal("userId" in parsed.value, false);
    assert.equal(parsed.value.recipientNumber, "+6281234567890");
    assert.equal(extractOtpCode(parsed.value.body), "482910");
  }

  assert.equal(
    validateSmsWebhookPayload(validPayload, LIMITS.WEBHOOK_MAX_RAW_BYTES + 1).ok,
    false
  );
  assert.equal(
    validateSmsWebhookPayload({ ...validPayload, recipientNumber: "+14155550123" }, 200).ok,
    false
  );
  assert.equal(
    validateSmsWebhookPayload(
      { ...validPayload, body: "x".repeat(LIMITS.SMS_BODY_MAX + 1) },
      2000
    ).ok,
    false
  );
  assert.equal(
    validateSmsWebhookPayload(
      { ...validPayload, receivedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() },
      200
    ).ok,
    false
  );
});

test("Deterministic doc IDs prevent duplicate webhook entries and isolate registry hashes", () => {
  const evt1 = buildWebhookEventDocId("official_dedicated_adapter", "abc-123");
  const evt2 = buildWebhookEventDocId("official_dedicated_adapter", "abc-123");
  const evtOtherProvider = buildWebhookEventDocId("other_adapter", "abc-123");
  assert.equal(evt1, evt2);
  assert.notEqual(evt1, evtOtherProvider);

  assert.equal(
    buildMessageDocId("official_dedicated_adapter", "abc-123"),
    buildMessageDocId("official_dedicated_adapter", "abc-123")
  );
  assert.notEqual(
    buildNumberRegistryDocId("+6281234567890"),
    buildNumberRegistryDocId("+6281234567891")
  );
});

test("Rate limiting enforces cooldown and hourly window quota accurately", () => {
  const t0 = 1_700_000_000_000;
  const first = evaluateRateLimit({
    nowMs: t0,
    lastRequestMs: 0,
    windowStartMs: t0,
    currentCount: 0,
  });
  assert.equal(first.allowed, true);

  const tooFast = evaluateRateLimit({
    nowMs: t0 + 5_000,
    lastRequestMs: t0,
    windowStartMs: t0,
    currentCount: 1,
  });
  assert.equal(tooFast.allowed, false);
  if (!tooFast.allowed) {
    assert.equal(tooFast.reason, "COOLDOWN");
    assert.ok(tooFast.retryAfterSeconds >= 10);
  }

  const quotaHit = evaluateRateLimit({
    nowMs: t0 + 60_000,
    lastRequestMs: t0 + 30_000,
    windowStartMs: t0,
    currentCount: LIMITS.RATE_LIMIT_MAX_PER_WINDOW,
  });
  assert.equal(quotaHit.allowed, false);
  if (!quotaHit.allowed) {
    assert.equal(quotaHit.reason, "WINDOW_QUOTA");
  }

  const afterReset = evaluateRateLimit({
    nowMs: t0 + LIMITS.RATE_LIMIT_WINDOW_MS + 1000,
    lastRequestMs: t0 + 30_000,
    windowStartMs: t0,
    currentCount: LIMITS.RATE_LIMIT_MAX_PER_WINDOW,
  });
  assert.equal(afterReset.allowed, true);
  if (afterReset.allowed) {
    assert.equal(afterReset.nextCount, 1);
  }
});

test("Stale PROCESSING lock recovery and expiration checks behave safely", () => {
  const nowMs = 1_700_000_500_000;
  assert.equal(isProcessingLockStale(nowMs - 10_000, nowMs), false);
  assert.equal(
    isProcessingLockStale(nowMs - LIMITS.PROCESSING_STALE_MS - 1, nowMs),
    true
  );
  assert.equal(isProcessingLockStale(undefined, nowMs), true);

  assert.equal(isExpiredMillis(null, nowMs), false);
  assert.equal(isExpiredMillis(nowMs + 60_000, nowMs), false);
  assert.equal(isExpiredMillis(nowMs - 1, nowMs), true);
});

test("Default provider adapters honestly report PROVIDER_NOT_CONFIGURED with no WhatsApp claim", async () => {
  const registry = createDefaultProviderRegistry();
  const none = registry.resolve("none_configured");
  const dedicated = registry.resolve("official_dedicated_adapter");
  const unknown = registry.resolve("non_existent_fake_provider");

  assert.equal(meetsStrictFreePermanentRequirements(none.capabilities), false);
  assert.equal(none.capabilities.whatsappOfficialProofAvailable, false);
  assert.equal(dedicated.capabilities.configured, false);
  assert.equal(dedicated.capabilities.whatsappOfficialProofAvailable, false);
  assert.equal(unknown.capabilities.key, "none_configured");

  const outcome1 = await none.provisionIndonesianNumber({
    userId: "uid_1",
    requestId: "req_1",
    preferredType: "PERMANENT_FREE",
    purpose: "Uji adapter",
    apiKey: "",
    apiSecret: "",
  });
  assert.equal(outcome1.allocated, false);
  assert.equal(outcome1.status, "PROVIDER_NOT_CONFIGURED");

  const outcome2 = await dedicated.provisionIndonesianNumber({
    userId: "uid_1",
    requestId: "req_2",
    preferredType: "EXCLUSIVE_DEDICATED",
    purpose: "Uji adapter berbayar",
    apiKey: "dummy-for-test-only",
    apiSecret: "dummy-for-test-only",
  });
  assert.equal(outcome2.allocated, false);
  assert.equal(outcome2.status, "PROVIDER_NOT_CONFIGURED");
});
