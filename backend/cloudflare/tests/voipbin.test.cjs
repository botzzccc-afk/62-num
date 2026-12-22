const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  VoipbinVirtualProviderAdapter,
  DEFAULT_VOIPBIN_BASE_URL,
  VOIPBIN_PROVIDER_KEY,
} = require("../dist-test/voipbinAdapter.js");
const {
  isEligibleForFreeExternalSmsReplacement,
} = require("../dist-test/adapters.js");

test("VoIPBIN capabilities honestly mark +899 as NOT eligible for cellular/PSTN SMS or auto-replacement", () => {
  const adapter = new VoipbinVirtualProviderAdapter({ configured: true });
  const caps = adapter.capabilities;

  assert.equal(caps.key, VOIPBIN_PROVIDER_KEY);
  assert.equal(caps.supportsIndonesiaE164, false);
  assert.equal(caps.supportsVirtualVoipbin, true);
  assert.equal(caps.numberPrefix, "+899");
  assert.equal(caps.canAllocateDedicated, true);
  assert.equal(caps.supportsInboundSms, false);
  assert.equal(caps.supportsExternalSms, false);
  assert.equal(caps.supportsInboundSmsWebhook, false);
  assert.equal(caps.costModel, "FREE");
  assert.equal(caps.supportsNumberRelease, true);
  assert.equal(caps.webhookSignatureSupported, false);
  assert.equal(caps.whatsappOfficialProofAvailable, false);

  const evalRes = isEligibleForFreeExternalSmsReplacement(caps);
  assert.equal(evalRes.eligible, false);
});

test("VoIPBIN provisioning sends Cookie header (no URL secret), skips excluded numbers, retries conflicts, and returns non-SMS metadata", async () => {
  const calls = [];
  const adapter = new VoipbinVirtualProviderAdapter({
    configured: true,
    fetcher: async (url, init) => {
      calls.push({ url, init });
      if (init.method === "GET") {
        return new Response(
          JSON.stringify({
            result: [
              { number: "+89910000001" },
              { number: "+89910000002" },
              { number: "+89910000003" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (init.method === "POST") {
        const body = JSON.parse(init.body);
        if (body.number === "+89910000002") {
          return new Response(JSON.stringify({ message: "number already in use" }), {
            status: 409,
          });
        }
        return new Response(
          JSON.stringify({
            id: "11111111-2222-3333-4444-555555555555",
            number: body.number,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    },
  });

  const outcome = await adapter.provisionIndonesianNumber({
    userId: "uid_alice",
    requestId: "req_vb_1",
    preferredType: "PERMANENT_FREE",
    purpose: "Uji VoIPBIN",
    apiKey: "",
    apiSecret: "",
    voipbinAccessKey: "secret_vb_key_should_not_be_in_url",
    excludedNumbers: new Set(["+89910000001"]),
  });

  assert.equal(outcome.allocated, true);
  assert.equal(outcome.e164Number, "+89910000003");
  assert.equal(outcome.inboundSmsSupported, false);
  assert.equal(outcome.pstnSmsCapable, false);
  assert.equal(outcome.costModel, "FREE");
  assert.equal(outcome.whatsappOfficialEvidenceVerified, false);
  assert.equal(outcome.whatsappSupportStatusOverride, "NOT_SUPPORTED");

  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.url.includes("secret_vb_key_should_not_be_in_url"), false);
    assert.equal(c.init.headers.Cookie, "accesskey=secret_vb_key_should_not_be_in_url");
    assert.equal(c.init.redirect, "manual");
  }
});

test("VoIPBIN reports quotaExhausted/retryable on 402 and 429, non-retryable on 401, and supports releaseNumber()", async () => {
  for (const status of [401, 402, 429]) {
    const adapter = new VoipbinVirtualProviderAdapter({
      configured: true,
      fetcher: async () => new Response("{}", { status }),
    });
    const out = await adapter.provisionIndonesianNumber({
      userId: "uid_alice",
      requestId: `req_vb_${status}`,
      preferredType: "PERMANENT_FREE",
      purpose: "Test status",
      apiKey: "",
      apiSecret: "",
      voipbinAccessKey: "vb_key",
    });
    assert.equal(out.allocated, false);
    assert.equal(out.status, "UNAVAILABLE");
    if (status === 401) {
      assert.equal(out.quotaExhausted, false);
      assert.equal(out.retryable, false);
    } else {
      assert.equal(out.quotaExhausted, true);
      assert.equal(out.retryable, true);
    }
  }

  let deleteCall = null;
  const relAdapter = new VoipbinVirtualProviderAdapter({
    configured: true,
    fetcher: async (url, init) => {
      deleteCall = { url, init };
      return new Response(null, { status: 204 });
    },
  });
  const rel = await relAdapter.releaseNumber({
    userId: "uid_alice",
    e164Number: "+89910000003",
    providerReferenceId: "11111111-2222-3333-4444-555555555555",
    apiKey: "",
    apiSecret: "",
    voipbinAccessKey: "vb_key",
  });
  assert.equal(rel.released, true);
  assert.equal(
    deleteCall.url,
    `${DEFAULT_VOIPBIN_BASE_URL}/numbers/11111111-2222-3333-4444-555555555555`
  );
  assert.equal(deleteCall.init.method, "DELETE");
  assert.equal(deleteCall.init.headers.Cookie, "accesskey=vb_key");
});
