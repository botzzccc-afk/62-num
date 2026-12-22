const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const { createWorkerApp } = require("../dist-test/index.js");
const { FirebaseIdTokenVerifier } = require("../dist-test/firebaseAuth.js");

const ROOT_DIR = path.join(__dirname, "..");
const MIGRATION_0001 = fs.readFileSync(path.join(ROOT_DIR, "migrations", "0001_init.sql"), "utf8");
const MIGRATION_0002 = fs.readFileSync(path.join(ROOT_DIR, "migrations", "0002_auto_replacement.sql"), "utf8");
const MIGRATION_0003 = fs.readFileSync(
  path.join(ROOT_DIR, "migrations", "0003_international_country_support.sql"),
  "utf8"
);
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT_DIR, "schema.sql"), "utf8");

function introspectSchema(db) {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`
    )
    .all()
    .map((r) => r.name);

  const details = {};
  for (const table of tables) {
    const columns = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => ({
        name: c.name,
        type: c.type,
        notnull: c.notnull,
        dflt_value: c.dflt_value,
        pk: c.pk,
      }));
    const indexes = db
      .prepare(`PRAGMA index_list(${table})`)
      .all()
      .filter((i) => !i.name.startsWith("sqlite_autoindex_"))
      .map((i) => ({
        name: i.name,
        unique: i.unique,
        partial: i.partial,
        cols: db
          .prepare(`PRAGMA index_info(${i.name})`)
          .all()
          .map((ic) => ic.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const fks = db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all()
      .map((f) => ({
        table: f.table,
        from: f.from,
        to: f.to,
      }));
    details[table] = { columns, indexes, fks };
  }
  return { tables, details };
}

test("Migration parity: empty DB with (0001 -> 0002 -> 0003) matches schema.sql exactly with zero FK errors", () => {
  const migratedDb = new DatabaseSync(":memory:");
  migratedDb.exec("PRAGMA foreign_keys = ON;");
  migratedDb.exec(MIGRATION_0001);
  migratedDb.exec(MIGRATION_0002);
  migratedDb.exec(MIGRATION_0003);

  const freshDb = new DatabaseSync(":memory:");
  freshDb.exec("PRAGMA foreign_keys = ON;");
  freshDb.exec(SCHEMA_SQL);

  assert.deepEqual(migratedDb.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(freshDb.prepare("PRAGMA foreign_key_check").all(), []);

  assert.deepEqual(introspectSchema(migratedDb), introspectSchema(freshDb));
});

test("Migration safety: upgrading from seeded 0001 -> 0002 -> 0003 preserves 100% of users, requests, numbers, SMS, and audit logs", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(MIGRATION_0001);

  const ts = 1_766_300_000_000;
  db.prepare(
    `INSERT INTO user_profiles (user_id, display_name, email, created_at, updated_at)
     VALUES ('uid_alice', 'Alice', 'alice@example.com', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
     VALUES ('req_old_id', 'uid_alice', '+62', 'PERMANENT_FREE', 'Verifikasi lama', 'none_configured', 'PROVIDER_NOT_CONFIGURED', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, whatsapp_eligible, whatsapp_support_status, label, created_at, updated_at)
     VALUES ('num_legacy_1', 'uid_alice', '+6281200001111', 'official_dedicated_adapter', 'Legacy', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, 0, 'UNVERIFIED', 'Nomor Lama', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO sms_messages (id, user_id, virtual_number_id, recipient_number, sender, body, detected_otp, has_otp, provider_message_id, received_at, created_at, updated_at)
     VALUES ('msg_legacy_1', 'uid_alice', 'num_legacy_1', '+6281200001111', 'BANK', 'OTP 123456', '123456', 1, 'pm_leg_1', ?, ?, ?)`
  ).run(ts, ts, ts);
  db.prepare(
    `INSERT INTO webhook_events (id, provider_key, provider_message_id, message_doc_id, processed_at)
     VALUES ('evt_leg_1', 'official_dedicated_adapter', 'pm_leg_1', 'msg_legacy_1', ?)`
  ).run(ts);
  db.prepare(
    `INSERT INTO rate_limits (user_id, window_start_ms, last_request_ms, count, updated_at)
     VALUES ('uid_alice', ?, ?, 1, ?)`
  ).run(ts, ts, ts);
  db.prepare(
    `INSERT INTO privacy_audit_logs (id, user_id, event_type, summary, created_at)
     VALUES ('log_leg_1', 'uid_alice', 'LOGIN', 'Login awal sebelum migrasi', ?),
            ('log_leg_2', 'uid_alice', 'NUMBER_REQUESTED', 'Permintaan awal +62', ?)`
  ).run(ts, ts + 1000);

  // Confirm 0001 originally rejected international code '+1'
  assert.throws(() => {
    db.prepare(
      `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
       VALUES ('req_us_blocked', 'uid_alice', '+1', 'PERMANENT_FREE', 'Test US', 'none_configured', 'PENDING_PROVIDER', ?, ?)`
    ).run(ts, ts);
  });

  // Apply 0002 then 0003
  db.exec(MIGRATION_0002);
  db.exec(MIGRATION_0003);

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM user_profiles").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM number_requests").get().c, 1);
  assert.equal(db.prepare("SELECT country_code FROM number_requests WHERE id = 'req_old_id'").get().country_code, "+62");
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM virtual_numbers").get().c, 1);
  assert.equal(db.prepare("SELECT auto_replace_enabled, cost_model, pstn_sms_capable FROM virtual_numbers WHERE id = 'num_legacy_1'").get().auto_replace_enabled, 1);
  assert.equal(db.prepare("SELECT virtual_number_id, body FROM sms_messages WHERE id = 'msg_legacy_1'").get().virtual_number_id, "num_legacy_1");
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM webhook_events").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM rate_limits").get().c, 1);
  const logs = db.prepare("SELECT id, event_type, summary FROM privacy_audit_logs ORDER BY id").all();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].summary, "Login awal sebelum migrasi");
  assert.equal(logs[1].event_type, "NUMBER_REQUESTED");
});

test("Migration safety: upgrading from seeded (0001 + 0002) -> 0003 preserves replacement jobs, notifications, SMS, and audit history", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(MIGRATION_0001);
  db.exec(MIGRATION_0002);

  const ts = 1_766_300_000_000;
  db.prepare(
    `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, whatsapp_eligible, whatsapp_support_status, label, cost_model, pstn_sms_capable, replacement_status, replaced_by_number_id, created_at, updated_at)
     VALUES ('num_old', 'uid_alice', '+6281200001111', 'p1', 'P1', 'DEDICATED_RENTED', 'EXPIRED', 1, 1, 0, 'UNVERIFIED', 'Old', 'FREE', 1, 'REPLACED', 'num_new', ?, ?),
            ('num_new', 'uid_alice', '+6281200002222', 'p1', 'P1', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, 0, 'UNVERIFIED', 'New', 'FREE', 1, NULL, NULL, ?, ?)`
  ).run(ts, ts, ts, ts);
  db.prepare(
    `INSERT INTO sms_messages (id, user_id, virtual_number_id, recipient_number, sender, body, provider_message_id, received_at, created_at, updated_at)
     VALUES ('msg_old', 'uid_alice', 'num_old', '+6281200001111', 'BANK', 'Lama', 'pm_1', ?, ?, ?),
            ('msg_new', 'uid_alice', 'num_new', '+6281200002222', 'BANK', 'Baru', 'pm_2', ?, ?, ?)`
  ).run(ts, ts, ts, ts + 1000, ts + 1000, ts + 1000);
  db.prepare(
    `INSERT INTO number_replacement_jobs (id, user_id, old_number_id, new_number_id, status, reason, created_at, updated_at)
     VALUES ('rpl_1', 'uid_alice', 'num_old', 'num_new', 'REPLACED', 'EXPIRED', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO user_notifications (id, user_id, kind, title, body, related_number_id, job_id, created_at)
     VALUES ('ntf_1', 'uid_alice', 'NUMBER_REPLACED', 'Diganti', 'Nomor diganti', 'num_new', 'rpl_1', ?)`
  ).run(ts);
  db.prepare(
    `INSERT INTO privacy_audit_logs (id, user_id, event_type, summary, created_at)
     VALUES ('log_rpl', 'uid_alice', 'NUMBER_REPLACED', 'Audit replacement', ?)`
  ).run(ts);

  db.exec(MIGRATION_0003);

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM number_replacement_jobs").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM user_notifications").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM privacy_audit_logs").get().c, 1);
  assert.equal(db.prepare("SELECT virtual_number_id FROM sms_messages WHERE id = 'msg_old'").get().virtual_number_id, "num_old");
  assert.equal(db.prepare("SELECT virtual_number_id FROM sms_messages WHERE id = 'msg_new'").get().virtual_number_id, "num_new");
});

test("International country_code CHECK validates E.164 calling codes, defaults to +62, and rejects malformed inputs", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(MIGRATION_0001);
  db.exec(MIGRATION_0002);
  db.exec(MIGRATION_0003);

  const ts = 1_766_300_000_000;
  // Default country_code when omitted must be '+62'
  db.prepare(
    `INSERT INTO number_requests (id, user_id, preferred_type, purpose, provider_key, status, created_at, updated_at)
     VALUES ('req_default', 'uid_alice', 'PERMANENT_FREE', 'Default CC', 'none_configured', 'PENDING_PROVIDER', ?, ?)`
  ).run(ts, ts);
  assert.equal(
    db.prepare("SELECT country_code FROM number_requests WHERE id = 'req_default'").get().country_code,
    "+62"
  );

  for (const [idx, code] of ["+1", "+44", "+62", "+65", "+81", "+886", "+899"].entries()) {
    db.prepare(
      `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
       VALUES (?, 'uid_alice', ?, 'PERMANENT_FREE', 'Intl OK', 'none_configured', 'PENDING_PROVIDER', ?, ?)`
    ).run(`req_ok_${idx}`, code, ts, ts);
  }

  for (const bad of ["+0", "+062", "62", "+", "+62a", "+1234", "", "+62 ", " +62", "+62;DROP"]) {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
         VALUES ('req_bad', 'uid_alice', ?, 'PERMANENT_FREE', 'Bad CC', 'none_configured', 'PENDING_PROVIDER', ?, ?)`
      ).run(bad, ts, ts);
    }, `Expected CHECK constraint to reject country_code=${JSON.stringify(bad)}`);
  }
});

