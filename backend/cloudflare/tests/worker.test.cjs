const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const { createWorkerApp } = require("../dist-test/index.js");
const { FirebaseIdTokenVerifier } = require("../dist-test/firebaseAuth.js");
const {
  ProviderAdapterRegistry,
  UnconfiguredProviderAdapter,
} = require("../dist-test/adapters.js");
const { LIMITS, buildAllocatedNumberId } = require("../dist-test/validation.js");

const PROJECT_ID = "gen-lang-client-0300799252";
const WEBHOOK_SECRET = "test_webhook_secret_token_9876543210abcdef";
const MIGRATION_SQL = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0001_init.sql"),
  "utf8"
);
const MIGRATION_0002_SQL = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0002_auto_replacement.sql"),
  "utf8"
);
const MIGRATION_0003_SQL = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0003_international_country_support.sql"),
  "utf8"
);

/**
 * Adapter D1 tipis berbasis SQLite nyata (node:sqlite) agar seluruh constraint
 * PRIMARY KEY, UNIQUE, CHECK, FOREIGN KEY, dan batch atomic diuji apa adanya.
 */
function createSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_SQL);
  sqlite.exec(MIGRATION_0002_SQL);
  sqlite.exec(MIGRATION_0003_SQL);

  function makeStatement(sql, bound = []) {
    return {
      sql,
      bound,
      bind(...values) {
        return makeStatement(sql, values.map((v) => (v === undefined ? null : v)));
      },
      async first() {
        const row = sqlite.prepare(sql).get(...bound);
        return row ?? null;
      },
      async all() {
        const rows = sqlite.prepare(sql).all(...bound);
        return { results: rows };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...bound);
        return {
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
    };
  }

  return {
    raw: sqlite,
    prepare(sql) {
      return makeStatement(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = [];
        for (const stmt of statements) {
          const info = sqlite.prepare(stmt.sql).run(...stmt.bound);
          out.push({
            success: true,
            meta: { changes: Number(info.changes ?? 0) },
          });
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function generateTestKeyPair(kid = "test-kid-1") {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const pubJwk = {
    ...publicKey.export({ format: "jwk" }),
    kid,
    alg: "RS256",
    use: "sig",
  };
  return { kid, privateKey, pubJwk };
}

function signFirebaseJwt(privateKey, kid, payload, headerOverride = {}) {
  const header = { alg: "RS256", typ: "JWT", kid, ...headerOverride };
  const h = base64Url(JSON.stringify(header));
  const p = base64Url(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKey);
  return `${signingInput}.${base64Url(sig)}`;
}

function buildValidClaims(uid, nowSec, overrides = {}) {
  return {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: nowSec - 10,
    iat: nowSec - 10,
    exp: nowSec + 3600,
    sub: uid,
    email: `${uid}@example.com`,
    email_verified: true,
    name: `User ${uid}`,
    ...overrides,
  };
}

function createHarness(options = {}) {
  const db = createSqliteD1();
  let currentMs = options.initialNowMs ?? 1_766_300_000_000;
  const kp = generateTestKeyPair("kid_valid");
  const attackerKp = generateTestKeyPair("kid_valid");

  const verifier = new FirebaseIdTokenVerifier({
    nowSec: () => Math.floor(currentMs / 1000),
    fetcher: async () =>
      new Response(JSON.stringify({ keys: [kp.pubJwk] }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=3600",
        },
      }),
  });

  const env = {
    DB: db,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    PROVIDER_ADAPTER: options.providerAdapter ?? "none_configured",
    PROVIDER_API_KEY: options.apiKey ?? "",
    PROVIDER_API_SECRET: options.apiSecret ?? "",
    PROVIDER_WEBHOOK_TOKEN: options.webhookToken ?? WEBHOOK_SECRET,
    PROVIDER_WEBHOOK_SIGNING_SECRET: options.webhookSigningSecret ?? "",
    ALLOWED_ORIGINS: options.allowedOrigins ?? "",
  };

  const app = createWorkerApp({
    authVerifier: verifier,
    providerRegistry: options.providerRegistry,
    nowMs: () => currentMs,
  });

  return {
    db,
    env,
    app,
    kp,
    attackerKp,
    nowMs: () => currentMs,
    nowSec: () => Math.floor(currentMs / 1000),
    advanceMs(delta) {
      currentMs += delta;
    },
    tokenFor(uid, overrides = {}) {
      return signFirebaseJwt(
        kp.privateKey,
        kp.kid,
        buildValidClaims(uid, Math.floor(currentMs / 1000), overrides)
      );
    },
  };
}

test("Firebase ID Token verification accepts valid RS256 token and rejects expired/forged/tampered/alg=none tokens", async () => {
  const h = createHarness();

  // 1. Valid token -> 200 OK
  const validToken = h.tokenFor("uid_alice");
  const okRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${validToken}` },
    }),
    h.env
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.profile.userId, "uid_alice");

  // 2. Missing token -> 401
  const missingRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap"),
    h.env
  );
  assert.equal(missingRes.status, 401);

  // 3. Expired token -> 401
  const expiredToken = h.tokenFor("uid_alice", { exp: h.nowSec() - 1 });
  const expRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${expiredToken}` },
    }),
    h.env
  );
  assert.equal(expRes.status, 401);
  assert.equal((await expRes.json()).code, "EXPIRED_TOKEN");

  // 4. Forged signature (signed with attacker's RSA key) -> 401
  const forgedToken = signFirebaseJwt(
    h.attackerKp.privateKey,
    h.kp.kid,
    buildValidClaims("uid_alice", h.nowSec())
  );
  const forgedRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${forgedToken}` },
    }),
    h.env
  );
  assert.equal(forgedRes.status, 401);

  // 5. Tampered payload with valid signature -> 401
  const [hdr, , sig] = validToken.split(".");
  const tamperedPayload = base64Url(
    JSON.stringify(buildValidClaims("uid_bob", h.nowSec()))
  );
  const tamperedRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${hdr}.${tamperedPayload}.${sig}` },
    }),
    h.env
  );
  assert.equal(tamperedRes.status, 401);

  // 6. alg=none attack -> 401
  const noneToken =
    `${base64Url(JSON.stringify({ alg: "none", kid: h.kp.kid }))}.` +
    `${base64Url(JSON.stringify(buildValidClaims("uid_alice", h.nowSec())))}.sig`;
  const noneRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${noneToken}` },
    }),
    h.env
  );
  assert.equal(noneRes.status, 401);

  // 7. Wrong audience -> 401
  const wrongAudToken = h.tokenFor("uid_alice", { aud: "other-project-id" });
  const audRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${wrongAudToken}` },
    }),
    h.env
  );
  assert.equal(audRes.status, 401);

  // 8. Wrong issuer -> 401
  const wrongIssToken = h.tokenFor("uid_alice", {
    iss: "https://securetoken.google.com/other-project-id",
  });
  const issRes = await h.app.fetch(
    new Request("https://worker.example/api/bootstrap", {
      headers: { Authorization: `Bearer ${wrongIssToken}` },
    }),
    h.env
  );
  assert.equal(issRes.status, 401);

  // Ensure no wildcard CORS on authenticated endpoint
  assert.equal(okRes.headers.get("access-control-allow-origin"), null);
});

