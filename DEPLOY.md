# Glazing Clip Optimizer — Production Deployment Guide

Production deployment documentation for the **Glazing Clip Optimizer** full-stack application.

---

## Table of Contents

1. [Project Architecture](#1-project-architecture)
2. [Technology Stack](#2-technology-stack)
3. [Repository Layout](#3-repository-layout)
4. [Prerequisites](#4-prerequisites)
5. [MongoDB Atlas Configuration](#5-mongodb-atlas-configuration)
6. [Google OAuth Configuration](#6-google-oauth-configuration)
7. [Required Environment Variables](#7-required-environment-variables)
8. [Render Deployment (Backend)](#8-render-deployment-backend)
9. [Vercel Deployment (Frontend)](#9-vercel-deployment-frontend)
10. [CORS Configuration](#10-cors-configuration)
11. [HTTPS Requirements](#11-https-requirements)
12. [Production Environment Setup Checklist](#12-production-environment-setup-checklist)
13. [Deployment Verification Checklist](#13-deployment-verification-checklist)
14. [Security Best Practices](#14-security-best-practices)
15. [Troubleshooting Guide](#15-troubleshooting-guide)
16. [Rollback Procedure](#16-rollback-procedure)

---

## 1. Project Architecture

```
┌─────────────┐    HTTPS/CORS     ┌──────────────────┐    MongoDB Driver   ┌──────────────┐
│   Vercel    │ ────────────────► │    Render (Node) │ ─────────────────► │ MongoDB Atlas│
│  Frontend   │   JSON REST API   │  Express REST API │                     │  (MongoDB)  │
│ React 19    │                   │ backend/server.js │                     │  glassing_  │
│ SPA + JWT   │                   │  + Google OAuth   │                     │  optimizer   │
└─────────────┘                   └──────────────────┘                     └──────────────┘
        ▲                                    ▲
        │          Google OAuth 2.0 (S256 PKCE + state cookie)
        └───────────────  Google ─────────────┘
                        (OAuth consent)
```

- **Frontend** — React 19 SPA (`react-scripts build`) served over HTTPS on Vercel. Client-side routes
  include `/login`, `/signup`, `/oauth-success`, `/`, `/blueprint/:id`, `/history`, `/admin`, `/profile`.
- **Backend** — Express 5 app in `backend/server.js`, which imports `./lib/units` and `./lib/optimizer`.
  Uses native `mongodb` driver (collections directly, no Mongoose models at runtime).
- **Database** — MongoDB Atlas, database name `glassing_optimizer`. Four collections: `users`,
  `projects`, `oauth_states`, `oauth_codes`.
- **Authentication**:
  1. Email/password (`POST /auth/register`, `POST /auth/login`) with bcrypt (`cost = 10`).
  2. Google OAuth with two-layer S256 PKCE, session-bound state cookie, and a short-lived one-time code exchange.
  Both issue a JWT (`7d` expiry) signed with `JWT_SECRET`. The SPA stores the JWT in `localStorage`
  (`gco_token`) and the public user profile in `localStorage` (`gco_user`).

### Auth & route summary

| Action              | Endpoint                                      | Notes                                                                 |
| ------------------- | --------------------------------------------- | --------------------------------------------------------------------- |
| Register            | `POST /auth/register`                         | Rate-limited (20 / 15 min / IP); first user becomes `admin`            |
| Login               | `POST /auth/login`                            | Rate-limited (20 / 15 min / IP); `401` for unknown email/Google-only/wrong password |
| Current user        | `GET /auth/me`                                | Bearer JWT; returns user document without `password`                  |
| Logout              | `POST /auth/logout`                           | Bearer JWT; `$inc` `tokenVersion` by 1 → revokes all JWTs for that user |
| Google login start  | `GET /auth/google?challenge=<43-char-base64url>` | Rate-limited. **`challenge` required** (`400` JSON otherwise); sets `gco_oauth_state` cookie; 302 → Google consent |
| Google callback     | `GET /auth/google/callback`                   | Verifies state cookie + consumes `oauth_states` doc; 302 → `{CLIENT_URL}/oauth-success?code=<one-time-code>` |
| OAuth code exchange | `POST /auth/oauth/exchange`                   | Rate-limited. Body `{ code, codeVerifier }` → `{ token, user }`        |
| OAuth failure       | —                                             | 302 → `{CLIENT_URL}/login?error=google_auth_failed`                   |
| Health check        | `GET /health`                                 | Public; `200 {"status":"ok"}`                                         |
| Optimize            | `POST /optimize`                              | Bearer JWT; `previewOnly: true` does **not** insert into `projects`    |
| Projects            | `/projects...`                                | Bearer JWT (`GET /projects`, `/projects/stats`, `/projects/search?q=`, `/projects/:id`) |
| Admin               | `/admin/...`                                  | Bearer JWT **and** current DB `role === "admin"`                       |

The JWT payload is `{ userId, name, email, role, tokenVersion }`. `authMiddleware` verifies the JWT
signature/expiry **and** loads the user from MongoDB on every protected request, enforcing current
`role` and `tokenVersion` (revocation). Role demotion and account deletion take effect immediately.

---

## 2. Technology Stack

| Layer        | Technology                                  | Version notes                |
| ------------ | ------------------------------------------- | ---------------------------- |
| Frontend     | React (Create React App / react-scripts)    | React 19, react-router-dom 7, custom CSS (no Bootstrap CDN) |
| Backend      | Express                                     | Express 5                    |
| Database     | MongoDB via native driver                   | `mongodb` driver v7          |
| Auth         | `passport` + `passport-google-oauth20` (`pkce: true`), `jsonwebtoken`, `bcryptjs` | — |
| Security     | `helmet` (`hsts: false`), `cors`, `express-rate-limit` | `trust proxy` set to `1` |
| Hosting      | Vercel (frontend), Render (backend; Vercel serverless also supported via `backend/vercel.json`) | HTTPS both |
| DB hosting   | MongoDB Atlas                               | Free M0 cluster is sufficient |

---

## 3. Repository Layout

```
glassing_clip_optimizer/
├── DEPLOY.md                  # This document
├── backend/
│   ├── server.js              # Express routes + OAuth (`createApp`, `startServer`, default export)
│   ├── lib/
│   │   ├── units.js           # Exact rational parsing/formatting (required by server.js)
│   │   └── optimizer.js       # Cutting model + solver (required by server.js)
│   ├── test/                  # node:test suites + helpers/inMemoryDb.js
│   ├── package.json           # `npm start` -> `node server.js`, `npm test` -> `node --test test/`
│   ├── render.yaml            # Render Blueprint (at backend/render.yaml)
│   ├── vercel.json            # Optional Vercel serverless config for backend (`@vercel/node`)
│   └── .env.example           # Template for required env vars
├── frontend/
│   ├── src/
│   │   ├── config.js          # `API` = (REACT_APP_API_URL || "http://localhost:5000") with trailing slashes stripped
│   │   ├── utils/pkce.js      # Web Crypto PKCE verifier/challenge + sessionStorage
│   │   ├── context/AuthContext.js
│   │   └── ...                # pages (OAuthSuccess, Login, Blueprint, ...), components
│   ├── public/index.html      # Static HTML shell — NO external CDN CSS/JS/fonts
│   └── package.json           # CRA build
└── scripts/
    └── smoke-e2e.js           # Optional local headless-Chrome verification script
```

> **Important:**
> - `backend/server.js` must stay at `backend/server.js`, and it now **requires `backend/lib/units.js` and `backend/lib/optimizer.js`**. Deployment scripts, Dockerfiles, and custom packaging must include `backend/lib/` (and `backend/package.json` dependencies).
> - `render.yaml` is located at **`backend/render.yaml`** (not repo root). When creating a Render Blueprint, set the Blueprint file path to `backend/render.yaml` (or create a manual web service with Root Directory left blank and the commands below).

---

## 4. Prerequisites

- Git access to the repository (e.g., GitHub).
- Accounts for:
  - **Render** — https://render.com (or **Vercel** if hosting backend on Vercel)
  - **Vercel** — https://vercel.com
  - **MongoDB Atlas** — https://www.mongodb.com/atlas (free M0 cluster)
  - **Google Cloud Console** — https://console.cloud.google.com (OAuth credentials)
- Node.js **20+** for the server (Node **22+** recommended for local tests/smoke script), and npm locally for builds.

---

## 5. MongoDB Atlas Configuration

1. Log in to MongoDB Atlas and create a cluster (free **M0** is fine).
2. **Database Access** → create a database user with a strong password (`Read and write to any database` or scoped to `glassing_optimizer` read/write plus index creation rights).
   - The app creates indexes automatically (`createIndex`), so the DB user needs permission to create indexes on `users`, `projects`, `oauth_states`, and `oauth_codes`.
3. **Network Access** → allow your backend egress IPs (or `0.0.0.0/0` as a simple default; restrict later).
4. Copy the connection string (`mongodb+srv://...`). The backend uses database **`glassing_optimizer`** (`client.db("glassing_optimizer")` by default).
5. **Indexes & migration:**
   - On first database access (`ensureIndexes`, memoized per DB connection), the server ensures:
     - `users`: `{ email: 1 }` **unique**, `{ googleId: 1 }` **unique, sparse**
     - `projects`: `{ userId: 1 }`
     - `oauth_states`: `{ stateHash: 1 }` **unique**, `{ expiresAt: 1 }` **TTL `expireAfterSeconds: 0`**
     - `oauth_codes`: `{ codeHash: 1 }` **unique**, `{ expiresAt: 1 }` **TTL `expireAfterSeconds: 0`**
   - `oauth_states` and `oauth_codes` are new collections — MongoDB creates them automatically on first write/index creation. Existing `users` and `projects` indexes are left intact.
   - **No migration script is required**:
     - Existing `users` documents without `tokenVersion` are treated as `tokenVersion = 0` (same for legacy JWTs without `tokenVersion` in payload), so existing sessions keep working until the first logout increments `tokenVersion`.
     - Legacy `projects` documents (no `unit: "in"` or legacy foot-based fields) are preserved untouched and rendered by the UI as legacy records; corrupted legacy docs (`NaN`, missing fields) are displayed in a non-crashing "preserved data" warning state.

---

## 6. Google OAuth Configuration

OAuth uses `passport-google-oauth20` with `pkce: true`, `state: true`, and a custom state store.
Register your **backend callback URL** in Google.

### Create the OAuth Client

1. Google Cloud Console → select/create a project.
2. **APIs & Services → OAuth consent screen**:
   - User type: **External**, app name (e.g., "Glazing Clip Optimizer"), support email.
   - Add test users while in **Testing** mode; **Publish app** for general users.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Copy **Client ID** and **Client secret** into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### Authorized JavaScript Origins

Add the SPA origin(s) that initiate login (no trailing slash):

| Environment | Authorized JavaScript Origin                |
| ----------- | ------------------------------------------- |
| Production  | `https://glazing-clip-optimizer.vercel.app` |
| Local dev   | `http://localhost:3000`                     |

### Authorized Redirect URIs

Add each **backend** callback that Google can redirect to. These must **byte-identically** match
`GOOGLE_CALLBACK_URL` on the backend:

| Environment | Authorized Redirect URI                                      |
| ----------- | ------------------------------------------------------------ |
| Render prod | `https://<your-backend>.onrender.com/auth/google/callback`   |
| Vercel API  | `https://<your-backend>.vercel.app/auth/google/callback`     |
| Local dev   | `http://localhost:5000/auth/google/callback`                 |

> You do **not** register `/oauth-success` in Google Console — Google only redirects to
> `/auth/google/callback` on the API. The backend then redirects to `{CLIENT_URL}/oauth-success?code=...`.
> SPA callback `/oauth-success` must be handled by the SPA host's fallback routing (section 9).

---

## 7. Required Environment Variables

### Backend — Render (or Vercel serverless backend)

| Variable               | Required | Notes                                                                 |
| ---------------------- | -------- | --------------------------------------------------------------------- |
| `MONGO_URL`            | **Yes**  | Atlas connection string (`startServer` fails fast if missing).        |
| `JWT_SECRET`           | **Yes**  | Long random string (`startServer` fails fast).                        |
| `GOOGLE_CLIENT_ID`     | Optional | Google OAuth client ID; required to enable Google sign-in.            |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth client secret; required to enable Google sign-in.        |
| `GOOGLE_CALLBACK_URL`  | Optional | `https://<backend>/auth/google/callback`; required for Google sign-in. |
| `CLIENT_URL`           | **Yes**  | `https://glazing-clip-optimizer.vercel.app` — required when `NODE_ENV=production` in `startServer`; used for CORS **and** OAuth redirects. |
| `PORT`                 | No       | Render injects `PORT` automatically — do not hardcode.               |
| `NODE_ENV`             | Yes for secure cookie | Must be `production` in prod so `gco_oauth_state` gets the **`Secure`** attribute. Render sets this via `render.yaml`; Vercel sets it for production deployments. |

- On **Render** (`npm start` / `node backend/server.js` -> `startServer`), missing required variables cause `FATAL ERROR: Missing required environment variables: ...` and exit code 1 (intentional fail-fast).
- On **Vercel serverless** (`module.exports = defaultApp` from `createApp()`), the module is imported rather than run via `startServer`:
  - Env validation is **not** fail-fast at import; missing `MONGO_URL` surfaces as request errors (`500`), and missing Google credentials make `/auth/google` return `503` JSON.
  - Set `MONGO_URL`, `JWT_SECRET`, `CLIENT_URL`, and `NODE_ENV=production` in the Vercel project. Set all three Google OAuth variables only when enabling Google sign-in.

### Frontend — Vercel (build-time)

| Variable            | Required | Notes                                                              |
| ------------------- | -------- | ------------------------------------------------------------------ |
| `REACT_APP_API_URL` | **Yes** in prod | `https://<your-backend>.onrender.com` — **origin only, no `/api` suffix and no trailing slash**. Baked in at build time; defaults to `http://localhost:5000` if unset. |

> Changing `REACT_APP_API_URL` requires a **new frontend build/deploy** on Vercel.

### Local development (`.env` files — gitignored)

- `backend/.env` — copy from `backend/.env.example`. Set `MONGO_URL`, `JWT_SECRET`, Google credentials,
  `GOOGLE_CALLBACK_URL=http://localhost:5000/auth/google/callback`, `CLIENT_URL=http://localhost:3000`,
  `NODE_ENV=development` (or leave `NODE_ENV` unset so the cookie works over HTTP localhost).
- `frontend/.env` — `REACT_APP_API_URL=http://localhost:5000` (or omit to use the default).

---

## 8. Render Deployment (Backend)

### Option A: Blueprint (`backend/render.yaml`)

1. Render dashboard → **New → Blueprint** → select repository.
2. **Important:** the blueprint file lives at `backend/render.yaml` — set the Blueprint path to `backend/render.yaml` if Render does not find a root `render.yaml`.
3. Blueprint values:
   - Build: `npm install --prefix backend`
   - Start: `node backend/server.js`
   - Health check: `/health`
   - `NODE_ENV`: `production` (set in blueprint)
   - `JWT_SECRET`: generated by Render (`generateValue: true`)
   - `CLIENT_URL`: `https://glazing-clip-optimizer.vercel.app` (edit if your SPA URL differs)
   - `GOOGLE_CALLBACK_URL`, `MONGO_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`: `sync: false` → prompted at deploy time. Set `GOOGLE_CALLBACK_URL=https://<your-backend>.onrender.com/auth/google/callback`.
4. Click **Apply** and wait for deploy.

### Option B: Manual Web Service

1. Render → **New → Web Service** → connect repository.
2. Settings (leave **Root Directory** unset so `backend/` paths resolve):
   - **Runtime:** `Node`
   - **Build Command:** `npm install --prefix backend`
   - **Start Command:** `node backend/server.js`
   - **Health Check Path:** `/health`
3. **Environment** tab — set every variable from [section 7](#backend--render-or-vercel-serverless-backend) (`NODE_ENV=production`, do **not** set `PORT`).

> Render free tier spins down when idle (first request can take 30–60 s). Google OAuth token exchange
> happens server-to-server on callback, so an idle backend waking up during login is fine as long as
> the 10-minute state TTL has not elapsed.

---

## 9. Vercel Deployment (Frontend)

1. Import the repo in Vercel → **Add New → Project**.
2. Set **Root Directory** to `frontend`.
3. Framework preset: **Create React App** (`npm run build`, output `build`).
   - Vercel's Create React App preset configures SPA fallback rewrites automatically, so `/oauth-success`, `/blueprint/:id`, etc. serve `index.html`.
   - If you override `vercel.json` or use another static host, you **must** rewrite non-file routes to `/index.html` (200, not 301/302) — otherwise `${CLIENT_URL}/oauth-success?code=...` will 404 after Google login.
4. **Environment Variables**: `REACT_APP_API_URL = https://<your-backend>.onrender.com` (no `/api`, no trailing slash).
5. **Deploy.** Verify the deployed domain matches `CLIENT_URL` on the backend **exactly** (scheme + host, no path, no trailing slash).

### Optional: hosting the backend on Vercel instead of Render

`backend/server.js` exports the Express `app` by default and `backend/vercel.json` routes `/(.*)` to `server.js` via `@vercel/node`:
- Set Root Directory to `backend` on a separate Vercel project and set all backend env vars from section 7 (`GOOGLE_CALLBACK_URL=https://<api-vercel-project>.vercel.app/auth/google/callback`).
- Register that callback URI in Google Cloud Console as well.
- `MONGO_URL` must point to a reachable MongoDB (Atlas, not localhost).

---

## 10. CORS Configuration

Actual CORS configuration in `backend/server.js` (`createApp`):

```js
const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "https://glazing-clip-optimizer.vercel.app",
];
const allowedOrigins = Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, clientUrl].filter(Boolean)));

app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true);                       // curl / health checks / same-origin navigation
    if (allowedOrigins.includes(origin)) return cb(null, origin);
    return cb(null, false);
  },
  credentials: false,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));
```

- `CLIENT_URL` is added to the allow-list automatically. If your SPA runs on an additional origin (e.g., a preview domain or custom domain different from `CLIENT_URL`), add it to `DEFAULT_ALLOWED_ORIGINS` in `server.js` (or set `CLIENT_URL` to it if it is also your canonical SPA origin).
- **`credentials: false` is intentional and correct**: API calls use `Authorization: Bearer <jwt>`, not cross-origin cookies. The `gco_oauth_state` cookie lives on the **API origin** and is set/read during **top-level browser navigations** (`window.location.assign` to `/auth/google`, Google redirect to `/auth/google/callback`), not cross-origin `fetch`/XHR. Its `SameSite=Lax` setting allows the top-level GET callback from Google to carry the cookie.

---

## 11. HTTPS Requirements

- **Frontend (Vercel):** HTTPS required. Web Crypto `crypto.subtle.digest` (used to compute the PKCE challenge) is only exposed in **secure contexts** (`https://...` or `http://localhost`). Users visiting the SPA over plain HTTP on a LAN IP cannot start Google sign-in (`computeCodeChallenge` throws a clear error on the login page).
- **Backend (Render / Vercel):** HTTPS managed by the platform. `GOOGLE_CALLBACK_URL` must be `https://` in production.
- **Cookie `Secure` flag:** controlled by `NODE_ENV === "production"`. Never set `NODE_ENV=production` for a local `http://` test unless you want the browser to reject the state cookie (which then causes callback `Missing or mismatched state cookie` failures).
- `helmet` runs with `hsts: false` because hosting edges manage HSTS; CSP is `helmet` default (API serves JSON/redirects, not HTML).
- The SPA itself loads **no external CDN scripts, stylesheets, or web fonts**, so no external network permissions are needed for static assets (only the API origin, plus Google avatar image URLs if Google returns one).

---

## 12. Production Environment Setup Checklist

- [ ] MongoDB Atlas cluster created; DB user can read/write and create indexes on `glassing_optimizer`.
- [ ] Atlas **Network Access** allows backend egress (or `0.0.0.0/0`).
- [ ] Google OAuth client created (**Web application**); consent screen **Published** (or test users added).
- [ ] Google **Authorized JavaScript Origins** includes SPA origin.
- [ ] Google **Authorized Redirect URIs** includes exact backend `.../auth/google/callback`.
- [ ] Backend env vars set: `MONGO_URL`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `CLIENT_URL`, `NODE_ENV=production`.
- [ ] Backend health check `/health` returns 200.
- [ ] Frontend env `REACT_APP_API_URL` set to API origin (no `/api` suffix) and **rebuilt**.
- [ ] Frontend host serves `index.html` for `/oauth-success` (SPA fallback).
- [ ] Smoke-test email signup/login, Google login, logout, and optimization.

---

## 13. Deployment Verification Checklist

### Backend

- [ ] `GET https://<backend>/health` → `200 {"status":"ok"}`.
- [ ] `POST /auth/login` with valid credentials → `200 { token, user }` (`user` has `id`, `name`, `email`, `role`, `avatar` — no `password`).
- [ ] `GET https://<backend>/auth/google` **without** `?challenge=` → `400` JSON `{ "error": "A valid PKCE challenge is required. Start Google sign-in from the login page." }` (expected — proves fail-closed challenge enforcement).
- [ ] From the SPA clicking **Continue with Google** navigates to Google and returns to `https://<frontend>/oauth-success?code=<43-char-code>` (a short-lived **one-time code**, **never** `?token=`).
- [ ] After exchange completes, URL bar is `/` with no query string and `sessionStorage` has no `gco_pkce_verifier`.
- [ ] Clicking **Sign Out** clears local storage and the previous Bearer JWT immediately returns `401` from `GET /auth/me`.
- [ ] On MongoDB Atlas, `oauth_states` and `oauth_codes` exist with TTL indexes on `expiresAt`.

### Frontend & Integration

- [ ] SPA loads at production origin with zero CORS errors and **no external requests** to `cdn.jsdelivr.net` or `fonts.googleapis.com`.
- [ ] Preview Plan does not create a `projects` document; Calculate & Save creates one with `unit: "in"`.
- [ ] Blueprint bars show trim/kerf hatches and conservation totals; printing (browser Print dialog / Save as PDF) hides navigation and keeps summary + legend.
- [ ] Old saved projects (legacy feet-based or corrupted legacy records) open without `NaN` or crashes.
- [ ] Non-admin gets `403` on `/admin/*`; role changes by an admin apply immediately on next API request.

---

## 14. Security Best Practices

- **JWT_SECRET** — use at least 32 random bytes (`openssl rand -hex 32` or `64`). Rotating `JWT_SECRET` invalidates all existing JWTs immediately.
- **Never commit secrets** — `backend/.env` and `frontend/.env` are gitignored; never paste real `.env` values into tickets or logs.
- **OAuth design (do not regress):**
  - JWT is **never** placed in redirect URLs. Only a random 32-byte opaque one-time `code` appears briefly in `?code=`, and the SPA strips it via `history.replaceState` before exchanging it.
  - One-time code TTL is **60 seconds**; state record TTL is **10 minutes**. Both are consumed atomically via `findOneAndDelete` and also filtered by `expiresAt: { $gt: now }`, so expired entries are rejected immediately even before MongoDB's TTL monitor sweeps them.
  - Only SHA-256 hashes of `state` and one-time `code` are stored in MongoDB (`stateHash`, `codeHash`). The state cookie is `HttpOnly`, `SameSite=Lax`, `Secure` (in production), host-only (no `Domain`).
  - Client PKCE verifier never appears in any URL — only `challenge = base64url(SHA256(verifier))` goes in `GET /auth/google?challenge=...`, and `codeVerifier` is sent in the POST body of `/auth/oauth/exchange`.
  - Exchange failure responses do not consume a code when the verifier is wrong (`codeChallenge` is part of the `findOneAndDelete` filter), preventing cross-site code-burning attacks.
- **Logout scope:** `POST /auth/logout` revokes **all** active tokens for that user (`tokenVersion` increment). JWTs in `localStorage` remain XSS-sensitive — keep third-party scripts out of the SPA shell (external Bootstrap CDN script was removed deliberately; do not re-add third-party scripts).
- **Rate limiting** — `authLimiter` (20 requests / 15 min per IP) applies to `/auth/register`, `/auth/login`, `/auth/google`, and `/auth/oauth/exchange`. `app.set("trust proxy", 1)` ensures per-IP limits see the real client IP behind one reverse-proxy hop.
- **MongoDB least privilege & network rules** — restrict Atlas IP access where possible.

---

## 15. Troubleshooting Guide

| Symptom | Likely cause & fix |
| --- | --- |
| `FATAL ERROR: Missing required environment variables: ...` | One of `JWT_SECRET`, `MONGO_URL` (or `CLIENT_URL` in prod) missing on backend host. Add and redeploy. |
| `GET /auth/google` returns **400** `"A valid PKCE challenge is required..."` | Direct link/bookmark to `/auth/google` without `?challenge=`. Start Google sign-in from the Login/Signup button. |
| `GET /auth/google` returns **503** `"Google OAuth is not configured on this server"` | `createApp` running (e.g., Vercel serverless import) without `GOOGLE_CLIENT_ID`/`SECRET`/`GOOGLE_CALLBACK_URL`. Set them in Vercel env and redeploy. |
| Google `redirect_uri_mismatch` | `GOOGLE_CALLBACK_URL` is not byte-identical to an Authorized Redirect URI in Google Cloud Console (scheme, host, port, `/auth/google/callback`, no trailing slash). |
| Redirect to `/login?error=google_auth_failed` | Generic OAuth failure (see backend logs — only `err.name` is logged, never tokens/codes). Common causes: missing/mismatched `gco_oauth_state` cookie (expired >10 min, third-party/cookie blocking, or user started login in **two tabs** so the second overwrote the first cookie), expired/used state, Google token exchange `invalid_client`, or DB error creating state/code/user. |
| Callback succeeds but `/oauth-success` lands on `/login?error=google_auth_failed` | Code older than **60 seconds**, already redeemed, redeemed with wrong/missing verifier (`sessionStorage` cleared, or opened link in a **different browser/tab**), or `REACT_APP_API_URL` wrong so exchange POST hit the wrong host. |
| `/oauth-success?code=...` shows 404 on static host | SPA fallback missing. Configure SPA host to serve `index.html` for client routes. |
| 401 `{ "error": "Session expired or revoked" }` | User logged out (`tokenVersion` incremented), or legacy token issued before a logout. Sign in again. |
| 401 `{ "error": "Invalid token" }` / `{"error":"Unauthorized"}` | Expired JWT (7 days), `JWT_SECRET` changed, deleted user, or missing `Authorization: Bearer` header. Sign in again. |
| Browser console CORS error on API calls | Origin is not in `DEFAULT_ALLOWED_ORIGINS` or equal to `CLIENT_URL` (must match exact scheme + host + port, no trailing slash). |
| Frontend calls `http://localhost:5000` in production | `REACT_APP_API_URL` unset at build time (default is `http://localhost:5000`). Set on Vercel and **rebuild**. |
| Backend cannot start / connection times out to Mongo | Wrong `MONGO_URL`, Atlas DB user password wrong, or Atlas Network Access blocks host IP. |
| Cookie `gco_oauth_state` rejected on HTTP | `NODE_ENV=production` sets `Secure`, so browsers refuse to send it over `http://` (except special localhost handling). Use HTTPS or `NODE_ENV=development` locally. |
| Non-admin blocked from admin routes after promotion | Hard refresh / re-login not strictly required for API (role checked live in DB per request), but UI `user` object in `localStorage` still holds old `role` until next `login()`. Re-login or refresh page to update context if role comes from context. |

---

## 16. Rollback Procedure

Before deployment, commit and verify all required source files in the deployment revision. In particular, `backend/lib/`, `backend/test/`, `frontend/src/utils/`, and `scripts/` must be included in the deployment revision; Git-based deployments omit untracked files. Inspect the actual deployment revision and provider build logs before promotion. Deploy compatible backend and frontend revisions together, verify login and project creation on the new pair, and retain both previous revisions for coordinated rollback. Confirm the selected per-job saw convention with the workshop.

The workshop reports that narrow-tail cutting depends on the job. The optimizer defaults to conservative packing that excludes this cut. `allowNarrowTailCut: true` is an explicit per-job opt-in only when the saw can extend beyond the stock end without shortening the piece. The interface exposes this per-job opt-in. Heuristic searches may fail to find a feasible packing or optimum.

### Frontend (Vercel)

Use **Deployments → ⋮ → Promote to Production** on the last known-good deployment.

### Backend (Render / Vercel)

Use Render **Events → Rollback** or Vercel previous deployment promotion.

> **Breaking-change caution when rolling back:**
> The current frontend **requires** `POST /auth/oauth/exchange` and `GET /auth/google?challenge=...`,
> and expects `/oauth-success?code=...` (not `?token=...&user=...`). Rolling back the backend to an
> older build that issues `?token=` JWTs **will break Google login for the current frontend** and
> re-expose JWTs in URLs. **Roll back frontend and backend together** (or roll forward a hotfix instead).
> Rolling back frontend alone to an older build that calls `GET /auth/google` without `challenge` will get `400`.

### Database

- New TTL collections (`oauth_states`, `oauth_codes`) and `tokenVersion` fields are additive and backwards-compatible with older code that ignores unknown collections/fields.
- Never delete `users` or `projects` during rollback. For `projects`, old documents were never rewritten by the new code (legacy docs remain intact).

---

© Glazing Clip Optimizer — operations documentation.