test("Partial unique index idx_replacement_active_user blocks concurrent jobs per user but isolates different users", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);
  const ts = 1_766_300_000_000;

  db.prepare(
    `INSERT INTO virtual_numbers (id, user_id, e164_number, provider_key, provider_name, number_type, status, exclusive, inbound_sms_supported, created_at, updated_at)
     VALUES ('n_a1', 'uid_alice', '+6281200000001', 'p', 'P', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, ?, ?),
            ('n_a2', 'uid_alice', '+6281200000002', 'p', 'P', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, ?, ?),
            ('n_b1', 'uid_bob', '+6281200000003', 'p', 'P', 'DEDICATED_RENTED', 'ACTIVE', 1, 1, ?, ?)`
  ).run(ts, ts, ts, ts, ts, ts);

  db.prepare(
    `INSERT INTO number_replacement_jobs (id, user_id, old_number_id, status, reason, created_at, updated_at)
     VALUES ('j_a1', 'uid_alice', 'n_a1', 'REPLACEMENT_PENDING', 'EXPIRED', ?, ?)`
  ).run(ts, ts);

  // Same user + another active job -> MUST throw UNIQUE constraint error
  assert.throws(() => {
    db.prepare(
      `INSERT INTO number_replacement_jobs (id, user_id, old_number_id, status, reason, created_at, updated_at)
       VALUES ('j_a2', 'uid_alice', 'n_a2', 'REPLACING', 'EXPIRED', ?, ?)`
    ).run(ts, ts);
  });

  // Different user (Bob) -> MUST succeed concurrently
  db.prepare(
    `INSERT INTO number_replacement_jobs (id, user_id, old_number_id, status, reason, created_at, updated_at)
     VALUES ('j_b1', 'uid_bob', 'n_b1', 'REPLACEMENT_PENDING', 'EXPIRED', ?, ?)`
  ).run(ts, ts);

  // After Alice's job reaches REPLACED, a new active job for Alice MUST succeed
  db.prepare("UPDATE number_replacement_jobs SET status = 'REPLACED' WHERE id = 'j_a1'").run();
  db.prepare(
    `INSERT INTO number_replacement_jobs (id, user_id, old_number_id, status, reason, created_at, updated_at)
     VALUES ('j_a3', 'uid_alice', 'n_a2', 'REPLACEMENT_PENDING', 'EXPIRING_SOON', ?, ?)`
  ).run(ts, ts);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM number_replacement_jobs").get().c, 3);
});