test("requestIndonesianNumber reports PROVIDER_NOT_CONFIGURED, enforces idempotency, ignores spoofed userId, and rate limits per UID", async () => {
  const h = createHarness();
  const aliceToken = h.tokenFor("uid_alice");

  // First request with spoofed userId in payload -> UID MUST come from verified token
  const res1 = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId: "uid_spoofed_admin",
        requestId: "req_alice_1",
        preferredType: "PERMANENT_FREE",
        purpose: "Verifikasi layanan pribadi",
      }),
    }),
    h.env
  );
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.status, "PROVIDER_NOT_CONFIGURED");
  assert.equal(body1.idempotentReplay, false);
  assert.equal(body1.whatsappEligible, false);

  // Confirm stored under uid_alice, NOT uid_spoofed_admin
  const spoofedCount = h.db.raw
    .prepare("SELECT COUNT(*) as c FROM number_requests WHERE user_id = ?")
    .get("uid_spoofed_admin").c;
  assert.equal(spoofedCount, 0);

  // Same requestId replay returns idempotentReplay: true WITHOUT hitting cooldown rate limit
  const replayRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_alice_1",
        preferredType: "PERMANENT_FREE",
        purpose: "Verifikasi layanan pribadi",
      }),
    }),
    h.env
  );
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).idempotentReplay, true);

  // New requestId immediately -> cooldown 429
  const fastRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_alice_2",
        preferredType: "EXCLUSIVE_DEDICATED",
        purpose: "Cek cooldown rate limit",
        providerKey: "official_dedicated_adapter",
      }),
    }),
    h.env
  );
  assert.equal(fastRes.status, 429);
  assert.equal((await fastRes.json()).reason, "COOLDOWN");

  // Advance past cooldown for 4 more requests to hit hourly quota (5 total)
  for (let i = 2; i <= LIMITS.RATE_LIMIT_MAX_PER_WINDOW; i++) {
    h.advanceMs(LIMITS.RATE_LIMIT_COOLDOWN_MS + 1000);
    const res = await h.app.fetch(
      new Request("https://worker.example/requestIndonesianNumber", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requestId: `req_alice_${i}`,
          preferredType: "EXCLUSIVE_DEDICATED",
          purpose: "Uji kuota rate limit",
          providerKey: "official_dedicated_adapter",
        }),
      }),
      h.env
    );
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, "PROVIDER_NOT_CONFIGURED");
  }

  // 6th request within same hour -> 429 WINDOW_QUOTA
  h.advanceMs(LIMITS.RATE_LIMIT_COOLDOWN_MS + 1000);
  const quotaRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_alice_6",
        preferredType: "PERMANENT_FREE",
        purpose: "Melebihi kuota per jam",
      }),
    }),
    h.env
  );
  assert.equal(quotaRes.status, 429);
  assert.equal((await quotaRes.json()).reason, "WINDOW_QUOTA");

  // Zero fake virtual numbers created
  const numCount = h.db.raw
    .prepare("SELECT COUNT(*) as c FROM virtual_numbers")
    .get().c;
  assert.equal(numCount, 0);
});

