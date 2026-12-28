import { API } from "../config";

export const PKCE_VERIFIER_STORAGE_KEY = "gco_pkce_verifier";
export const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;

function base64UrlEncodeBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function generateCodeVerifier(cryptoObj = window.crypto) {
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("Secure random number generation is unavailable in this browser.");
  }
  const bytes = new Uint8Array(32);
  cryptoObj.getRandomValues(bytes);
  const verifier = base64UrlEncodeBytes(bytes);
  if (!BASE64URL_43.test(verifier)) {
    throw new Error("Failed to generate a valid PKCE verifier.");
  }
  return verifier;
}

export async function computeCodeChallenge(verifier, cryptoObj = window.crypto) {
  if (!BASE64URL_43.test(verifier || "")) {
    throw new Error("Invalid PKCE verifier.");
  }
  if (!cryptoObj || !cryptoObj.subtle || typeof cryptoObj.subtle.digest !== "function") {
    throw new Error("Web Crypto SHA-256 is unavailable. Use HTTPS or localhost to sign in with Google.");
  }
  const data = new TextEncoder().encode(verifier);
  const digest = await cryptoObj.subtle.digest("SHA-256", data);
  return base64UrlEncodeBytes(new Uint8Array(digest));
}

export async function prepareGoogleAuthRedirect(apiBase = API, storage = window.sessionStorage, cryptoObj = window.crypto) {
  const verifier = generateCodeVerifier(cryptoObj);
  const challenge = await computeCodeChallenge(verifier, cryptoObj);
  if (!storage || typeof storage.setItem !== "function") {
    throw new Error("Session storage is unavailable; cannot start Google sign-in securely.");
  }
  storage.setItem(PKCE_VERIFIER_STORAGE_KEY, verifier);
  if (storage.getItem(PKCE_VERIFIER_STORAGE_KEY) !== verifier) {
    storage.removeItem(PKCE_VERIFIER_STORAGE_KEY);
    throw new Error("Could not store PKCE verifier in session storage.");
  }
  return `${apiBase}/auth/google?challenge=${encodeURIComponent(challenge)}`;
}

export async function startGoogleOAuth(apiBase = API) {
  const url = await prepareGoogleAuthRedirect(apiBase);
  window.location.assign(url);
}
