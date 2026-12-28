const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const { createApp } = require("../server");
const { InMemoryDb, ObjectId } = require("./helpers/inMemoryDb");

const JWT_SECRET = "integration-test-jwt-secret-key-32chars-minimum";
const CLIENT_URL = "http://localhost:3000";
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;

function b64urlSha256(v) {
  return crypto.createHash("sha256").update(v).digest("base64url");
}

function randomChallenge() {
  return crypto.randomBytes(32).toString("base64url");
}

function makeHarness(opts = {}) {
  const state = {
    now: opts.startTime || 1_760_000_000_000,
    expectedGoogleChallenge: null,
    issuedCodeChallenges: new Map(),
    profilesByToken: new Map(),
    tokenRequests: [],
    googleNetworkBlocked: true,
  };
  const db = new InMemoryDb();
  const app = createApp({
    db,
    jwtSecret: JWT_SECRET,
    googleClientId: "test-client-id.apps.googleusercontent.com",
    googleClientSecret: "test-only-dummy-secret-not-a-real-credential",
    googleCallbackUrl: "http://localhost:5000/auth/google/callback",
    clientUrl: CLIENT_URL,
    nodeEnv: opts.nodeEnv || "test",
    clock: () => state.now,
    disableRateLimit: opts.disableRateLimit !== undefined ? opts.disableRateLimit : true,
    ...(opts.oauthStateTtlMs !== undefined ? { oauthStateTtlMs: opts.oauthStateTtlMs } : {}),
    ...(opts.oauthCodeTtlMs !== undefined ? { oauthCodeTtlMs: opts.oauthCodeTtlMs } : {}),
  });

  const strategy = app.locals.googleStrategy;
  const origGetToken = strategy._oauth2.getOAuthAccessToken;
  void origGetToken;
  strategy._oauth2.getOAuthAccessToken = function stubGetOAuthAccessToken(code, params, cb) {
    state.tokenRequests.push({ code, verifierLength: typeof params.code_verifier === "string" ? params.code_verifier.length : null });
    const verifier = params && params.code_verifier;
    const computedChallenge = typeof verifier === "string" ? b64urlSha256(verifier) : null;
    const expectedChallenge = state.expectedGoogleChallenge || state.issuedCodeChallenges.get(code);
    if (!code || !verifier || computedChallenge !== expectedChallenge) {
      // Simulates Google's real token endpoint rejecting a mismatched/missing PKCE verifier.
      const err = { message: "invalid_grant", code: 400 };
      return cb(err, null, null, null);
    }
    const token = `fake-google-token-${crypto.randomBytes(8).toString("hex")}`;
    if (typeof state.profileByCodeOrLatest === "function") {
      state.profilesByToken.set(token, state.profileByCodeOrLatest(code));
    } else if (state.activeProfile) {
      state.profilesByToken.set(token, state.activeProfile);
    }
    return cb(null, token, "fake-google-refresh-token", { expires_in: 3600 });
  };
  strategy.userProfile = function stubUserProfile(accessToken, cb) {
    const profile = state.profilesByToken.get(accessToken);
    if (!profile) return cb(new Error("Unknown simulated access token"));
    return cb(null, profile);
  };

  return {
    app,
    db,
    state,
    advanceClock(ms) {
      state.now += ms;
    },
    setGoogleProfile(profile) {
      state.activeProfile = profile;
    },
    setGoogleProfileForCode(fn) {
      state.profileByCodeOrLatest = fn;
    },
  };
}

function extractStateCookiePair(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const found = list.find((c) => c.startsWith("gco_oauth_state="));
  if (!found) return null;
  return found.split(";")[0];
}

function findRawCookieAttrs(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.find((c) => c.startsWith("gco_oauth_state=")) || "";
}

