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
const { VoipbinVirtualProviderAdapter } = require("../dist-test/voipbinAdapter.js");
const {
  runAutoReplacementSweep,
  queueReplacementJob,
} = require("../dist-test/replacement.js");
const { LIMITS } = require("../dist-test/validation.js");

const PROJECT_ID = "gen-lang-client-0300799252";
const MIGRATION_0001 = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0001_init.sql"),
  "utf8"
);
const MIGRATION_0002 = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0002_auto_replacement.sql"),
  "utf8"
);
const MIGRATION_0003 = fs.readFileSync(
  path.join(__dirname, "..", "migrations", "0003_international_country_support.sql"),
  "utf8"
);

function createSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_0001);
  sqlite.exec(MIGRATION_0002);
  sqlite.exec(MIGRATION_0003);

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
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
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
          out.push({ success: true, meta: { changes: Number(info.changes ?? 0) } });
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

function createHarness(options = {}) {
  const db = createSqliteD1();
  let currentMs = options.initialNowMs ?? 1_766_300_000_000;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const pubJwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "kid_rpl_1",
    alg: "RS256",
    use: "sig",
  };

  const verifier = new FirebaseIdTokenVerifier({
    nowSec: () => Math.floor(currentMs / 1000),
    fetcher: async () =>
      new Response(JSON.stringify({ keys: [pubJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
      }),
  });

  const env = {
    DB: db,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    PROVIDER_ADAPTER: options.providerAdapter ?? "none_configured",
    PROVIDER_API_KEY: "",
    PROVIDER_API_SECRET: "",
    PROVIDER_WEBHOOK_TOKEN: "test_webhook_secret_token_9876543210abcdef",
    VOIPBIN_ACCESS_KEY: options.voipbinAccessKey ?? "",
    REPLACEMENT_LEAD_TIME_HOURS: "24",
    ALLOWED_ORIGINS: "",
  };

  const registry =
    options.providerRegistry ??
    new ProviderAdapterRegistry([
      new UnconfiguredProviderAdapter(),
      new VoipbinVirtualProviderAdapter({ configured: Boolean(env.VOIPBIN_ACCESS_KEY) }),
    ]);

  const app = createWorkerApp({
    authVerifier: verifier,
    providerRegistry: registry,
    nowMs: () => currentMs,
  });

  return {
    db,
    env,
    registry,
    app,
    nowMs: () => currentMs,
    advanceMs(delta) {
      currentMs += delta;
    },
    tokenFor(uid) {
      const nowSec = Math.floor(currentMs / 1000);
      const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kid_rpl_1" }));
      const payload = base64Url(
        JSON.stringify({
          iss: `https://securetoken.google.com/${PROJECT_ID}`,
          aud: PROJECT_ID,
          auth_time: nowSec - 10,
          iat: nowSec - 10,
          exp: nowSec + 3600,
          sub: uid,
          email: `${uid}@example.com`,
        })
      );
      const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey);
      return `${header}.${payload}.${base64Url(sig)}`;
    },
  };
}