test("User data isolation strictly blocks cross-user read, cancel, flag update, and delete", async () => {
  const h = createHarness();
  const aliceToken = h.tokenFor("uid_alice");
  const bobToken = h.tokenFor("uid_bob");
  const nowMs = h.nowMs();

  // Seed Alice's pending request, owned virtual number, and SMS message in D1
  h.db.raw
    .prepare(
      `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
       VALUES ('req_alice_pending', 'uid_alice', '+62', 'EXCLUSIVE_DEDICATED', 'Privat Alice', 'official_dedicated_adapter', 'PENDING_PROVIDER', ?, ?)`
    )
    .run(nowMs, nowMs);
  h.db.raw
    .prepare(
      `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, whatsapp_eligible, whatsapp_support_status, label, created_at, updated_at)
       VALUES ('num_alice_1', 'uid_alice', '+6281200001111', 'official_dedicated_adapter', 'Test Provider', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, 0, 'UNVERIFIED', 'Nomor Privat', ?, ?)`
    )
    .run(nowMs, nowMs);
  h.db.raw
    .prepare(
      `INSERT INTO sms_messages (id, user_id, virtual_number_id, recipient_number, sender, body, detected_otp, has_otp, read, archived, pinned, provider_message_id, received_at, created_at, updated_at)
       VALUES ('msg_alice_1', 'uid_alice', 'num_alice_1', '+6281200001111', 'BANK', 'Kode OTP 654321', '654321', 1, 0, 0, 0, 'pm_1', ?, ?, ?)`
    )
    .run(nowMs, nowMs, nowMs);

  // Bob's bootstrap sees zero Alice records
  const bobBoot = await (
    await h.app.fetch(
      new Request("https://worker.example/api/bootstrap", {
        headers: { Authorization: `Bearer ${bobToken}` },
      }),
      h.env
    )
  ).json();
  assert.equal(bobBoot.virtualNumbers.length, 0);
  assert.equal(bobBoot.numberRequests.length, 0);
  assert.equal(bobBoot.messages.length, 0);

  // Bob cannot cancel Alice's request
  const bobCancel = await h.app.fetch(
    new Request("https://worker.example/api/requests/req_alice_pending/cancel", {
      method: "POST",
      headers: { Authorization: `Bearer ${bobToken}` },
    }),
    h.env
  );
  assert.equal(bobCancel.status, 404);

  // Bob cannot update Alice's SMS flags
  const bobFlag = await h.app.fetch(
    new Request("https://worker.example/api/messages/msg_alice_1/flags", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${bobToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ read: true, archived: true, pinned: false }),
    }),
    h.env
  );
  assert.equal(bobFlag.status, 404);

  // Bob cannot delete Alice's SMS
  const bobDel = await h.app.fetch(
    new Request("https://worker.example/api/messages/msg_alice_1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${bobToken}` },
    }),
    h.env
  );
  assert.equal(bobDel.status, 404);

  // Alice CAN read her own SMS & update flags
  const aliceFlag = await h.app.fetch(
    new Request("https://worker.example/api/messages/msg_alice_1/flags", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ read: true, archived: false, pinned: true }),
    }),
    h.env
  );
  assert.equal(aliceFlag.status, 200);

  const aliceBoot = await (
    await h.app.fetch(
      new Request("https://worker.example/api/bootstrap", {
        headers: { Authorization: `Bearer ${aliceToken}` },
      }),
      h.env
    )
  ).json();
  assert.equal(aliceBoot.messages.length, 1);
  assert.equal(aliceBoot.messages[0].read, true);
  assert.equal(aliceBoot.messages[0].pinned, true);
});