async function startFlow(harness, agent, verifier = randomChallenge()) {
  assert.ok(BASE64URL_43.test(verifier), "client PKCE verifier is 43-char base64url");
  const challenge = b64urlSha256(verifier);
  const res = await agent.get("/auth/google").query({ challenge });
  assert.strictEqual(res.status, 302, `expected 302 starting OAuth, got ${res.status}: ${JSON.stringify(res.body)}`);
  const loc = res.headers.location;
  assert.ok(loc && loc.startsWith("https://accounts.google.com/"), "redirects to accounts.google.com");
  const url = new URL(loc);
  const state = url.searchParams.get("state");
  const googleChallenge = url.searchParams.get("code_challenge");
  assert.ok(BASE64URL_43.test(state), "state is 32-byte base64url");
  assert.ok(BASE64URL_43.test(googleChallenge), "server PKCE code_challenge is 32-byte base64url");
  assert.strictEqual(url.searchParams.get("code_challenge_method"), "S256");
  const cookiePair = extractStateCookiePair(res.headers["set-cookie"]);
  assert.ok(cookiePair, "gco_oauth_state cookie set");
  assert.strictEqual(cookiePair.slice("gco_oauth_state=".length), state, "cookie value matches state");

  // Simulate Google binding authorization to this exact S256 challenge.
  return { state, cookiePair, clientVerifier: verifier, clientChallenge: challenge, googleChallenge, setCookie: res.headers["set-cookie"] };
}

function googleProfile(overrides = {}) {
  return {
    id: overrides.id || `google-sub-${crypto.randomBytes(4).toString("hex")}`,
    displayName: overrides.displayName || "Test Google User",
    emails: [{ value: overrides.email || `guser-${crypto.randomBytes(4).toString("hex")}@example.com`, verified: overrides.verified ?? true }],
    photos: [{ value: overrides.avatar || "https://lh3.googleusercontent.com/a/test-photo" }],
  };
}

async function callbackWithCode(harness, agent, flow, googleCode, profile, extraCookie) {
  if (profile) harness.setGoogleProfile(profile);
  if (googleCode !== null && flow && flow.googleChallenge) {
    harness.state.issuedCodeChallenges.set(googleCode, flow.googleChallenge);
  }
  let req = agent ? agent.get("/auth/google/callback") : request(harness.app).get("/auth/google/callback");
  if (extraCookie) req = req.set("Cookie", extraCookie);
  return req.query(googleCode !== null ? { code: googleCode, state: flow.state } : { state: flow.state });
}

async function fullGoogleLogin(harness, profile) {
  const agent = request.agent(harness.app);
  const flow = await startFlow(harness, agent);
  const cbRes = await callbackWithCode(harness, agent, flow, `gcode-${crypto.randomBytes(6).toString("hex")}`, profile);
  assert.strictEqual(cbRes.status, 302);
  assert.ok(cbRes.headers.location.startsWith(`${CLIENT_URL}/oauth-success?code=`), `unexpected redirect: ${cbRes.headers.location}`);
  const code = new URL(cbRes.headers.location).searchParams.get("code");
  assert.ok(BASE64URL_43.test(code));
  const exRes = await request(harness.app)
    .post("/auth/oauth/exchange")
    .send({ code, codeVerifier: flow.clientVerifier });
  assert.strictEqual(exRes.status, 200, `exchange failed: ${JSON.stringify(exRes.body)}`);
  return { token: exRes.body.token, user: exRes.body.user, flow, agent };
}

