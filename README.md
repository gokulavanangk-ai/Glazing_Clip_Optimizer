# Glazing Clip Optimizer

A full-stack web application that generates cutting plans for glazing clips (stock rods/bars).
Given site measurements in inches and 1/16" fractions, stock length, saw kerf, end-trim allowance,
and minimum reusable offcut, it packs pieces onto bars with exact rational arithmetic, enforces
per-bar material conservation, and states explicitly whether optimality is proven.

---

## Overview

Curtain-wall and glazing fabrication starts with stock glazing clips of fixed length. Every job
groups many site-specific piece lengths onto individual bars. Poor grouping and ignored saw kerf
produce avoidable offcuts and inaccurate cut sheets.

**Glazing Clip Optimizer** computes piece groupings using exact rational arithmetic (no floating-point
rounding of tape fractions), a physical cut-sequence kerf model, and a hybrid exact/heuristic solver
that never claims unproven global optimality. Plans can be previewed without saving, saved to history,
and opened as a colour-coded, print-ready blueprint with explicit trim, kerf, piece, and offcut segments.

**Key capabilities**

- Exact rational inch measurements (strings like `"12 1/16"`, `"48+3/8"`, `"3/32"`, `"0.125"`, or UI `wholeInches` + `fractionSixteenths`).
- Physical kerf/end-trim model with conservation: `pieces + applied kerf + end trim + offcut = stock` on every bar.
- Honest solver provenance (`Proven optimal`, `Minimum stock bar count proven…`, or `Heuristic plan…`).
- Two-step planning: **Preview Plan** (does not write to the database) and **Calculate & Save**.
- Blueprint with trim/kerf hatch patterns, offcut vs scrap colouring, conservation summaries, and print CSS.
- JWT authentication (email/password and Google OAuth with PKCE + one-time code exchange) and server-side logout revocation.

---

## Cutting & Optimality Model (Summary)

- `usable = stockLength - endTrim` (`0 <= endTrim < stockLength`, `kerf >= 0`). `endTrim` is the total per-bar allowance **including** trim-cut kerf — it is subtracted once per bar and never added again to kerf.
- A bar with `k` pieces summing to `sumP` must satisfy `sumP + (k - 1) * kerf <= usable`. Let `tail = usable - sumP - (k - 1) * kerf`:
  - `tail === 0` (exact fit): `k - 1` cuts, `appliedKerf = (k - 1) * kerf`, `offcut = 0`.
  - `tail >= kerf`: `k` cuts (final separation cut from offcut), `appliedKerf = k * kerf`, `offcut = tail - kerf`.
  - `0 < tail < kerf` (near-exact narrow tail): excluded by default. If enabled per job, the final cut consumes the narrow remainder (`appliedKerf = (k - 1) * kerf + tail`), `offcut = 0`. Enable only if the workshop can position the saw beyond the stock end while preserving the required piece length.
- Offcut is **reusable** iff `minReusableOffcut > 0 && offcut >= minReusableOffcut`, otherwise **scrap**.
- `totalLoss = totalKerf + barCount * endTrim + totalScrap`; `wastePercentage` is loss % of total bar stock, while `offcutPercentage` is total offcut %.
- Lexicographic objective: `(min barCount, min totalScrap, min totalKerf, max reusableCount)`.
  The priority order preserves the existing product convention; a lower-priority improvement never replaces a better higher-priority result. Large repeated-length jobs also use a bounded aggregated-pattern search and independently calculated integer-weight lower bound. The reported bar gap is the best known bar count minus the proven lower bound; the percentage uses the best known count as its denominator. A bar-count proof does not prove the other objectives. Pattern enumeration is limited to 8 lengths, 12,000 patterns and 80,000 visits; search defaults to 50,000 nodes and 250 ms, and falls back to valid heuristics when limited. Work is synchronous and these limits are not hard real-time guarantees.
  - `provenScope: "full_lexicographic"` (`isOptimal: true`): exact branch-and-bound finished within budgets (default `pieces <= 12`, `nodeLimit` 300,000, `timeLimitMs` 1200) and proved the full lexicographic tuple.
  - `provenScope: "bar_count_only"` (`isOptimal: false`, `barCountProven: true`): bar count equals the proven volume lower bound, but offcut/reusable distribution is heuristic.
  - `provenScope: "heuristic"` (`isOptimal: false`, `barCountProven: false`): best available feasible result from FFD, BFD, subset-sum DP, and partial B&B when applicable; global optimality is not proven. Heuristics can also fail to find a feasible packing.

---

## Authentication Summary