test("Webhook rejects forged tokens, invalid +62, unregistered numbers, and duplicates while ignoring spoofed userId", async () => {
  const h = createHarness();
  const nowMs = h.nowMs();

  // Seed active exclusive number owned by uid_alice
  h.db.raw
    .prepare(
      `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, whatsapp_eligible, whatsapp_support_status, label, created_at, updated_at)
       VALUES ('num_alice_w', 'uid_alice', '+6281234567890', 'official_dedicated_adapter', 'Test Provider', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, 0, 'UNVERIFIED', 'Nomor Privat', ?, ?)`
    )
    .run(nowMs, nowMs);

  const payload = {
    providerKey: "official_dedicated_adapter",
    providerMessageId: "evt_msg_100",
    recipientNumber: "+6281234567890",
    sender: "BANK",
    body: "Kode OTP Anda adalah 482910. Jangan bagikan.",
    receivedAt: new Date(nowMs - 5000).toISOString(),
    userId: "uid_attacker_spoofed",
  };

  // 1. Missing/wrong webhook token -> 401
  const unauthRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": "wrong_token",
      },
      body: JSON.stringify(payload),
    }),
    h.env
  );
  assert.equal(unauthRes.status, 401);

  // 2. Non-JSON Content-Type -> 415
  const badCtRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(payload),
    }),
    h.env
  );
  assert.equal(badCtRes.status, 415);

  // 3. Invalid non-+62 number -> 400
  const badNumRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({ ...payload, recipientNumber: "+14155550123" }),
    }),
    h.env
  );
  assert.equal(badNumRes.status, 400);

  // 4. Unregistered +62 number -> 404
  const notFoundRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({ ...payload, recipientNumber: "+6281299999999" }),
    }),
    h.env
  );
  assert.equal(notFoundRes.status, 404);

  // 5. Provider mismatch -> 403
  const mismatchRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({ ...payload, providerKey: "other_provider" }),
    }),
    h.env
  );
  assert.equal(mismatchRes.status, 403);

  // 6. Valid webhook -> 201 stored under uid_alice (spoofed userId ignored)
  const storedRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(payload),
    }),
    h.env
  );
  assert.equal(storedRes.status, 201);
  const storedBody = await storedRes.json();
  assert.equal(storedBody.ok, true);
  assert.equal(storedBody.duplicate, false);
  assert.equal(storedBody.hasOtp, true);

  const storedRow = h.db.raw
    .prepare("SELECT user_id, detected_otp FROM sms_messages WHERE id = ?")
    .get(storedBody.messageId);
  assert.equal(storedRow.user_id, "uid_alice");
  assert.equal(storedRow.detected_otp, "482910");

  // 7. Duplicate webhook -> 200 duplicate: true, no second row inserted
  const dupRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(payload),
    }),
    h.env
  );
  assert.equal(dupRes.status, 200);
  const dupBody = await dupRes.json();
  assert.equal(dupBody.duplicate, true);
  assert.equal(
    h.db.raw.prepare("SELECT COUNT(*) as c FROM sms_messages").get().c,
    1
  );

  // webhook_events ledger does not store SMS body or OTP
  const cols = h.db.raw
    .prepare("PRAGMA table_info(webhook_events)")
    .all()
    .map((c) => c.name);
  assert.equal(cols.includes("body"), false);
  assert.equal(cols.includes("detected_otp"), false);
});

