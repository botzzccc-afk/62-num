import type { VerifiedFirebaseUser } from "./types";
import { isPlainObject, isSafeHttpUrl, isValidDocId } from "./validation";

export const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

export interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface JwksResponse {
  keys: JwkKey[];
}

export interface FirebaseAuthVerifierOptions {
  jwksUrl?: string;
  fetcher?: typeof fetch;
  nowSec?: () => number;
}

interface JwksCacheEntry {
  keys: Map<string, JwkKey>;
  expiresAtMs: number;
}

export class AuthError extends Error {
  constructor(
    readonly code: "MISSING_TOKEN" | "INVALID_TOKEN" | "EXPIRED_TOKEN" | "KEY_UNAVAILABLE",
    message: string
  ) {
    super(message);
    this.name = "AuthError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9\-_]+$/.test(segment)) {
    throw new AuthError("INVALID_TOKEN", "Format encoding token tidak valid.");
  }
  const padded = segment + "=".repeat((4 - (segment.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new AuthError("INVALID_TOKEN", "Segment base64url token tidak valid.");
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseJsonSegment(segment: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(decodeBase64Url(segment)));
    if (!isPlainObject(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new AuthError("INVALID_TOKEN", "Header atau payload token tidak valid.");
  }
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age\s*=\s*(\d+)/i);
  if (!match?.[1]) return 3600;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 60;
  return Math.min(parsed, 86400);
}

/**
 * Verifier Firebase ID Token murni berbasis Web Crypto (RS256)
 * tanpa memerlukan Firebase Admin SDK maupun service account key.
 * Cocok untuk Cloudflare Workers Free tier.
 */
export class FirebaseIdTokenVerifier {
  private readonly jwksUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly nowSecFn: () => number;
  private cache: JwksCacheEntry | null = null;

  constructor(options: FirebaseAuthVerifierOptions = {}) {
    this.jwksUrl = options.jwksUrl ?? FIREBASE_JWKS_URL;
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.nowSecFn = options.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }

  private async getPublicJwk(kid: string, forceRefresh = false): Promise<JwkKey> {
    const nowMs = this.nowSecFn() * 1000;
    if (!forceRefresh && this.cache && this.cache.expiresAtMs > nowMs) {
      const hit = this.cache.keys.get(kid);
      if (hit) return hit;
    }

    let response: Response;
    try {
      response = await this.fetcher(this.jwksUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
    } catch {
      throw new AuthError(
        "KEY_UNAVAILABLE",
        "Tidak dapat mengambil kunci publik Firebase untuk verifikasi token."
      );
    }

    if (!response.ok) {
      throw new AuthError(
        "KEY_UNAVAILABLE",
        "Gagal mengunduh kunci publik Firebase JWKS."
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AuthError("KEY_UNAVAILABLE", "Respons JWKS Firebase tidak valid.");
    }

    if (!isPlainObject(body) || !Array.isArray(body.keys)) {
      throw new AuthError("KEY_UNAVAILABLE", "Struktur JWKS Firebase tidak valid.");
    }

    const keysMap = new Map<string, JwkKey>();
    for (const rawKey of body.keys) {
      if (
        isPlainObject(rawKey) &&
        typeof rawKey.kid === "string" &&
        rawKey.kid.length > 0 &&
        rawKey.kty === "RSA"
      ) {
        keysMap.set(rawKey.kid, rawKey as unknown as JwkKey);
      }
    }

    const maxAgeSec = parseMaxAgeSeconds(response.headers.get("cache-control"));
    this.cache = {
      keys: keysMap,
      expiresAtMs: nowMs + maxAgeSec * 1000,
    };

    const resolved = keysMap.get(kid);
    if (!resolved) {
      throw new AuthError(
        "INVALID_TOKEN",
        "Kunci tanda tangan token tidak dikenal oleh Firebase."
      );
    }
    return resolved;
  }

  async verifyBearerHeader(
    authHeader: string | null,
    expectedProjectId: string
  ): Promise<VerifiedFirebaseUser> {
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AuthError(
        "MISSING_TOKEN",
        "Header Authorization: Bearer <Firebase ID Token> wajib disertakan."
      );
    }
    const token = authHeader.slice("Bearer ".length).trim();
    if (!token || token.length > 8192) {
      throw new AuthError("MISSING_TOKEN", "Firebase ID Token kosong atau terlalu panjang.");
    }
    return this.verifyIdToken(token, expectedProjectId);
  }

  async verifyIdToken(
    idToken: string,
    expectedProjectId: string
  ): Promise<VerifiedFirebaseUser> {
    const projectId = expectedProjectId.trim();
    if (!projectId) {
      throw new AuthError("KEY_UNAVAILABLE", "FIREBASE_PROJECT_ID belum dikonfigurasi di Worker.");
    }

    const parts = idToken.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new AuthError("INVALID_TOKEN", "Format Firebase ID Token harus JWT 3 bagian.");
    }

    const [headerB64, payloadB64, signatureB64] = parts;
    const header = parseJsonSegment(headerB64);

    // Tolak algoritma selain RS256 (mencegah alg=none & serangan key confusion).
    if (header.alg !== "RS256") {
      throw new AuthError("INVALID_TOKEN", "Algoritma token tidak diizinkan (wajib RS256).");
    }
    const kid = typeof header.kid === "string" ? header.kid.trim() : "";
    if (!kid || kid.length > 256) {
      throw new AuthError("INVALID_TOKEN", "Header kid pada token tidak valid.");
    }

    const payload = parseJsonSegment(payloadB64);
    const nowSec = this.nowSecFn();
    const expectedIssuer = `https://securetoken.google.com/${projectId}`;

    if (payload.iss !== expectedIssuer) {
      throw new AuthError("INVALID_TOKEN", "Issuer (iss) token tidak sesuai dengan proyek Firebase.");
    }
    if (payload.aud !== projectId) {
      throw new AuthError("INVALID_TOKEN", "Audience (aud) token tidak sesuai dengan proyek Firebase.");
    }

    const exp = payload.exp;
    if (typeof exp !== "number" || !Number.isFinite(exp)) {
      throw new AuthError("INVALID_TOKEN", "Klaim kedaluwarsa (exp) token tidak valid.");
    }
    if (exp <= nowSec) {
      throw new AuthError("EXPIRED_TOKEN", "Firebase ID Token sudah kedaluwarsa. Silakan perbarui sesi.");
    }

    const iat = payload.iat;
    if (typeof iat !== "number" || !Number.isFinite(iat) || iat > nowSec + 60) {
      throw new AuthError("INVALID_TOKEN", "Klaim waktu penerbitan (iat) token tidak valid.");
    }

    if (payload.auth_time !== undefined) {
      const authTime = payload.auth_time;
      if (
        typeof authTime !== "number" ||
        !Number.isFinite(authTime) ||
        authTime > nowSec + 60
      ) {
        throw new AuthError("INVALID_TOKEN", "Klaim auth_time pada token tidak valid.");
      }
    }

    const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
    if (!isValidDocId(sub)) {
      throw new AuthError("INVALID_TOKEN", "Klaim sub (UID) pada token tidak valid atau kosong.");
    }

    const signatureBytes = decodeBase64Url(signatureB64);
    const signingInput = textEncoder.encode(`${headerB64}.${payloadB64}`);

    // Ambil JWK; jika kid belum ada di cache, refresh sekali untuk mendukung rotasi kunci Google.
    let jwk: JwkKey;
    try {
      jwk = await this.getPublicJwk(kid, false);
    } catch (err) {
      if (err instanceof AuthError && err.code === "INVALID_TOKEN") {
        jwk = await this.getPublicJwk(kid, true);
      } else {
        throw err;
      }
    }

    let cryptoKey: CryptoKey;
    try {
      cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        {
          name: "RSASSA-PKCS1-v1_5",
          hash: "SHA-256",
        },
        false,
        ["verify"]
      );
    } catch {
      throw new AuthError("INVALID_TOKEN", "Kunci publik Firebase tidak valid untuk RS256.");
    }

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes,
      signingInput
    );
    if (!verified) {
      throw new AuthError("INVALID_TOKEN", "Tanda tangan kriptografis Firebase ID Token tidak valid.");
    }

    return {
      uid: sub,
      email: typeof payload.email === "string" ? payload.email.trim().slice(0, 150) : "",
      name: typeof payload.name === "string" ? payload.name.trim().slice(0, 100) : "",
      picture: isSafeHttpUrl(typeof payload.picture === "string" ? payload.picture : null),
      emailVerified: payload.email_verified === true,
    };
  }
}