- **Email/password**: `POST /auth/register` and `POST /auth/login` return `{ token, user }` (`publicUser`: `id`, `name`, `email`, `role`, `avatar`). Passwords are bcrypt-hashed (cost 10; 6–72 chars).
- **JWT**: `7d` expiry, payload `{ userId, name, email, role, tokenVersion }`, stored by the SPA in `localStorage` (`gco_token`, `gco_user`) and sent as `Authorization: Bearer <jwt>`. `authMiddleware` verifies the signature/expiry **and** checks the user's current `role` and `tokenVersion` in MongoDB on each protected request.
- **Google OAuth (PKCE + session-bound state + one-time code)**:
  1. Login/Signup **Continue with Google** button generates a 43-char base64url verifier via Web Crypto, stores it in `sessionStorage` (`gco_pkce_verifier`), computes `challenge = base64url(SHA256(verifier))`, and navigates the browser to `${API}/auth/google?challenge=...`.
  2. Server sets an `HttpOnly`, `SameSite=Lax` (`Secure` in production) cookie `gco_oauth_state` and stores SHA-256 state hash + client `codeChallenge` + server Google PKCE verifier in `oauth_states` (10-minute TTL, single-use). Google flow itself also uses S256 PKCE.
  3. `GET /auth/google/callback` verifies the state cookie matches `state`, atomically consumes the `oauth_states` record, exchanges Google's code (with server PKCE `code_verifier`), finds/links/creates the user, and redirects to `${CLIENT_URL}/oauth-success?code=<random-43-char-one-time-code>` — **never a JWT in the URL**.
  4. `OAuthSuccess` immediately removes the verifier from `sessionStorage`, strips `?code=` from the address bar with `history.replaceState`, and POSTs `{ code, codeVerifier }` to `/auth/oauth/exchange`. The server verifies `base64url(SHA256(codeVerifier)) === record.codeChallenge` and consumes the code atomically (60-second TTL, single-use). Only then does the SPA call `login(token, user)`.
  5. Any OAuth failure redirects to `${CLIENT_URL}/login?error=google_auth_failed`. Direct `GET /auth/google` without a valid `challenge` returns `400` JSON.

  **Breaking change:** plain links/bookmarks to `<API>/auth/google` without `?challenge=...` no longer work; use the UI button.

- **Logout**: `POST /auth/logout` (Bearer) increments `users.tokenVersion` by 1, revoking **all** existing JWTs for that user (legacy JWTs without `tokenVersion` are treated as `0`). The SPA clears local storage synchronously and fires a best-effort revocation request.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19 (Create React App / react-scripts 5), React Router 7, custom CSS design system (no external CDN CSS/JS/fonts) |
| Backend | Node.js (Node 22+ recommended for built-in test runner/fetch; developed on Node 26), Express 5 |
| Solver | Pure Node modules in `backend/lib/units.js` and `backend/lib/optimizer.js` (exact rational + BigInt-checked scaling) |
| Database | MongoDB via native `mongodb` driver v7 (`glassing_optimizer` DB) |
| Authentication | `jsonwebtoken`, `bcryptjs`, `passport` + `passport-google-oauth20` (`pkce: true`, custom state store) |
| Security | `helmet`, `cors` (allow-list, `credentials: false`), `express-rate-limit` |

---

## Project Structure

```text
glassing_clip_optimizer/
├── backend/
│   ├── server.js                 Express app (`createApp`), `startServer`, default Express export
│   ├── lib/
│   │   ├── units.js              Exact rational parsing/formatting, BigInt overflow guards
│   │   └── optimizer.js          Model A kerf math, FFD/BFD/DP, exact branch-and-bound, provenance
│   ├── test/                     node:test unit + integration tests, solver oracle, InMemoryDb fake
│   ├── render.yaml               Render Blueprint (IaC)
│   ├── vercel.json               Optional Vercel serverless config for backend
│   └── .env.example              Backend environment template
├── frontend/
│   ├── src/
│   │   ├── config.js             `API` from `REACT_APP_API_URL` (default `http://localhost:5000`)
│   │   ├── utils/pkce.js         Browser Web Crypto PKCE verifier/challenge helpers
│   │   ├── utils/units.js        Display formatting + blueprint segment builder
│   │   ├── context/AuthContext.js
│   │   └── pages/ (OAuthSuccess, Login, Signup, Blueprint, Admin, Profile, …)
│   └── public/                   Static shell (no external CDN scripts/styles/fonts)
├── scripts/
│   └── smoke-e2e.js              Headless Chrome smoke verification (local-only network)
├── README.md
└── DEPLOY.md                     Render / Vercel / Atlas / Google Cloud deployment guide
```

> `backend/server.js` imports `./lib/units` and `./lib/optimizer` — keep the `backend/lib/` directory alongside `server.js` in any custom build/package step.

---

## Installation

```bash
git clone <repository-url>
cd glassing_clip_optimizer