test("Failed provider call can be retried safely with same requestId and never allocates duplicates", async () => {
  let callCount = 0;
  const fakeFlakyAdapter = {
    capabilities: {
      key: "test_only_flaky_adapter",
      displayName: "Adapter Uji Sementara",
      configured: true,
      supportsIndonesiaE164: true,
      supportsFree: false,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: true,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    },
    async provisionIndonesianNumber() {
      callCount++;
      if (callCount === 1) {
        throw new Error("TRANSIENT_NETWORK_FAILURE");
      }
      return {
        allocated: true,
        e164Number: "+6281277778888",
        providerName: "Adapter Uji Sementara",
        providerReferenceId: "ref_retry_ok_1",
        numberType: "DEDICATED_RENTED",
        exclusive: true,
        inboundSmsSupported: true,
        whatsappOfficialEvidenceVerified: false,
        whatsappEvidenceReference: null,
      };
    },
  };

  const registry = new ProviderAdapterRegistry([
    new UnconfiguredProviderAdapter(),
    fakeFlakyAdapter,
  ]);
  const h = createHarness({ providerRegistry: registry });
  const aliceToken = h.tokenFor("uid_alice");

  // Attempt 1 fails -> HTTP 503 UNAVAILABLE (retryable: true)
  const failRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_retry_1",
        preferredType: "EXCLUSIVE_DEDICATED",
        purpose: "Uji retry kegagalan provider",
        providerKey: "test_only_flaky_adapter",
      }),
    }),
    h.env
  );
  assert.equal(failRes.status, 503);
  const failBody = await failRes.json();
  assert.equal(failBody.retryable, true);
  assert.equal(
    h.db.raw.prepare("SELECT COUNT(*) as c FROM virtual_numbers").get().c,
    0
  );

  // Advance past cooldown and retry same requestId -> succeeds cleanly
  h.advanceMs(LIMITS.RATE_LIMIT_COOLDOWN_MS + 1000);
  const retryRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_retry_1",
        preferredType: "EXCLUSIVE_DEDICATED",
        purpose: "Uji retry kegagalan provider",
        providerKey: "test_only_flaky_adapter",
      }),
    }),
    h.env
  );
  assert.equal(retryRes.status, 200);
  const retryBody = await retryRes.json();
  assert.equal(retryBody.status, "FULFILLED");
  assert.equal(
    retryBody.numberId,
    await buildAllocatedNumberId("uid_alice", "req_retry_1")
  );
  assert.equal(retryBody.whatsappEligible, false);

  // Third call with same requestId -> idempotentReplay, provider NOT called again
  const replayRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_retry_1",
        preferredType: "EXCLUSIVE_DEDICATED",
        purpose: "Uji retry kegagalan provider",
        providerKey: "test_only_flaky_adapter",
      }),
    }),
    h.env
  );
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).idempotentReplay, true);
  assert.equal(callCount, 2);
  assert.equal(
    h.db.raw.prepare("SELECT COUNT(*) as c FROM virtual_numbers").get().c,
    1
  );
});

