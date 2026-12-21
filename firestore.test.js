const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_001";
const BOB_UID = "bob_uid_002";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function buildProfilePayload(uid, overrides = {}) {
  const now = new Date(Date.now() - 2000);
  return {
    userId: uid,
    displayName: "Dika Pratama",
    email: "dika@example.com",
    maskOtpByDefault: true,
    maskNumbersOnDashboard: false,
    hideMessagePreview: true,
    autoDeleteDays: 30,
    otpHighlightEnabled: true,
    privacyAuditEnabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test("Unauthenticated users cannot read or write any user data", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("virtualNumbers")
      .get()
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("messages").get()
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .set(buildProfilePayload(ALICE_UID))
  );
});

test("Owner can create and partially update own profile, but cannot spoof extra fields or cross-user read", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set(buildProfilePayload(ALICE_UID))
  );

  // Partial privacy toggle update
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      maskOtpByDefault: false,
      autoDeleteDays: 7,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject invalid autoDeleteDays
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      autoDeleteDays: 999,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject ghost field / shadow update
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject @DocumentId 'id' written into doc body
  await assertFails(
    bobDb
      .collection("users")
      .doc(BOB_UID)
      .set(buildProfilePayload(BOB_UID, { id: BOB_UID }))
  );

  // Reject future timestamp
  await assertFails(
    bobDb
      .collection("users")
      .doc(BOB_UID)
      .set(buildProfilePayload(BOB_UID, { createdAt: new Date(Date.now() + 60000) }))
  );

  // Bob cannot read or modify Alice's profile
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({
      maskOtpByDefault: false,
      updatedAt: new Date(Date.now() - 500),
    })
  );
  // Collection listing of /users is forbidden
  await assertFails(aliceDb.collection("users").get());
});

test("Virtual numbers are strictly read-only to owner and invisible to other users", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const now = new Date(Date.now() - 5000);
    await ctx
      .firestore()
      .collection("users")
      .doc(ALICE_UID)
      .collection("virtualNumbers")
      .doc("num_1")
      .set({
        userId: ALICE_UID,
        e164Number: "+6281200000000",
        providerName: "Official Test Backend",
        numberType: "DEDICATED_RENTED",
        status: "ACTIVE",
        exclusive: true,
        whatsappEligible: false,
        label: "Backend Test",
        createdAt: now,
        updatedAt: now,
      });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  // Owner can read & list own numbers
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("virtualNumbers")
      .get()
  );

  // Client CANNOT fabricate or modify virtual numbers
  const now = new Date(Date.now() - 1000);
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("virtualNumbers")
      .doc("fake_num")
      .set({
        userId: ALICE_UID,
        e164Number: "+6289999999999",
        providerName: "Fake",
        numberType: "DEDICATED_RENTED",
        status: "ACTIVE",
        exclusive: true,
        whatsappEligible: false,
        label: "Fake",
        createdAt: now,
        updatedAt: now,
      })
  );
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("virtualNumbers")
      .doc("num_1")
      .delete()
  );

  // Cross-user read denied
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("virtualNumbers").get()
  );
});

test("SMS messages cannot be fabricated by clients; owner can read, flag, and delete only own SMS", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const now = new Date(Date.now() - 5000);
    await ctx
      .firestore()
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("msg_1")
      .set({
        userId: ALICE_UID,
        virtualNumberId: "num_1",
        recipientNumber: "+6281200000000",
        sender: "BANK",
        body: "Kode OTP Anda 482910",
        detectedOtp: "482910",
        hasOtp: true,
        read: false,
        archived: false,
        pinned: false,
        providerMessageId: "prov_msg_1",
        receivedAt: now,
        createdAt: now,
        updatedAt: now,
      });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  // Owner can list & update flags
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("messages").get()
  );
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("msg_1")
      .update({
        read: true,
        pinned: true,
        updatedAt: new Date(Date.now() - 1000),
      })
  );

  // Owner CANNOT tamper with SMS body or OTP
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("msg_1")
      .update({
        body: "Tampered body",
        detectedOtp: "999999",
        updatedAt: new Date(Date.now() - 500),
      })
  );

  // Owner CANNOT fabricate fake incoming SMS
  const now = new Date(Date.now() - 1000);
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("fake_msg")
      .set({
        userId: ALICE_UID,
        virtualNumberId: "num_1",
        recipientNumber: "+6281200000000",
        sender: "FAKE",
        body: "OTP 123456",
        hasOtp: true,
        read: false,
        archived: false,
        pinned: false,
        providerMessageId: "fake_1",
        receivedAt: now,
        createdAt: now,
        updatedAt: now,
      })
  );

  // Bob CANNOT see Alice's SMS
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("messages").get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("msg_1")
      .get()
  );

  // Owner can delete own SMS
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("messages")
      .doc("msg_1")
      .delete()
  );
});