cd backend
npm install

cd ../frontend
npm install
```

---

## Environment Variables

Backend (`backend/.env` — gitignored, copy from `backend/.env.example`):

| Variable | Purpose |
| --- | --- |
| `MONGO_URL` | MongoDB connection string (database `glassing_optimizer` is selected by code unless a DB name is passed) |
| `JWT_SECRET` | HS256 secret for signing JWTs |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Optional Google OAuth web client credentials; Google sign-in is disabled without the full configuration |
| `GOOGLE_CALLBACK_URL` | Backend callback registered in Google Console (`http://localhost:5000/auth/google/callback` locally; `https://<backend>/auth/google/callback` in prod) |
| `CLIENT_URL` | SPA origin for CORS and post-callback redirects; required in `NODE_ENV=production` |
| `PORT` | HTTP listen port for `startServer` (default `5000`; Render injects it) |
| `NODE_ENV` | `production` enables `Secure` on the OAuth state cookie and enforces `CLIENT_URL` presence in `startServer` |

`npm start` / `node server.js` fails fast (`FATAL ERROR: Missing required environment variables: …`, exit 1) when `startServer` lacks required variables. Importing `server.js` (Vercel default export or tests using `createApp({ db, ... })`) never connects to MongoDB at require time and connects lazily on first DB use.

Frontend (`frontend/.env` or frontend host environment):

| Variable | Purpose |
| --- | --- |
| `REACT_APP_API_URL` | API origin (e.g., `http://localhost:5000` or `https://<backend>.onrender.com`), **no** `/api` suffix, no trailing slash needed. Baked into the bundle at build time; defaults to `http://localhost:5000` when unset. |

---

## Run Locally

Backend (`http://localhost:5000`):

```bash
cd backend
npm start
```

Frontend (`http://localhost:3000`):

```bash
cd frontend
npm start
```

---

## Testing & Verification

```bash
# Backend unit + integration + solver oracle tests (node:test + supertest, in-memory DB fake)
cd backend
npm test

# Frontend unit/component tests (CRA Jest + React Testing Library)
cd ../frontend
CI=true npm test -- --watchAll=false
# On Windows PowerShell:
# $env:CI="true"; npm test -- --watchAll=false

# Production build check
npm run build

# Headless Chrome end-to-end smoke (local fake Google, network isolated to localhost)
# Requires `npm run build` first and port 5000 free; run from repository root with Node 22+:
cd ..
node scripts/smoke-e2e.js
```

Verified status in this repository: backend **45 tests passed** (`node --test test/`), frontend **3 suites / 36 tests passed**, `npm run build` **compiled successfully**, and **all 11 browser smoke groups passed** (including full PKCE OAuth round trip, replay rejection, logout revocation, blueprint width conservation, and print media checks with **0 external network requests**).

---

## Deployment

| Layer | Provider (documented default) |
| --- | --- |
| Frontend | Vercel (static CRA build, Root Directory `frontend`, SPA fallback for client routes) |
| Backend | Render (`node backend/server.js`, health check `/health`) — or Vercel via `backend/vercel.json` |
| Database | MongoDB Atlas |
| OAuth | Google Cloud Console OAuth Web Client with PKCE callback at backend `/auth/google/callback` |

See [`DEPLOY.md`](DEPLOY.md) for full steps, environment tables, CORS/cookie rules, and migration notes.

---

## Workflow

1. Sign in (email/password or **Continue with Google**).
2. Enter site name, stock length (inches/fractions), kerf, end trim, minimum reusable offcut, and rows of `whole inches + sixteenths + quantity`.
3. Click **Preview Plan** to inspect a plan without saving, or **Calculate & Save** to persist it.
4. Review conservation totals, offcut/reusable/scrap split, loss %, and the solver provenance badge.
5. Open **Blueprint** to inspect segment-level trim/kerf/piece/offcut bars and print.
6. Use History search to find saved plans; admins manage users, roles, projects, and aggregate stats in Admin.

---

## Known Limitations / Future Improvements

- Refresh-token rotation is not implemented; access JWTs last 7 days with no automatic refresh on expiry.
- `AuthContext` restores cached `localStorage` session on page load without immediately calling `/auth/me`; server revocation (`tokenVersion`) takes effect on API calls (401). There is no global axios 401 interceptor yet.
- Logout revocation is per-user (`tokenVersion`), so logging out revokes sessions on all devices, not just one browser.
- Optimization runs on the Node request thread (bounded by time/node budgets); moving large heuristic jobs to a worker thread and adding pagination for large project lists are future improvements.
- CSV/PDF export is not implemented (use browser Print / Save as PDF on Blueprint).

---

## Author

**Gokulavanan** — <gokulavanangk@gmail.com>