test("Stale PROCESSING lock recovers safely and stops after MAX_PROCESSING_ATTEMPTS", async () => {
  const h = createHarness();
  const aliceToken = h.tokenFor("uid_alice");
  const staleMs = h.nowMs() - LIMITS.PROCESSING_STALE_MS - 10_000;

  // Case A: Stale lock with attempts=1 -> recovers cleanly and reports PROVIDER_NOT_CONFIGURED
  h.db.raw
    .prepare(
      `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, processing_started_at_ms, processing_attempt, created_at, updated_at)
       VALUES ('req_stale_1', 'uid_alice', '+62', 'PERMANENT_FREE', 'Stale recovery', 'none_configured', 'PROCESSING', ?, 1, ?, ?)`
    )
    .run(staleMs, staleMs, staleMs);

  const recRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_stale_1",
        preferredType: "PERMANENT_FREE",
        purpose: "Stale recovery",
      }),
    }),
    h.env
  );
  assert.equal(recRes.status, 200);
  const recBody = await recRes.json();
  assert.equal(recBody.status, "PROVIDER_NOT_CONFIGURED");
  assert.equal(recBody.idempotentReplay, false);

  // Case B: Stale lock with MAX_PROCESSING_ATTEMPTS reached -> closes as UNAVAILABLE
  h.db.raw
    .prepare(
      `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, processing_started_at_ms, processing_attempt, created_at, updated_at)
       VALUES ('req_stale_max', 'uid_alice', '+62', 'PERMANENT_FREE', 'Exhausted', 'none_configured', 'PROCESSING', ?, ?, ?, ?)`
    )
    .run(staleMs, LIMITS.MAX_PROCESSING_ATTEMPTS, staleMs, staleMs);

  const exhRes = await h.app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req_stale_max",
        preferredType: "PERMANENT_FREE",
        purpose: "Exhausted",
      }),
    }),
    h.env
  );
  assert.equal(exhRes.status, 200);
  const exhBody = await exhRes.json();
  assert.equal(exhBody.status, "UNAVAILABLE");
  assert.equal(exhBody.idempotentReplay, true);
});

test("Webhook enforces optional HMAC-SHA256 x-provider-signature when signing secret is configured", async () => {
  const signingSecret = "test_hmac_signing_secret_0123456789abcdef";
  const h = createHarness({ webhookSigningSecret: signingSecret });
  const nowMs = h.nowMs();

  h.db.raw
    .prepare(
      `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, pstn_sms_capable, cost_model, whatsapp_eligible, whatsapp_support_status, label, created_at, updated_at)
       VALUES ('num_alice_sig', 'uid_alice', '+6281255556666', 'official_dedicated_adapter', 'Test Provider', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, 1, 'FREE', 0, 'UNVERIFIED', 'Nomor Privat', ?, ?)`
    )
    .run(nowMs, nowMs);

  const rawBody = JSON.stringify({
    providerKey: "official_dedicated_adapter",
    providerMessageId: "evt_sig_1",
    recipientNumber: "+6281255556666",
    sender: "TESTBANK",
    body: "OTP Anda 991122",
    receivedAt: new Date(nowMs - 1000).toISOString(),
  });
  const validHex = crypto
    .createHmac("sha256", signingSecret)
    .update(rawBody)
    .digest("hex");

  // Missing signature -> 401
  const missingRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
      },
      body: rawBody,
    }),
    h.env
  );
  assert.equal(missingRes.status, 401);

  // Tampered signature -> 401
  const badSigRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
        "x-provider-signature": `sha256=${"0".repeat(64)}`,
      },
      body: rawBody,
    }),
    h.env
  );
  assert.equal(badSigRes.status, 401);

  // Valid signature -> 201
  const okRes = await h.app.fetch(
    new Request("https://worker.example/receiveProviderSmsWebhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provider-token": WEBHOOK_SECRET,
        "x-provider-signature": `sha256=${validHex}`,
      },
      body: rawBody,
    }),
    h.env
  );
  assert.equal(okRes.status, 201);
});