test("Number requests: direct client create is denied; owner can read/cancel backend-created PENDING_PROVIDER once", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 2000);

  // Direct client create is forbidden (must call Cloud Function requestIndonesianNumber)
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_direct")
      .set({
        userId: ALICE_UID,
        countryCode: "+62",
        preferredType: "PERMANENT_FREE",
        purpose: "Verifikasi layanan pribadi",
        providerKey: "none_configured",
        status: "PENDING_PROVIDER",
        statusNote: "Menunggu penyedia resmi gratis & permanen.",
        createdAt: now,
        updatedAt: now,
      })
  );

  // Seed backend-created request via Admin bypass
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_1")
      .set({
        userId: ALICE_UID,
        countryCode: "+62",
        preferredType: "PERMANENT_FREE",
        purpose: "Verifikasi layanan pribadi",
        providerKey: "none_configured",
        status: "PENDING_PROVIDER",
        statusNote: "Menunggu penyedia resmi.",
        createdAt: now,
        updatedAt: now,
      });
  });

  // Reject self-fulfilled status on create
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_bad")
      .set({
        userId: ALICE_UID,
        countryCode: "+62",
        preferredType: "PERMANENT_FREE",
        purpose: "Mencoba bypass status",
        providerKey: "none_configured",
        status: "FULFILLED",
        createdAt: now,
        updatedAt: now,
      })
  );

  // Owner can cancel pending request
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_1")
      .update({
        status: "CANCELLED",
        statusNote: "Dibatalkan oleh pemilik akun.",
        updatedAt: new Date(Date.now() - 1000),
      })
  );

  // Terminal state lock: cannot update a CANCELLED request
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_1")
      .update({
        status: "PENDING_PROVIDER",
        updatedAt: new Date(Date.now() - 500),
      })
  );

  // Bob cannot list or delete Alice's request
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("numberRequests").get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_1")
      .delete()
  );
});

test("Privacy audit logs are append-only to owner and isolated per UID", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 2000);

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("privacyLogs")
      .doc("log_1")
      .set({
        userId: ALICE_UID,
        eventType: "PRIVACY_UPDATED",
        summary: "Pengaturan penyamaran OTP diperbarui.",
        createdAt: now,
      })
  );

  // Cannot mutate audit log
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("privacyLogs")
      .doc("log_1")
      .update({ summary: "Diubah" })
  );

  // Bob cannot read
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("privacyLogs").get()
  );

  // Owner can clear own log
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("privacyLogs")
      .doc("log_1")
      .delete()
  );
});

test("Server-only collections (numberRegistry, webhookEvents, rateLimits) reject all client reads and writes", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const now = new Date(Date.now() - 2000);

  // Clients cannot read or spoof registry ownership
  await assertFails(aliceDb.collection("numberRegistry").doc("idn_abc").get());
  await assertFails(aliceDb.collection("numberRegistry").get());
  await assertFails(
    aliceDb.collection("numberRegistry").doc("idn_abc").set({
      userId: ALICE_UID,
      virtualNumberId: "num_1",
      e164Number: "+6281200000000",
      status: "ACTIVE",
    })
  );

  // Clients cannot read or spoof webhook deduplication events
  await assertFails(aliceDb.collection("webhookEvents").doc("evt_abc").get());
  await assertFails(
    aliceDb.collection("webhookEvents").doc("evt_abc").set({
      providerKey: "none_configured",
      providerMessageId: "m1",
      messageDocId: "msg_1",
      processedAt: now,
    })
  );

  // Clients cannot read or reset rate limits
  await assertFails(
    aliceDb.collection("rateLimits").doc(`number_req_${ALICE_UID}`).get()
  );
  await assertFails(
    aliceDb.collection("rateLimits").doc(`number_req_${ALICE_UID}`).delete()
  );

  // Unauthenticated access also denied
  await assertFails(unauthDb.collection("numberRegistry").doc("idn_abc").get());
  await assertFails(unauthDb.collection("webhookEvents").doc("evt_abc").get());
  await assertFails(
    unauthDb.collection("rateLimits").doc(`number_req_${ALICE_UID}`).get()
  );
});

test("Clients cannot self-set request status to PROCESSING or PROVIDER_NOT_CONFIGURED", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = new Date(Date.now() - 2000);

  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_proc")
      .set({
        userId: ALICE_UID,
        countryCode: "+62",
        preferredType: "PERMANENT_FREE",
        purpose: "Bypass processing lock",
        providerKey: "none_configured",
        status: "PROCESSING",
        createdAt: now,
        updatedAt: now,
      })
  );

  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("numberRequests")
      .doc("req_pnc")
      .set({
        userId: ALICE_UID,
        countryCode: "+62",
        preferredType: "PERMANENT_FREE",
        purpose: "Bypass provider status",
        providerKey: "none_configured",
        status: "PROVIDER_NOT_CONFIGURED",
        createdAt: now,
        updatedAt: now,
      })
  );
});
