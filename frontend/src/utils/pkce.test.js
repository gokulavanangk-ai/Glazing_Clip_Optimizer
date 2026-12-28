import {
  PKCE_VERIFIER_STORAGE_KEY,
  BASE64URL_43,
  generateCodeVerifier,
  computeCodeChallenge,
  prepareGoogleAuthRedirect,
} from "./pkce";

const nodeWebcrypto = require("crypto").webcrypto;

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe("PKCE utilities", () => {
  test("generateCodeVerifier produces distinct 43-char base64url verifiers", () => {
    const a = generateCodeVerifier(nodeWebcrypto);
    const b = generateCodeVerifier(nodeWebcrypto);
    expect(a).toMatch(BASE64URL_43);
    expect(b).toMatch(BASE64URL_43);
    expect(a).not.toBe(b);
  });

  test("computeCodeChallenge matches RFC 7636 Appendix B test vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = await computeCodeChallenge(verifier, nodeWebcrypto);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(BASE64URL_43.test(challenge)).toBe(true);
  });

  test("computeCodeChallenge rejects malformed verifiers and unavailable Web Crypto", async () => {
    await expect(computeCodeChallenge("too-short", nodeWebcrypto)).rejects.toThrow();
    await expect(computeCodeChallenge("a".repeat(44), nodeWebcrypto)).rejects.toThrow();
    const v = generateCodeVerifier(nodeWebcrypto);
    await expect(computeCodeChallenge(v, {})).rejects.toThrow(/Web Crypto/);
    expect(() => generateCodeVerifier({})).toThrow(/random/i);
  });

  test("prepareGoogleAuthRedirect stores verifier in sessionStorage and returns only challenge in URL", async () => {
    const storage = makeMemoryStorage();
    const url = await prepareGoogleAuthRedirect("https://api.example.test", storage, nodeWebcrypto);
    const stored = storage.getItem(PKCE_VERIFIER_STORAGE_KEY);
    expect(stored).toMatch(BASE64URL_43);
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe("https://api.example.test/auth/google");
    expect(parsed.searchParams.get("challenge")).toBe(await computeCodeChallenge(stored, nodeWebcrypto));
    expect(url).not.toContain(stored);
  });

  test("prepareGoogleAuthRedirect fails closed when sessionStorage cannot persist verifier", async () => {
    const brokenStorage = {
      setItem: () => {},
      getItem: () => null,
      removeItem: () => {},
    };
    await expect(prepareGoogleAuthRedirect("https://api.example.test", brokenStorage, nodeWebcrypto)).rejects.toThrow();
    await expect(prepareGoogleAuthRedirect("https://api.example.test", null, nodeWebcrypto)).rejects.toThrow();
  });
});