test("Atomic rollback preserves number_requests and privacy_audit_logs if migration fails mid-way", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(MIGRATION_0001);
  db.exec(MIGRATION_0002);

  const ts = 1_766_300_000_000;
  db.prepare(
    `INSERT INTO number_requests (id, user_id, country_code, preferred_type, purpose, provider_key, status, created_at, updated_at)
     VALUES ('req_keep', 'uid_alice', '+62', 'PERMANENT_FREE', 'Keep me', 'none_configured', 'PENDING_PROVIDER', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO privacy_audit_logs (id, user_id, event_type, summary, created_at)
     VALUES ('log_keep', 'uid_alice', 'LOGIN', 'Keep audit', ?)`
  ).run(ts);

  // Simulate a failure right after number_requests_new is populated, inside D1's transaction boundary
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(MIGRATION_0003);
    throw new Error("SIMULATED_FAILURE_AFTER_REBUILD");
  } catch {
    db.exec("ROLLBACK");
  }

  assert.equal(db.prepare("SELECT COUNT(*) as c FROM number_requests WHERE id = 'req_keep'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM privacy_audit_logs WHERE id = 'log_keep'").get().c, 1);
});

test("Worker API accepts international countryCode, defaults to +62, rejects malformed codes, and preserves user isolation", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_0001);
  sqlite.exec(MIGRATION_0002);
  sqlite.exec(MIGRATION_0003);

  function makeStmt(sql, bound = []) {
    return {
      sql,
      bound,
      bind(...values) {
        return makeStmt(sql, values.map((v) => (v === undefined ? null : v)));
      },
      async first() {
        return sqlite.prepare(sql).get(...bound) ?? null;
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...bound) };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...bound);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }

  const db = {
    prepare: (sql) => makeStmt(sql, []),
    async batch(stmts) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((s) => {
          const info = sqlite.prepare(s.sql).run(...s.bound);
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };

  const nowMs = 1_766_300_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "kid_intl", alg: "RS256", use: "sig" };
  const b64u = (x) => Buffer.from(x).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const sign = (uid) => {
    const h = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kid_intl" }));
    const p = b64u(JSON.stringify({
      iss: "https://securetoken.google.com/gen-lang-client-0300799252",
      aud: "gen-lang-client-0300799252",
      auth_time: nowSec - 10,
      iat: nowSec - 10,
      exp: nowSec + 3600,
      sub: uid,
      email: `${uid}@example.com`,
    }));
    const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey);
    return `${h}.${p}.${b64u(sig)}`;
  };

  const app = createWorkerApp({
    authVerifier: new FirebaseIdTokenVerifier({
      nowSec: () => nowSec,
      fetcher: async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } }),
    }),
    nowMs: () => nowMs,
  });
  const env = { DB: db, FIREBASE_PROJECT_ID: "gen-lang-client-0300799252", PROVIDER_ADAPTER: "none_configured" };

  const aliceToken = sign("uid_alice");
  const bobToken = sign("uid_bob");

  // Valid international countryCode (+1)
  const usRes = await app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "req_us_api",
        countryCode: "+1",
        preferredType: "PERMANENT_FREE",
        purpose: "Uji kode negara +1",
      }),
    }),
    env
  );
  assert.equal(usRes.status, 200);
  assert.equal(
    sqlite.prepare("SELECT country_code FROM number_requests WHERE id = 'req_us_api'").get().country_code,
    "+1"
  );

  // Invalid countryCode (+062) -> 400
  const badRes = await app.fetch(
    new Request("https://worker.example/requestIndonesianNumber", {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "req_bad_cc",
        countryCode: "+062",
        preferredType: "PERMANENT_FREE",
        purpose: "Invalid CC",
      }),
    }),
    env
  );
  assert.equal(badRes.status, 400);

  // Bob cannot read Alice's international request
  const bobBoot = await (
    await app.fetch(
      new Request("https://worker.example/api/bootstrap", {
        headers: { Authorization: `Bearer ${bobToken}` },
      }),
      env
    )
  ).json();
  assert.equal(bobBoot.numberRequests.length, 0);
});