describe("Google OAuth session-bound state + PKCE + code exchange", () => {
  test("rejects unverified Google email and preserves existing account links", async () => {
    const h = makeHarness();
    const email = "existing@example.com";
    await h.db.collection("users").insertOne({ email, googleId: "original-google-id", role: "user" });
    for (const profile of [
      googleProfile({ email: "unverified@example.com", verified: false }),
      googleProfile({ email, id: "different-google-id", verified: true }),
    ]) {
      const agent = request.agent(h.app);
      const flow = await startFlow(h, agent);
      const res = await callbackWithCode(h, agent, flow, `code-${crypto.randomBytes(8).toString("hex")}`, profile);
      assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    }
    assert.strictEqual((await h.db.collection("users").findOne({ email })).googleId, "original-google-id");
    await fullGoogleLogin(h, googleProfile({ email, id: "original-google-id", verified: true }));
  });
  test("happy path: S256 PKCE verifier verified by Google stub, code in URL only, PKCE exchange yields JWT", async () => {
    const h = makeHarness();
    const client = request.agent(h.app);
    const verifier = randomChallenge();
    const clientChallenge = b64urlSha256(verifier);
    const f = await startFlow(h, client, verifier);
    assert.strictEqual(f.clientVerifier, verifier);
    assert.strictEqual(f.clientChallenge, clientChallenge);
    const pendingStates = h.db._raw("oauth_states");
    assert.strictEqual(pendingStates.length, 1);
    assert.strictEqual(pendingStates[0].codeChallenge, clientChallenge, "stored code challenge binds S256(clientVerifier)");

    // Cookie attributes: HttpOnly, SameSite=Lax, Path=/, no Domain, not Secure in test env.
    const rawCookie = findRawCookieAttrs(f.setCookie);
    assert.match(rawCookie, /HttpOnly/);
    assert.match(rawCookie, /SameSite=Lax/);
    assert.match(rawCookie, /Path=\//);
    assert.match(rawCookie, /Max-Age=600/);
    assert.doesNotMatch(rawCookie, /Domain=/i);
    assert.doesNotMatch(rawCookie, /Secure/i);

    // Client challenge sent to /auth/google equals base64url(SHA-256(codeVerifier)).
    assert.ok(BASE64URL_43.test(verifier) && clientChallenge.length === 43);

    const gProfile = googleProfile({ email: "happy@example.com", displayName: "Happy Tester" });
    const cbRes = await callbackWithCode(h, client, f, "google-auth-code-123", gProfile);
    assert.strictEqual(cbRes.status, 302);
    const loc = cbRes.headers.location;
    assert.ok(loc.startsWith(`${CLIENT_URL}/oauth-success?code=`));
    const parsedLoc = new URL(loc);
    assert.strictEqual([...parsedLoc.searchParams.keys()].length, 1, "only code parameter in redirect URL");
    const authCode = parsedLoc.searchParams.get("code");
    assert.ok(BASE64URL_43.test(authCode));
    assert.ok(!loc.includes(hProfileSecretProbe()), "no secret/token strings in redirect");

    // State cookie cleared on callback; server state row consumed.
    const cleared = findRawCookieAttrs(cbRes.headers["set-cookie"]);
    assert.match(cleared, /Max-Age=0/);
    assert.strictEqual(h.db._raw("oauth_states").length, 0, "oauth_states consumed");
    assert.strictEqual(h.state.tokenRequests.length, 1, "Google token endpoint called once");

    // Exchange with wrong PKCE verifier format -> 400; with different valid verifier -> 401 (code NOT consumed).
    const wrongV = await request(h.app).post("/auth/oauth/exchange").send({ code: authCode, codeVerifier: "short" });
    assert.strictEqual(wrongV.status, 400);
    const badEx = await request(h.app).post("/auth/oauth/exchange").send({ code: authCode, codeVerifier: randomChallenge() });
    assert.strictEqual(badEx.status, 401);
    assert.strictEqual(h.db._raw("oauth_codes").length, 1, "wrong verifier must not burn authorization code");

    // Legitimate holder of codeVerifier redeems -> 200.
    const ex = await request(h.app).post("/auth/oauth/exchange").send({ code: authCode, codeVerifier: verifier });
    assert.strictEqual(ex.status, 200);
    assert.strictEqual(ex.headers["cache-control"], "no-store");
    assert.strictEqual(ex.body.user.email, "happy@example.com");
    assert.strictEqual(ex.body.user.name, "Happy Tester");
    assert.strictEqual(ex.body.user.password, undefined);
    assert.ok(ex.body.token && !ex.body.token.includes("password"));

    const me = await request(h.app).get("/auth/me").set("Authorization", `Bearer ${ex.body.token}`);
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.body.email, "happy@example.com");
    assert.strictEqual(me.body.password, undefined);

    // Second redemption (replay) rejected.
    const replay = await request(h.app).post("/auth/oauth/exchange").send({ code: authCode, codeVerifier: verifier });
    assert.strictEqual(replay.status, 401);
    assert.strictEqual(h.db._raw("users").length, 1);
  });

  test("production cookie flags include Secure, HttpOnly, SameSite=Lax and remain host-only", async () => {
    const h = makeHarness({ nodeEnv: "production" });
    const res = await request(h.app).get("/auth/google").query({ challenge: randomChallenge() });
    assert.strictEqual(res.status, 302);
    const raw = findRawCookieAttrs(res.headers["set-cookie"]);
    assert.match(raw, /Secure/);
    assert.match(raw, /HttpOnly/);
    assert.match(raw, /SameSite=Lax/);
    assert.doesNotMatch(raw, /Domain=/i);
  });

  test("/auth/google rejects missing or malformed client PKCE challenge with 400 and stores nothing", async () => {
    const h = makeHarness();
    const badChallenges = [undefined, "", "short", "a".repeat(42), "a".repeat(44), "a".repeat(42) + "=", "a".repeat(42) + "+", "a".repeat(42) + "/", 12345];
    for (const ch of badChallenges) {
      let req = request(h.app).get("/auth/google");
      if (ch !== undefined) req = req.query({ challenge: ch });
      const res = await req;
      assert.strictEqual(res.status, 400, `expected 400 for ${String(ch)}`);
    }
    assert.strictEqual(h.db._raw("oauth_states").length, 0);
  });

  test("callback rejects missing state, mismatched cookie, wrong state, missing cookie and clears cookie every time", async () => {
    const h = makeHarness();
    let issuedCodes = 0;

    // 1) Missing state query parameter (state row and code must not be created).
    {
      const agent = request.agent(h.app);
      const f = await startFlow(h, agent);
      const r2 = await agent.get("/auth/google/callback").query({ code: "gcode-1" });
      assert.strictEqual(r2.status, 302);
      assert.strictEqual(r2.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.match(findRawCookieAttrs(r2.headers["set-cookie"]), /Max-Age=0/);
      assert.strictEqual(h.db._raw("oauth_codes").length, 0);
      assert.strictEqual(h.db._raw("oauth_states").length, 1, "missing state query does not burn DB state");
      void f;
    }

    // 1b) Missing code and missing error query params must fail closed, never start a fresh redirect or set cookies.
    {
      const agent = request.agent(h.app);
      await startFlow(h, agent);
      const resNoCode = await agent.get("/auth/google/callback");
      assert.strictEqual(resNoCode.status, 302);
      assert.strictEqual(resNoCode.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.match(findRawCookieAttrs(resNoCode.headers["set-cookie"]), /Max-Age=0/);
      assert.strictEqual(h.db._raw("oauth_codes").length, 0);
    }

    // 2) Missing state cookie (fresh non-agent request with valid state & code).
    {
      const agent = request.agent(h.app);
      const f = await startFlow(h, agent);
      const res = await callbackWithCode(h, null, f, "gcode-2", googleProfile());
      assert.strictEqual(res.status, 302);
      assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.strictEqual(h.db._raw("oauth_codes").length, 0);
      // Victim's own state is NOT burned by attacker request without cookie.
      assert.strictEqual(h.db._raw("oauth_states").length >= 1, true);
      const good = await callbackWithCode(h, agent, f, "gcode-2b", googleProfile({ email: "victim-still-ok@example.com" }));
      assert.ok(good.headers.location.startsWith(`${CLIENT_URL}/oauth-success?code=`));
      issuedCodes += 1;
    }

    // 3) Cookie value does not match state parameter.
    {
      const agent = request.agent(h.app);
      const f = await startFlow(h, agent);
      const fakeCookie = `gco_oauth_state=${randomChallenge()}`;
      const res = await callbackWithCode(h, null, f, "gcode-3", googleProfile(), fakeCookie);
      assert.strictEqual(res.status, 302);
      assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.strictEqual(h.db._raw("oauth_codes").length, issuedCodes);
    }

    // 4) Malformed state query param.
    {
      const res = await request(h.app).get("/auth/google/callback").query({ code: "gcode-4", state: "not-a-valid-state" });
      assert.strictEqual(res.status, 302);
      assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.match(findRawCookieAttrs(res.headers["set-cookie"]), /Max-Age=0/);
      assert.strictEqual(h.db._raw("oauth_codes").length, issuedCodes);
    }

    // 5) Google user denial (error=access_denied) clears cookie and redirects cleanly without consuming token endpoint.
    {
      const agent = request.agent(h.app);
      await startFlow(h, agent);
      const beforeTokens = h.state.tokenRequests.length;
      const res = await agent.get("/auth/google/callback").query({ error: "access_denied" });
      assert.strictEqual(res.status, 302);
      assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
      assert.match(findRawCookieAttrs(res.headers["set-cookie"]), /Max-Age=0/);
      assert.strictEqual(h.state.tokenRequests.length, beforeTokens);
    }
  });

  test("login CSRF session binding: agent B cannot complete callback with agent A's state", async () => {
    const h = makeHarness();
    const agentA = request.agent(h.app);
    const agentB = request.agent(h.app);
    const flowA = await startFlow(h, agentA);
    await startFlow(h, agentB); // B has its own gco_oauth_state cookie

    const profile = googleProfile({ email: "alice-csrf@example.com" });
    const resB = await callbackWithCode(h, agentB, flowA, "gcode-csrf", profile);
    assert.strictEqual(resB.status, 302);
    assert.strictEqual(resB.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    assert.strictEqual(h.db._raw("oauth_codes").length, 0, "no authorization code issued to wrong browser session");

    // A's flow is still intact; A completes normally.
    const resA = await callbackWithCode(h, agentA, flowA, "gcode-csrf-a", profile);
    assert.ok(resA.headers.location.startsWith(`${CLIENT_URL}/oauth-success?code=`));
  });

  test("expired state (TTL boundary) and replayed state are rejected even with original cookie supplied", async () => {
    const h = makeHarness({ oauthStateTtlMs: 10 * 60 * 1000 });
    const agent = request.agent(h.app);
    const fExpired = await startFlow(h, agent);
    h.advanceClock(10 * 60 * 1000 + 1000);
    const resExp = await callbackWithCode(h, agent, fExpired, "gcode-exp", googleProfile());
    assert.strictEqual(resExp.status, 302);
    assert.strictEqual(resExp.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    assert.strictEqual(h.db._raw("oauth_codes").length, 0);

    // Verify TTL cleanup index declared on expiresAt for oauth_states and oauth_codes.
    const stateIdx = h.db.collection("oauth_states")._indexes;
    const codeIdx = h.db.collection("oauth_codes")._indexes;
    assert.ok(stateIdx.some((i) => i.options.expireAfterSeconds === 0 && i.keys.expiresAt === 1));
    assert.ok(codeIdx.some((i) => i.options.expireAfterSeconds === 0 && i.keys.expiresAt === 1));

    // Fresh flow -> replay with original cookie bytes (bypassing cookie clearing on agent).
    const agent2 = request.agent(h.app);
    const f2 = await startFlow(h, agent2);
    const first = await callbackWithCode(h, agent2, f2, "gcode-replay", googleProfile({ email: "replay@example.com" }));
    assert.ok(first.headers.location.startsWith(`${CLIENT_URL}/oauth-success?code=`));
    assert.strictEqual(h.db._raw("oauth_codes").length, 1);

    // Replay state (not issued because store.verify returns false BEFORE token exchange).
    const second = await request(h.app)
      .get("/auth/google/callback")
      .query({ code: "gcode-replay-2", state: f2.state })
      .set("Cookie", f2.cookiePair);
    assert.strictEqual(second.status, 302);
    assert.strictEqual(second.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    assert.strictEqual(h.db._raw("oauth_codes").length, 1, "replay must not create another authorization code");

    // Concurrent callbacks with same state (both with original cookie): at most one succeeds.
    const agent3 = request.agent(h.app);
    const f3 = await startFlow(h, agent3);
    h.state.issuedCodeChallenges.set("gcode-c3", f3.googleChallenge);
    const codesBeforeRace = h.db._raw("oauth_codes").length;
    const [c1, c2] = await Promise.all([
      request(h.app).get("/auth/google/callback").query({ code: "gcode-c3", state: f3.state }).set("Cookie", f3.cookiePair),
      request(h.app).get("/auth/google/callback").query({ code: "gcode-c3", state: f3.state }).set("Cookie", f3.cookiePair),
    ]);
    const successes = [c1, c2].filter((r) => r.headers.location && r.headers.location.includes("/oauth-success?code="));
    assert.strictEqual(successes.length, 1, "atomic findOneAndDelete must allow only one concurrent callback");
    assert.strictEqual(h.db._raw("oauth_codes").length, codesBeforeRace + 1);
  });

  test("cross-browser code theft cannot redeem or burn code; expired code fails; concurrent exchange allows exactly one", async () => {
    const h = makeHarness();
    const alice = await fullGoogleLoginSetup(h);

    // Attacker browser B tries to exchange Alice's code with B's own PKCE verifier -> 401.
    const attackerVerifier = randomChallenge();
    const stealAttempt = await request(h.app).post("/auth/oauth/exchange").send({ code: alice.code, codeVerifier: attackerVerifier });
    assert.strictEqual(stealAttempt.status, 401);
    assert.strictEqual(h.db._raw("oauth_codes").length, 1);

    // Alice (holder of matching codeVerifier) still succeeds even from another agent (code+verifier possession).
    const aliceOk = await request(h.app).post("/auth/oauth/exchange").send({ code: alice.code, codeVerifier: alice.clientVerifier });
    assert.strictEqual(aliceOk.status, 200);

    // Expired code fails.
    const expiredSetup = await fullGoogleLoginSetup(h, { id: "g-exp-user", email: "exp@example.com" });
    h.advanceClock(60 * 1000 + 1500);
    const expEx = await request(h.app)
      .post("/auth/oauth/exchange")
      .send({ code: expiredSetup.code, codeVerifier: expiredSetup.clientVerifier });
    assert.strictEqual(expEx.status, 401);

    // Concurrent double exchange (Promise.all) -> exactly one 200 and one 401.
    h.advanceClock(-120 * 1000);
    const raceSetup = await fullGoogleLoginSetup(h, { id: "g-race-user", email: "race@example.com" });
    const [r1, r2] = await Promise.all([
      request(h.app).post("/auth/oauth/exchange").send({ code: raceSetup.code, codeVerifier: raceSetup.clientVerifier }),
      request(h.app).post("/auth/oauth/exchange").send({ code: raceSetup.code, codeVerifier: raceSetup.clientVerifier }),
    ]);
    assert.deepStrictEqual([r1.status, r2.status].sort(), [200, 401]);
  });

  test("OAuth callback errors do not leak codes/tokens and failed token exchange redirects to login safely", async () => {
    const h = makeHarness();
    const agent = request.agent(h.app);
    const flow = await startFlow(h, agent);
    // Deliberately corrupt expectedGoogleChallenge so simulated Google rejects PKCE at token endpoint.
    h.state.expectedGoogleChallenge = randomChallenge();
    const res = await callbackWithCode(h, agent, flow, "sensitive-google-code-xyz", googleProfile());
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    assert.ok(!res.headers.location.includes("sensitive-google-code-xyz"));
    assert.strictEqual(h.db._raw("oauth_codes").length, 0);
  });

  test("email matching does not link a local account; Google-only users cannot password login", async () => {
    const h = makeHarness();
    const reg = await request(h.app)
      .post("/auth/register")
      .send({ name: "Local Admin", email: "shared@example.com", password: "secretPass123" });
    assert.strictEqual(reg.status, 200);
    assert.strictEqual(reg.body.user.role, "admin");

    const agent = request.agent(h.app);
    const flow = await startFlow(h, agent);
    const cb = await callbackWithCode(h, agent, flow, "link-attempt", googleProfile({ id: "g-link-1", email: "shared@example.com" }));
    assert.strictEqual(cb.headers.location, `${CLIENT_URL}/login?error=google_auth_failed`);
    assert.strictEqual(h.db._raw("users").length, 1);
    const stored = h.db._raw("users")[0];
    assert.strictEqual(stored.googleId, undefined);
    assert.ok(typeof stored.password === "string" && stored.password.startsWith("$2"));

    // Local password login still works for linked account.
    const localLogin = await request(h.app).post("/auth/login").send({ email: "shared@example.com", password: "secretPass123" });
    assert.strictEqual(localLogin.status, 200);

    // Brand-new Google-only user -> role user, password null, password login rejected 401.
    const g2 = await fullGoogleLogin(h, googleProfile({ id: "g-only-2", email: "googleonly@example.com" }));
    assert.strictEqual(g2.user.role, "user");
    assert.strictEqual(h.db._raw("users").length, 2);
    const pwdLogin = await request(h.app).post("/auth/login").send({ email: "googleonly@example.com", password: "guessedPass1" });
    assert.strictEqual(pwdLogin.status, 401);
  });
});

async function fullGoogleLoginSetup(h, profileOverrides = {}) {
  const agent = request.agent(h.app);
  const verifier = randomChallenge();
  const flow = await startFlow(h, agent, verifier);
  const profile = googleProfile(profileOverrides);
  h.setGoogleProfile(profile);
  const cbRes = await callbackWithCode(h, agent, flow, `gcode-${crypto.randomBytes(5).toString("hex")}`, profile);
  assert.strictEqual(cbRes.status, 302);
  const loc = cbRes.headers.location;
  assert.ok(loc.startsWith(`${CLIENT_URL}/oauth-success?code=`), `expected oauth-success redirect, got ${loc}`);
  const code = new URL(loc).searchParams.get("code");
  return { code, clientVerifier: verifier };
}

function hProfileSecretProbe() {
  return "integration-test-jwt-secret-key-32chars-minimum";
}

describe("Token lifecycle: tokenVersion, logout revocation, legacy JWTs, admin demotion, DB fault handling", () => {
  test("register/login tokens include tokenVersion; logout revokes all tokens; legacy JWTs without tokenVersion work until expiry/logout", async () => {
    const h = makeHarness();
    const u1 = await request(h.app).post("/auth/register").send({ name: "Admin", email: "admin@example.com", password: "password123" });
    const u2 = await request(h.app).post("/auth/register").send({ name: "Bob", email: "bob@example.com", password: "password123" });
    assert.strictEqual(u1.status, 200);
    assert.strictEqual(u2.status, 200);
    assert.strictEqual(u2.body.user.role, "user");

    const decoded = jwt.decode(u2.body.token);
    assert.strictEqual(decoded.tokenVersion, 0);

    // Legacy JWT (pre-tokenVersion schema, like tokens issued before deployment) still authenticates.
    const user2Id = u2.body.user.id;
    const legacyToken = jwt.sign({ userId: user2Id, name: "Bob", email: "bob@example.com", role: "user" }, JWT_SECRET, { expiresIn: "7d" });
    const meLegacy = await request(h.app).get("/auth/me").set("Authorization", `Bearer ${legacyToken}`);
    assert.strictEqual(meLegacy.status, 200);
    assert.strictEqual(meLegacy.body.email, "bob@example.com");
    assert.strictEqual(meLegacy.body.password, undefined);

    // Logout revokes both legacy token and current token via tokenVersion increment.
    const out = await request(h.app).post("/auth/logout").set("Authorization", `Bearer ${legacyToken}`);
    assert.strictEqual(out.status, 200);
    assert.deepStrictEqual(out.body, { success: true });

    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${u2.body.token}`)).status, 401);
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${legacyToken}`)).status, 401);
    assert.strictEqual(
      (await request(h.app).post("/auth/optimize").set("Authorization", `Bearer ${u2.body.token}`).send({})).status,
      404 // route not defined — test /optimize directly below
    );
    assert.strictEqual((await request(h.app).post("/optimize").set("Authorization", `Bearer ${u2.body.token}`).send({})).status, 401);

    // Re-login mints token with incremented tokenVersion and works.
    const relogin = await request(h.app).post("/auth/login").send({ email: "bob@example.com", password: "password123" });
    assert.strictEqual(relogin.status, 200);
    assert.strictEqual(jwt.decode(relogin.body.token).tokenVersion, 1);
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${relogin.body.token}`)).status, 200);
  });

  test("admin demotion revokes admin access immediately and user deletion revokes token immediately", async () => {
    const h = makeHarness();
    const admin = await request(h.app).post("/auth/register").send({ name: "Root", email: "root@example.com", password: "password123" });
    const target = await request(h.app).post("/auth/register").send({ name: "Target", email: "target@example.com", password: "password123" });
    const adminTok = admin.body.token;
    const targetTok = target.body.token;
    const targetId = target.body.user.id;

    assert.strictEqual((await request(h.app).get("/admin/users").set("Authorization", `Bearer ${targetTok}`)).status, 403);

    await request(h.app).patch(`/admin/users/${targetId}/role`).set("Authorization", `Bearer ${adminTok}`).send({ role: "admin" });
    assert.strictEqual((await request(h.app).get("/admin/users").set("Authorization", `Bearer ${targetTok}`)).status, 200);

    // Demote: target's EXISTING JWT still carries role:"user" claim (unchanged), server reads fresh DB role anyway.
    await request(h.app).patch(`/admin/users/${targetId}/role`).set("Authorization", `Bearer ${adminTok}`).send({ role: "user" });
    assert.strictEqual((await request(h.app).get("/admin/users").set("Authorization", `Bearer ${targetTok}`)).status, 403);
    assert.strictEqual((await request(h.app).get("/admin/stats").set("Authorization", `Bearer ${targetTok}`)).status, 403);

    // Deleted user with still-valid unexpired JWT -> 401.
    await h.db.collection("users").deleteOne({ _id: new ObjectId(targetId) });
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${targetTok}`)).status, 401);
    // Old admin token after self-demotion via DB also immediately loses admin rights.
    await h.db.collection("users").updateOne({ _id: new ObjectId(admin.body.user.id) }, { $set: { role: "user" } });
    assert.strictEqual((await request(h.app).get("/admin/projects").set("Authorization", `Bearer ${adminTok}`)).status, 403);
  });

  test("invalid/expired Bearer tokens return 401; DB errors during auth lookup return 500 without leaking error details", async () => {
    const h = makeHarness();
    const reg = await request(h.app).post("/auth/register").send({ name: "A", email: "a@example.com", password: "password123" });
    const tok = reg.body.token;
    const expired = jwt.sign({ userId: reg.body.user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: -10 });
    const wrongSecret = jwt.sign({ userId: reg.body.user.id, tokenVersion: 0 }, "wrong-secret", { expiresIn: "1h" });

    assert.strictEqual((await request(h.app).get("/auth/me")).status, 401);
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", "Bearer garbage.token.value")).status, 401);
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${expired}`)).status, 401);
    assert.strictEqual((await request(h.app).get("/auth/me").set("Authorization", `Bearer ${wrongSecret}`)).status, 401);

    h.db._faultHook = (op) => (op === "findOne" ? new Error("SIMULATED_INTERNAL_DB_SECRET_FAILURE") : null);
    const res = await request(h.app).get("/auth/me").set("Authorization", `Bearer ${tok}`);
    assert.strictEqual(res.status, 500, "DB outage must not be misreported as 401 invalid token");
    assert.ok(!JSON.stringify(res.body).includes("SIMULATED_INTERNAL_DB_SECRET_FAILURE"));
    h.db._faultHook = null;
  });

  test("unique indexes exist for oauth_states/stateHash, oauth_codes/codeHash and users/email", async () => {
    const h = makeHarness();
    await request(h.app).get("/health");
    await request(h.app).post("/auth/login").send({ email: "nobody@example.com", password: "x" });
    const usersIdx = h.db.collection("users")._indexes;
    const statesIdx = h.db.collection("oauth_states")._indexes;
    const codesIdx = h.db.collection("oauth_codes")._indexes;
    assert.ok(usersIdx.some((i) => i.keys.email === 1 && i.options.unique));
    assert.ok(usersIdx.some((i) => i.keys.googleId === 1 && i.options.unique && i.options.sparse));
    assert.ok(statesIdx.some((i) => i.keys.stateHash === 1 && i.options.unique));
    assert.ok(codesIdx.some((i) => i.keys.codeHash === 1 && i.options.unique));
  });
});

describe("Rate limiting when enabled", () => {
  test("login and OAuth exchange enforce per-IP rate limits (429 after threshold)", async () => {
    const h = makeHarness({ disableRateLimit: false });
    const ip = "203.0.113.42";
    for (let i = 0; i < 20; i++) {
      const r = await request(h.app)
        .post("/auth/login")
        .set("X-Forwarded-For", ip)
        .send({ email: "ratelimit@example.com", password: "wrong-password" });
      assert.strictEqual(r.status, 401, `attempt ${i + 1} expected 401`);
    }
    const blocked = await request(h.app)
      .post("/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "ratelimit@example.com", password: "wrong-password" });
    assert.strictEqual(blocked.status, 429);

    // Another IP still allowed to make normal requests; exchange route also limited.
    const otherIp = "203.0.113.99";
    for (let i = 0; i < 20; i++) {
      const r = await request(h.app)
        .post("/auth/oauth/exchange")
        .set("X-Forwarded-For", otherIp)
        .send({ code: randomChallenge(), codeVerifier: randomChallenge() });
      assert.strictEqual(r.status, 401);
    }
    const exBlocked = await request(h.app)
      .post("/auth/oauth/exchange")
      .set("X-Forwarded-For", otherIp)
      .send({ code: randomChallenge(), codeVerifier: randomChallenge() });
    assert.strictEqual(exBlocked.status, 429);
  });
});