function seedNumber(db, overrides = {}) {
  const nowMs = overrides.nowMs ?? 1_766_300_000_000;
  const row = {
    id: "num_old_1",
    user_id: "uid_alice",
    e164_number: "+6281200001111",
    provider_key: "test_free_pstn",
    provider_name: "Test Free PSTN",
    provider_reference_id: "ref_old_1",
    number_type: "DEDICATED_RENTED",
    status: "ACTIVE",
    exclusive: 1,
    inbound_sms_supported: 1,
    cost_model: "FREE",
    pstn_sms_capable: 1,
    auto_replace_enabled: 1,
    expires_at: nowMs + 2 * 60 * 60 * 1000, // 2h from now (< 24h lead time)
    ...overrides,
  };
  db.raw
    .prepare(
      `INSERT INTO virtual_numbers (
         id, user_id, e164_number, provider_key, provider_name, provider_reference_id,
         number_type, status, exclusive, inbound_sms_supported,
         whatsapp_eligible, whatsapp_support_status, label,
         cost_model, pstn_sms_capable, auto_replace_enabled,
         expires_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'UNVERIFIED', 'Nomor Privat', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.user_id,
      row.e164_number,
      row.provider_key,
      row.provider_name,
      row.provider_reference_id,
      row.number_type,
      row.status,
      row.exclusive,
      row.inbound_sms_supported,
      row.cost_model,
      row.pstn_sms_capable,
      row.auto_replace_enabled,
      row.expires_at,
      nowMs,
      nowMs
    );
  return row;
}

test("Cron sweep keeps REPLACEMENT_PENDING and never uses VoIPBIN +899 or paid providers when no free PSTN provider exists", async () => {
  let voipbinCalled = false;
  let paidCalled = false;

  const mockVoipbin = new VoipbinVirtualProviderAdapter({
    configured: true,
    fetcher: async () => {
      voipbinCalled = true;
      return new Response("{}", { status: 500 });
    },
  });
  const paidAdapter = {
    capabilities: {
      key: "test_paid_pstn",
      displayName: "Paid PSTN",
      configured: true,
      supportsIndonesiaE164: true,
      supportsFree: false,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: true,
      canAllocateDedicated: true,
      supportsExternalSms: true,
      supportsInboundSmsWebhook: true,
      costModel: "PAID",
      estimatedExpiryMs: 30 * 86400 * 1000,
      freeQuotaRemaining: 0,
      supportsNumberRelease: true,
      webhookSignatureSupported: true,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    },
    async provisionIndonesianNumber() {
      paidCalled = true;
      throw new Error("MUST_NOT_CALL_PAID_PROVIDER");
    },
  };

  const h = createHarness({
    voipbinAccessKey: "fake_test_vb_key",
    providerRegistry: new ProviderAdapterRegistry([
      new UnconfiguredProviderAdapter(),
      mockVoipbin,
      paidAdapter,
    ]),
  });
  seedNumber(h.db, { nowMs: h.nowMs() });

  const sum1 = await runAutoReplacementSweep(h.env, h.registry, h.nowMs());
  assert.equal(sum1.scannedExpiring, 1);
  assert.equal(sum1.queuedJobs, 1);
  assert.equal(sum1.pendingCount, 1);
  assert.equal(sum1.replacedCount, 0);
  assert.equal(voipbinCalled, false);
  assert.equal(paidCalled, false);

  const oldNum = h.db.raw
    .prepare("SELECT replacement_status FROM virtual_numbers WHERE id = 'num_old_1'")
    .get();
  assert.equal(oldNum.replacement_status, "REPLACEMENT_PENDING");

  // Pending notification recorded only once even if sweep runs again on retry
  const notifCount1 = h.db.raw
    .prepare("SELECT COUNT(*) as c FROM user_notifications WHERE user_id = 'uid_alice'")
    .get().c;
  assert.equal(notifCount1, 1);

  h.advanceMs(31 * 60 * 1000);
  await runAutoReplacementSweep(h.env, h.registry, h.nowMs());
  const notifCount2 = h.db.raw
    .prepare("SELECT COUNT(*) as c FROM user_notifications WHERE user_id = 'uid_alice'")
    .get().c;
  assert.equal(notifCount2, 1);
});

test("Quota-exhausted free provider defers to REPLACEMENT_PENDING with exponential backoff retry", async () => {
  let availChecks = 0;
  const freeQuotaExhaustedAdapter = {
    capabilities: {
      key: "test_free_pstn",
      displayName: "Free PSTN",
      configured: true,
      supportsIndonesiaE164: true,
      supportsFree: true,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: true,
      canAllocateDedicated: true,
      supportsExternalSms: true,
      supportsInboundSmsWebhook: true,
      costModel: "FREE",
      estimatedExpiryMs: 7 * 86400 * 1000,
      freeQuotaRemaining: 0,
      supportsNumberRelease: true,
      webhookSignatureSupported: true,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    },
    async checkAvailability() {
      availChecks++;
      return {
        available: false,
        costModel: "FREE",
        freeQuotaRemaining: 0,
        reason: "Kuota gratis harian habis.",
      };
    },
    async provisionIndonesianNumber() {
      throw new Error("MUST_NOT_PROVISION_WHEN_QUOTA_ZERO");
    },
  };

  const h = createHarness({
    providerRegistry: new ProviderAdapterRegistry([
      new UnconfiguredProviderAdapter(),
      freeQuotaExhaustedAdapter,
    ]),
  });
  seedNumber(h.db, { nowMs: h.nowMs() });

  const sum = await runAutoReplacementSweep(h.env, h.registry, h.nowMs());
  assert.equal(sum.pendingCount, 1);
  assert.equal(availChecks, 0); // Rejected early by capability freeQuotaRemaining === 0
  const job = h.db.raw
    .prepare("SELECT status, attempts, next_retry_at FROM number_replacement_jobs WHERE user_id = 'uid_alice'")
    .get();
  assert.equal(job.status, "REPLACEMENT_PENDING");
  assert.equal(job.attempts, 1);
  assert.ok(job.next_retry_at > h.nowMs());
});

test("Eligible free PSTN +62 provider replaces atomically, preserves old SMS history, notifies user, and releases old number AFTER commit", async () => {
  const events = [];
  const eligibleAdapter = {
    capabilities: {
      key: "test_free_pstn",
      displayName: "Test Free PSTN",
      configured: true,
      supportsIndonesiaE164: true,
      supportsFree: true,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: true,
      canAllocateDedicated: true,
      supportsExternalSms: true,
      supportsInboundSmsWebhook: true,
      costModel: "FREE",
      estimatedExpiryMs: 7 * 86400 * 1000,
      freeQuotaRemaining: 5,
      supportsNumberRelease: true,
      webhookSignatureSupported: true,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    },
    async checkAvailability() {
      events.push("checkAvailability");
      return {
        available: true,
        costModel: "FREE",
        freeQuotaRemaining: 5,
        reason: "Tersedia",
      };
    },
    async provisionIndonesianNumber(ctx) {
      events.push("provision");
      // Must exclude existing numbers (including Alice's old & Bob's active number)
      assert.equal(ctx.excludedNumbers.has("+6281200001111"), true);
      assert.equal(ctx.excludedNumbers.has("+6281299998888"), true);
      return {
        allocated: true,
        e164Number: "+6281200002222",
        providerName: "Test Free PSTN",
        providerReferenceId: "ref_new_2",
        numberType: "DEDICATED_RENTED",
        exclusive: true,
        inboundSmsSupported: true,
        pstnSmsCapable: true,
        costModel: "FREE",
        whatsappOfficialEvidenceVerified: false,
        whatsappEvidenceReference: null,
      };
    },
    async releaseNumber(ctx) {
      events.push(`release:${ctx.providerReferenceId}`);
      // By the time releaseNumber runs, the new number MUST already be committed in D1
      const committed = h.db.raw
        .prepare("SELECT COUNT(*) as c FROM virtual_numbers WHERE e164_number = '+6281200002222'")
        .get().c;
      assert.equal(committed, 1);
      return { released: true, reason: "OK" };
    },
  };

  const h = createHarness({
    providerRegistry: new ProviderAdapterRegistry([
      new UnconfiguredProviderAdapter(),
      eligibleAdapter,
    ]),
  });

  const nowMs = h.nowMs();
  seedNumber(h.db, { nowMs });
  // Bob owns another number so provider must never collide
  seedNumber(h.db, {
    id: "num_bob_1",
    user_id: "uid_bob",
    e164_number: "+6281299998888",
    expires_at: nowMs + 10 * 86400 * 1000,
    nowMs,
  });
  // Old SMS attached to Alice's old number
  h.db.raw
    .prepare(
      `INSERT INTO sms_messages (id, user_id, virtual_number_id, recipient_number, sender, body, detected_otp, has_otp, read, archived, pinned, provider_message_id, received_at, created_at, updated_at)
       VALUES ('msg_old_1', 'uid_alice', 'num_old_1', '+6281200001111', 'BANK', 'OTP Lama 112233', '112233', 1, 0, 0, 0, 'pm_old_1', ?, ?, ?)`
    )
    .run(nowMs, nowMs, nowMs);

  const sum = await runAutoReplacementSweep(h.env, h.registry, nowMs);
  assert.equal(sum.replacedCount, 1);
  assert.deepEqual(events, ["checkAvailability", "provision", "release:ref_old_1"]);

  const oldNum = h.db.raw
    .prepare("SELECT status, replacement_status, replaced_by_number_id FROM virtual_numbers WHERE id = 'num_old_1'")
    .get();
  assert.equal(oldNum.status, "EXPIRED");
  assert.equal(oldNum.replacement_status, "REPLACED");
  assert.ok(oldNum.replaced_by_number_id);

  const newNum = h.db.raw
    .prepare("SELECT e164_number, status, replaces_number_id, pstn_sms_capable, cost_model FROM virtual_numbers WHERE id = ?")
    .get(oldNum.replaced_by_number_id);
  assert.equal(newNum.e164_number, "+6281200002222");
  assert.equal(newNum.status, "ACTIVE");
  assert.equal(newNum.replaces_number_id, "num_old_1");
  assert.equal(newNum.pstn_sms_capable, 1);
  assert.equal(newNum.cost_model, "FREE");

  // Old SMS history preserved and still bound to old number
  const oldSms = h.db.raw
    .prepare("SELECT virtual_number_id, recipient_number FROM sms_messages WHERE id = 'msg_old_1'")
    .get();
  assert.equal(oldSms.virtual_number_id, "num_old_1");
  assert.equal(oldSms.recipient_number, "+6281200001111");

  // Notification & audit log created
  const notif = h.db.raw
    .prepare("SELECT kind, read FROM user_notifications WHERE user_id = 'uid_alice'")
    .get();
  assert.equal(notif.kind, "NUMBER_REPLACED");
  assert.equal(notif.read, 0);

  const audit = h.db.raw
    .prepare("SELECT event_type FROM privacy_audit_logs WHERE user_id = 'uid_alice'")
    .get();
  assert.equal(audit.event_type, "NUMBER_REPLACED");
});

test("Concurrency lock prevents two active replacement jobs for the same user and rejects duplicate provider numbers", async () => {
  const dupAdapter = {
    capabilities: {
      key: "test_free_pstn",
      displayName: "Dup PSTN",
      configured: true,
      supportsIndonesiaE164: true,
      supportsFree: true,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: true,
      canAllocateDedicated: true,
      supportsExternalSms: true,
      supportsInboundSmsWebhook: true,
      costModel: "FREE",
      estimatedExpiryMs: 7 * 86400 * 1000,
      freeQuotaRemaining: 5,
      supportsNumberRelease: false,
      webhookSignatureSupported: false,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    },
    async provisionIndonesianNumber() {
      // Maliciously returns Bob's owned number!
      return {
        allocated: true,
        e164Number: "+6281299998888",
        providerName: "Dup PSTN",
        providerReferenceId: "ref_dup_1",
        numberType: "DEDICATED_RENTED",
        exclusive: true,
        inboundSmsSupported: true,
        pstnSmsCapable: true,
        costModel: "FREE",
        whatsappOfficialEvidenceVerified: false,
        whatsappEvidenceReference: null,
      };
    },
  };

  const h = createHarness({
    providerRegistry: new ProviderAdapterRegistry([
      new UnconfiguredProviderAdapter(),
      dupAdapter,
    ]),
  });
  const nowMs = h.nowMs();
  const num1 = seedNumber(h.db, { id: "num_a1", e164_number: "+6281211110001", nowMs });
  const num2 = seedNumber(h.db, { id: "num_a2", e164_number: "+6281211110002", nowMs });
  seedNumber(h.db, {
    id: "num_b1",
    user_id: "uid_bob",
    e164_number: "+6281299998888",
    expires_at: nowMs + 10 * 86400 * 1000,
    nowMs,
  });

  const q1 = await queueReplacementJob(h.env.DB, num1, "MANUAL_TRIGGER", nowMs);
  assert.equal(q1.created, true);

  // Second concurrent job for same user MUST be blocked
  const q2 = await queueReplacementJob(h.env.DB, num2, "MANUAL_TRIGGER", nowMs);
  assert.equal(q2.created, false);
  assert.equal(q2.job.id, q1.job.id);

  // Duplicate number via API returns HTTP 409 for num_a2
  const aliceToken = h.tokenFor("uid_alice");
  const conflictRes = await h.app.fetch(
    new Request("https://worker.example/api/numbers/num_a2/request-replacement", {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
    }),
    h.env
  );
  assert.equal(conflictRes.status, 409);

  // Running sweep rejects Bob's duplicate number -> stays REPLACEMENT_PENDING
  const sum = await runAutoReplacementSweep(h.env, h.registry, nowMs);
  assert.equal(sum.replacedCount, 0);
  assert.equal(sum.pendingCount, 1);
});

test("Stale REPLACING lock recovers safely and transitions to REPLACEMENT_FAILED after max_attempts", async () => {
  const h = createHarness();
  const nowMs = h.nowMs();
  const staleMs = nowMs - LIMITS.REPLACEMENT_STALE_MS - 10_000;
  seedNumber(h.db, { id: "num_stale_1", nowMs: staleMs });

  h.db.raw
    .prepare(
      `INSERT INTO number_replacement_jobs (
         id, user_id, old_number_id, new_number_id, status, reason,
         attempts, max_attempts, next_retry_at, lock_started_at, created_at, updated_at
       ) VALUES ('rpl_stale_max', 'uid_alice', 'num_stale_1', NULL, 'REPLACING', 'EXPIRED', ?, ?, NULL, ?, ?, ?)`
    )
    .run(LIMITS.REPLACEMENT_MAX_ATTEMPTS, LIMITS.REPLACEMENT_MAX_ATTEMPTS, staleMs, staleMs, staleMs);

  const sum = await runAutoReplacementSweep(h.env, h.registry, nowMs);
  assert.equal(sum.recoveredStaleLocks, 1);
  assert.equal(sum.failedCount, 1);

  const job = h.db.raw
    .prepare("SELECT status FROM number_replacement_jobs WHERE id = 'rpl_stale_max'")
    .get();
  assert.equal(job.status, "REPLACEMENT_FAILED");

  const notif = h.db.raw
    .prepare("SELECT kind FROM user_notifications WHERE job_id = 'rpl_stale_max'")
    .get();
  assert.equal(notif.kind, "REPLACEMENT_FAILED");
});

test("Cross-user ownership checks block auto-replace, request-replacement, and notification read", async () => {
  const h = createHarness();
  const nowMs = h.nowMs();
  seedNumber(h.db, { id: "num_alice_priv", user_id: "uid_alice", nowMs });
  h.db.raw
    .prepare(
      `INSERT INTO user_notifications (id, user_id, kind, title, body, read, created_at)
       VALUES ('ntf_alice_1', 'uid_alice', 'REPLACEMENT_PENDING', 'T', 'B', 0, ?)`
    )
    .run(nowMs);

  const bobToken = h.tokenFor("uid_bob");
  const r1 = await h.app.fetch(
    new Request("https://worker.example/api/numbers/num_alice_priv/auto-replace", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bobToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled: false }),
    }),
    h.env
  );
  assert.equal(r1.status, 404);

  const r2 = await h.app.fetch(
    new Request("https://worker.example/api/numbers/num_alice_priv/request-replacement", {
      method: "POST",
      headers: { Authorization: `Bearer ${bobToken}` },
    }),
    h.env
  );
  assert.equal(r2.status, 404);

  const r3 = await h.app.fetch(
    new Request("https://worker.example/api/notifications/ntf_alice_1/read", {
      method: "POST",
      headers: { Authorization: `Bearer ${bobToken}` },
    }),
    h.env
  );
  assert.equal(r3.status, 404);
});
