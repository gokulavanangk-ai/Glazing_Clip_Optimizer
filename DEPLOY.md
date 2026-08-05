# Glazing Clip Optimizer — Production Deployment Guide

Production-ready deployment documentation for the **Glazing Clip Optimizer** full-stack
application. This guide is written for a developer who has never touched the project and
wants to deploy or maintain it in production.

---

## Table of Contents

1. [Project Architecture](#1-project-architecture)
2. [Technology Stack](#2-technology-stack)
3. [Repository Layout](#3-repository-layout)
4. [Prerequisites](#4-prerequisites)
5. [MongoDB Atlas Configuration](#5-mongodb-atlas-configuration)
6. [Google OAuth Configuration](#6-google-oauth-configuration)
   - [Create the OAuth Client](#create-the-oauth-client)
   - [Authorized JavaScript Origins](#authorized-javascript-origins)
   - [Authorized Redirect URIs](#authorized-redirect-uris)
7. [Required Environment Variables](#7-required-environment-variables)
8. [Render Deployment (Backend)](#8-render-deployment-backend)
   - [Option A: Blueprint (`render.yaml`)](#option-a-blueprint-renderyaml)
   - [Option B: Manual Web Service](#option-b-manual-web-service)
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
│ React 19    │                   │   backend/server.js │                   │  glassing_  │
│ SPA + JWT   │                   │  + Google OAuth   │                     │  optimizer   │
└─────────────┘                   └──────────────────┘                     └──────────────┘
        ▲                                    ▲
        │          Google OAuth 2.0           │
        └───────────────  Google ─────────────┘
                        (OAuth consent)
```

- **Frontend** — React 19 single-page application deployed on **Vercel**. It is a static
  build (`react-scripts build`) served over HTTPS.
- **Backend** — A single-file Express 5 REST API (`backend/server.js`) deployed on
  **Render**. It talks directly to MongoDB via the native `mongodb` driver (no Mongoose
  models; collections are used directly).
- **Database** — **MongoDB Atlas** cluster. Database name: `glassing_optimizer`.
- **Authentication** — Two mechanisms:
  1. **Email/password** (`POST /auth/register`, `POST /auth/login`) with bcrypt-hashed
     passwords.
  2. **Google OAuth** (`GET /auth/google`, `GET /auth/google/callback`) via Passport.js.
  Both issue a stateless **JWT** (`7d` expiry) signed with `JWT_SECRET`. The frontend
  stores the token in `localStorage` (`gco_token`) and the user profile in `gco_user`.

### Auth flow at a glance

| Action                | Endpoint                                    | Notes                                             |
| --------------------- | ------------------------------------------- | ------------------------------------------------- |
| Register              | `POST /auth/register`                       | Rate-limited; first user becomes `admin`          |
| Login                 | `POST /auth/login`                          | Rate-limited (max 20 / 15 min per IP)             |
| Current user          | `GET /auth/me`                              | Requires `Authorization: Bearer <jwt>`            |
| Google login start    | `GET /auth/google`                          | 302 → Google consent screen                       |
| Google callback       | `GET /auth/google/callback`                 | 302 → `{CLIENT_URL}/oauth-success?token=...&user=...` |
| OAuth failure         | —                                           | 302 → `{CLIENT_URL}/login?error=google_auth_failed` |
| Health check          | `GET /health`                               | Public; returns `{ "status": "ok" }`              |
| Optimize              | `POST /optimize`                            | Requires JWT                                      |
| Projects CRUD         | `/projects...`                              | Requires JWT                                      |
| Admin (users/stats)   | `/admin/users`, `/admin/projects`, `/admin/stats` | Requires JWT **and** `role === "admin"`   |

The JWT payload is `{ userId, name, email, role, avatar }`. Authorization is enforced
server-side by `authMiddleware` (verifies Bearer token) and `adminMiddleware` (checks role).

---

## 2. Technology Stack

| Layer        | Technology                                  | Version notes                |
| ------------ | ------------------------------------------- | ---------------------------- |
| Frontend     | React (Create React App / react-scripts)    | React 19, react-router-dom 7 |
| Backend      | Express                                     | Express 5                    |
| Database     | MongoDB via native driver                   | `mongodb` driver v7          |
| Auth         | `passport` + `passport-google-oauth20`, `jsonwebtoken`, `bcryptjs` | —   |
| Security     | `helmet`, `cors`, `express-rate-limit`      | —                            |
| Hosting      | Vercel (frontend), Render (backend)         | HTTPS both                   |
| DB hosting   | MongoDB Atlas                               | Free M0 cluster is sufficient |

---

## 3. Repository Layout

```
glassing_clip_optimizer/
├── DEPLOY.md                  # This document
├── backend/
│   ├── server.js              # Entire REST API + Google OAuth (single file)
│   ├── package.json           # npm start → node server.js
│   ├── render.yaml            # Render Blueprint (Infrastructure-as-Code)
│   ├── .env.example           # Template for required env vars
│   └── (benchmark.js, verify_db.js — dev utilities, not part of runtime)
├── frontend/
│   ├── src/
│   │   ├── config.js          # API base URL from REACT_APP_API_URL
│   │   ├── context/AuthContext.js  # JWT/localStorage auth state
│   │   └── ...                # pages, components
│   ├── .env                   # LOCAL dev vars only (gitignored)
│   └── package.json           # CRA build
```

> **Important:** The entire backend lives in one file (`backend/server.js`). Do not
> refactor or rename it; deployment scripts and health checks reference it directly.

---

## 4. Prerequisites

- Git access to the repository (e.g., GitHub).
- Accounts for:
  - **Render** — https://render.com
  - **Vercel** — https://vercel.com (free tier)
  - **MongoDB Atlas** — https://www.mongodb.com/atlas (free M0 cluster)
  - **Google Cloud Console** — https://console.cloud.google.com (OAuth credentials)
- Node.js **18+** and npm locally (only needed for local dev / builds).

---

## 5. MongoDB Atlas Configuration

1. Log in to [MongoDB Atlas](https://www.mongodb.com/atlas) and **Build a Database**
   (free **M0** cluster is fine).
2. Choose a cloud provider/region close to your users (e.g., AWS `us-east-1`).
3. **Create a database user** (Security → Database Access):
   - User name: e.g. `glassing_app`
   - Password: generate a strong one (stored in your Render env vars).
   - Leave **Built-in Role: `Read and write to any database`**.
4. **Configure Network Access** (Security → Network Access):
   - For a production app, ideally restrict to your backend's egress IPs.
   - Simplest acceptable default: **Allow access from anywhere** (`0.0.0.0/0`) — but see
     [Security Best Practices](#14-security-best-practices) for the hardening option.
5. Click **Connect → Connect your application** and copy the **connection string**:
   ```
   mongodb+srv://<dbuser>:<dbpassword>@<cluster>.mongodb.net/?retryWrites=true&w=majority
   ```
   The backend connects to database **`glassing_optimizer`** automatically (hard-coded in
   `server.js`). You may append `/glassing_optimizer` to the string for clarity.
6. No schema/migration setup is required: on boot the server creates the following indexes:
   - `users.email` — unique
   - `users.googleId` — unique, sparse (only for OAuth accounts)
   - `projects.userId`

---

## 6. Google OAuth Configuration

OAuth is handled server-side with `passport-google-oauth20`. You must register your
**production backend URL** in Google; Google rejects any unregistered callback URI.

### Create the OAuth Client

1. Go to [Google Cloud Console](https://console.cloud.google.com) → select/create a project.
2. **APIs & Services → OAuth consent screen**:
   - User type: **External**.
   - Add your email and an app name (e.g., "Glazing Clip Optimizer").
   - Add any test users you need while the app is in "Testing" mode.
   - Click **Publish app** before relying on it for real users.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Copy the generated **Client ID** and **Client secret** — these go into your backend
     env vars (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`).

### Authorized JavaScript Origins

Add **each** origin that will load the frontend and initiate OAuth:

| Environment | Authorized JavaScript Origin                 |
| ----------- | -------------------------------------------- |
| Production  | `https://glazing-clip-optimizer.vercel.app`  |
| Local dev   | `http://localhost:3000`                      |

> Use the exact scheme/host/port. Do **not** include a trailing `/`.

### Authorized Redirect URIs

Add **each** callback the backend can land on. These must exactly match the
`GOOGLE_CALLBACK_URL` env var:

| Environment | Authorized Redirect URI                                |
| ----------- | ------------------------------------------------------ |
| Production  | `https://<your-backend>.onrender.com/auth/google/callback` |
| Local dev   | `http://localhost:5000/auth/google/callback`           |

> The path `/auth/google/callback` is defined in `backend/server.js`. If you rename the
> Render service, update **both** this URI list **and** the `GOOGLE_CALLBACK_URL` env var.

---

## 7. Required Environment Variables

### Backend — Render

| Variable               | Required | Notes                                                                 |
| ---------------------- | -------- | --------------------------------------------------------------------- |
| `MONGO_URL`            | **Yes**  | Atlas connection string (fail-fast: server exits if missing).         |
| `JWT_SECRET`           | **Yes**  | Long random string (fail-fast). Never reuse the dev value.            |
| `GOOGLE_CLIENT_ID`     | **Yes**  | From Google OAuth client (fail-fast).                                 |
| `GOOGLE_CLIENT_SECRET` | **Yes**  | From Google OAuth client (fail-fast).                                 |
| `GOOGLE_CALLBACK_URL`  | **Yes**  | `https://<backend>.onrender.com/auth/google/callback` (fail-fast).    |
| `CLIENT_URL`           | **Yes**  | `https://glazing-clip-optimizer.vercel.app` (required in prod).       |
| `PORT`                 | No       | **Do not set** — Render injects it automatically.                     |
| `NODE_ENV`             | No       | Render sets `production` automatically.                               |

If any of the fail-fast variables are missing, the server logs
`FATAL ERROR: ...` and exits immediately — this is intentional so a misconfigured
deployment cannot quietly half-boot.

### Frontend — Vercel (build-time)

| Variable            | Required | Notes                                                              |
| ------------------- | -------- | ------------------------------------------------------------------ |
| `REACT_APP_API_URL` | **Yes**  | `https://<your-backend>.onrender.com` (no trailing slash). Injected at build time; consumed by `frontend/src/config.js`. |

> The frontend is a **static build**: `REACT_APP_API_URL` is baked in at build time.
> If you change your backend URL, you must **rebuild/redeploy** the frontend on Vercel.

### Local development (`.env` files — gitignored)

- `backend/.env` — copy from `backend/.env.example`. Set `MONGO_URL`, `JWT_SECRET`,
  Google creds, `GOOGLE_CALLBACK_URL=http://localhost:5000/auth/google/callback`.
  `CLIENT_URL` may be omitted locally (defaults to `http://localhost:3000`).
- `frontend/.env` — contains `REACT_APP_API_URL=http://localhost:5000`.

---

## 8. Render Deployment (Backend)

You have two options. **Option A (Blueprint)** is the recommended, reproducible path and
matches the committed `backend/render.yaml`.

### Option A: Blueprint (`render.yaml`)

The file `backend/render.yaml` defines the service declaratively.

1. In the Render dashboard, click **New → Blueprint** and select this repository.
2. Render reads `render.yaml` from the repo root; point it at the file if it doesn't
   auto-detect it (the blueprint lives at `backend/render.yaml`).
3. For every `sync: false` variable (`MONGO_URL`, `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`), Render will prompt you for the value. For
   `GOOGLE_CALLBACK_URL`, enter `https://<your-backend>.onrender.com/auth/google/callback`.
   `JWT_SECRET` is generated automatically on first deploy.
4. Confirm the build/start commands (they come from the blueprint):
   - Build: `npm install --prefix backend`
   - Start: `node backend/server.js`
   - Health check: `GET /health`
5. Click **Apply** and wait for the deploy. The service URL will be
   `https://glazing-clip-optimizer-api.onrender.com` (or the name you chose).

> **Note:** `GOOGLE_CALLBACK_URL` can also be **sync: true** if you always deploy the
> backend on Render; with the name above it resolves automatically. The committed
> version uses `sync: false` so you can confirm/override the URL.

### Option B: Manual Web Service

1. Render → **New → Web Service** → connect the repository.
2. Settings:
   - **Name:** `glazing-clip-optimizer-api`
   - **Environment:** `Node`
   - **Build Command:** `npm install --prefix backend`
   - **Start Command:** `node backend/server.js`
   - **Instance Type:** Free (or Starter for production SLA)
3. **Environment** tab — add every variable from the [table](#backend--render).
4. **Health Check Path:** `/health`.
5. **Create Web Service**, then deploy.

> Render's free tier **spins down** idle instances; the first request after idle may take
> 30–60 s to respond (cold start). Use a paid plan (Starter, ~$7/mo) if you need
> always-on performance. See [Troubleshooting](#15-troubleshooting-guide).

---

## 9. Vercel Deployment (Frontend)

1. Push the repo to GitHub and import it in **Vercel** → **Add New → Project**.
2. Set the **Root Directory** to `frontend` (the React app lives there).
3. Framework preset: **Create React App** (Vercel auto-detects; default build command
   `npm run build`, output `build`).
4. **Environment Variables** (set on the project):
   - `REACT_APP_API_URL = https://<your-backend>.onrender.com`
5. **Deploy.** Production URL will be `https://glazing-clip-optimizer.vercel.app`
   (customize in **Settings → Domains** if desired).

> The `frontend/.env` file in the repo is for **local development only** and is
> gitignored. Vercel uses the dashboard env vars, not the local file.

---

## 10. CORS Configuration

The backend restricts which origins may call it (`backend/server.js`):

```js
app.use(cors({
  origin: [
    "http://localhost:3000",                        // local dev
    "https://glazing-clip-optimizer.vercel.app",    // production frontend
    process.env.CLIENT_URL,                          // overridable
  ].filter(Boolean)
}));
```

- `CLIENT_URL` is added automatically, so you only need to set it in production (which
  the app already requires).
- If you deploy the frontend to a **different** domain, add that domain to the `origin`
  array in `server.js` (and to the Google Authorized JavaScript Origins).
- Cookies are **not** used — the frontend sends `Authorization: Bearer <jwt>` — so
  `credentials: true` is intentionally not set.

---

## 11. HTTPS Requirements

- **Frontend (Vercel):** HTTPS is automatic and required; HTTP requests are redirected to
  HTTPS. TLS is terminated by Vercel.
- **Backend (Render):** Every service gets `https://...onrender.com` with a managed TLS
  certificate. HTTP requests are redirected to HTTPS.
- The backend uses `helmet` for security headers with `hsts: false` because the hosting
  platforms manage HSTS at the edge. You do **not** need to terminate TLS in Node.
- **Critical:** All OAuth and callback URLs used in Google Cloud Console and env vars must
  be `https://` in production. The backend refuses to start without `CLIENT_URL` when
  `NODE_ENV=production`, which prevents a misconfiguration where OAuth redirects users to
  `http://localhost:3000`.

---

## 12. Production Environment Setup Checklist

Run through this in order before the first production deploy.

- [ ] MongoDB Atlas cluster created; database user with strong password.
- [ ] Atlas **Network Access** allows your backend (or is restricted to known egress IPs).
- [ ] Google OAuth client created (Web application) with **Publish status: In production**.
- [ ] Google **Authorized JavaScript Origins** include the Vercel URL.
- [ ] Google **Authorized Redirect URIs** include the Render callback URL.
- [ ] Render web service created (Blueprint or manual) with build/start commands correct.
- [ ] Render env vars set: `MONGO_URL`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`,
      `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `CLIENT_URL`.
- [ ] Render health check set to `/health`; service shows **Live**.
- [ ] Vercel project created with root directory `frontend`.
- [ ] Vercel env var `REACT_APP_API_URL` set to the Render URL; frontend deployed.
- [ ] Smoke-test signup/login/Google login end-to-end (see next section).

---

## 13. Deployment Verification Checklist

### Backend (Render)

- [ ] `https://<backend>.onrender.com/health` returns `200 {"status":"ok"}`.
- [ ] Server log shows `MongoDB Connected and Indexes Verified` (no Mongo errors).
- [ ] `POST /auth/login` with valid credentials returns `{ token, user }`.
- [ ] `GET /auth/google` redirects (302) to `accounts.google.com`.
- [ ] Completing Google consent redirects to
      `https://glazing-clip-optimizer.vercel.app/oauth-success?token=...&user=...`
      (not to `localhost`).
- [ ] Logs contain no `FATAL ERROR` lines after boot.

### Frontend (Vercel)

- [ ] `https://glazing-clip-optimizer.vercel.app` loads and shows the login page.
- [ ] Email/password registration and login work.
- [ ] "Continue with Google" completes the OAuth flow and lands the user back in the app.
- [ ] The user's avatar renders in the navbar/profile when signing in via Google.
- [ ] Refresh still keeps the user logged in (token persisted).

### Integration

- [ ] An authenticated user can create a project and run an optimization.
- [ ] An admin can view `/admin/users` and change roles.
- [ ] CORS: the browser console shows no `No 'Access-Control-Allow-Origin'` errors.
- [ ] Mixed-content: the page is fully served over HTTPS (no insecure requests).

---

## 14. Security Best Practices

- **JWT_SECRET** — use a long, random value (e.g., `openssl rand -hex 64`). Never reuse
  the development secret in production. Rotate it (and re-deploy) if it ever leaks.
- **Never commit secrets.** `backend/.env` and `frontend/.env` are gitignored. Only
  placeholders live in `.env.example`. If a secret is committed, revoke/rotate it.
- **HTTPS everywhere** — both platforms enforce it. Do not weaken the OAuth callback
  URIs to `http://`.
- **OAuth token in URL** — after Google login, the JWT appears as a query parameter
  (`/oauth-success?token=...`). This is inherent to the stateless flow; the
  `oauth-success` page stores it and immediately navigates away. Consider
  `history.replaceState` on that page to strip the token from the URL bar
  (see `frontend/src/pages/OAuthSuccess.js`).
- **Rate limiting** — `authLimiter` already caps login/register attempts (20 / 15 min).
  Do not remove it.
- **Security headers** — `helmet` is applied (`X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, COOP/COEP, etc.). Keep it enabled.
- **MongoDB least privilege** — give the app user only read/write on the databases it
  needs, not cluster admin.
- **Atlas network access** — restrict to your backend's egress IPs when possible instead
  of `0.0.0.0/0` (Render static/free instances: check Render docs for dedicated egress
  options).
- **First-user-is-admin** — by design, the first registered user becomes `admin`. On a
  fresh production database, register your admin account first, then use it to promote
  other users. Do not leave the register endpoint open for automated abuse (rate limit
  handles this).
- **Dependencies** — run `npm audit` periodically in `backend/` and `frontend/` and update
  accordingly.

---

## 15. Troubleshooting Guide

| Symptom                                                                  | Likely cause & fix                                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Server exits immediately with `FATAL ERROR: JWT_SECRET / MONGO_URL / GOOGLE_* not defined` | Missing env var on Render. Add it in **Environment** and redeploy.                                                                          |
| Server exits immediately with `FATAL ERROR: CLIENT_URL must be set ... in production` | `CLIENT_URL` not set. Set it to the Vercel frontend URL.                                                                                  |
| `GET /auth/google` returns an error/`redirect_uri_mismatch`              | `GOOGLE_CALLBACK_URL` does not match a registered **Authorized Redirect URI** in Google. Make them identical (scheme, host, port, path).   |
| Google consent says app is in "Testing mode"                             | Publish the OAuth app in Google Cloud Console (OAuth consent screen → **Publish**).                                                        |
| `error: google_auth_failed` redirect on login                            | Callback errored (wrong URI, wrong client id/secret, or a server-side JWT failure). Check Render logs.                                      |
| Browser console `No 'Access-Control-Allow-Origin' header`                | Request origin not in the CORS allow-list. Verify `CLIENT_URL` and the hard-coded Vercel origin match the exact browser origin.             |
| Frontend calls `http://localhost:5000` in production                     | `REACT_APP_API_URL` not set (or stale). Set it on Vercel and **redeploy** — the value is baked at build time.                               |
| Mongo error `querySrv ENOTFOUND` or auth fails                           | Wrong `MONGO_URL` (cluster/user/password), or Atlas **Network Access** does not allow this IP. Check `Network Access → IP Access List`.     |
| First request after idle takes 30–60 s                                   | Render free tier cold start. Expected. Upgrade to a paid plan if unacceptable.                                                               |
| OAuth redirects to `localhost:3000` instead of production                | `CLIENT_URL` missing (server fell back to the localhost default). Set `CLIENT_URL` in production env and redeploy.                           |
| `Invalid token` (401) on API calls                                       | JWT expired (7 days) or `JWT_SECRET` changed. Log in again. If `JWT_SECRET` was changed, all users must re-login.                            |
| Cannot see admin routes                                                   | Your user's `role` is not `admin`. Promote via an existing admin: `PATCH /admin/users/:id/role` with body `{ "role": "admin" }`.            |
| `.env` changes have no effect                                            | Env vars on Render are set in the dashboard; `.env` is local-only. For Vercel, env changes require a **new build**.                         |
| Helmet/headers look different than local                                 | `helmet` runs in both; `hsts: false` is intentional because the platforms terminate TLS.                                                     |

---

## 16. Rollback Procedure

If a deploy breaks production, roll back quickly rather than debugging live.

### Frontend (Vercel)

1. Open the project → **Deployments**.
2. Find the last **known-good** deployment.
3. Click the **⋮ (more) menu → Promote to Production** (or **Redeploy** the old one).
4. Vercel instantly serves the previous static build. No env var re-entry needed for
   the same commit.

### Backend (Render)

1. Open the service → **Events** tab.
2. Locate the last successful deploy (green).
3. Click the **⋯ (more) → Rollback to this deploy**. Render restarts the service from
   that snapshot's build.

### Database

- MongoDB Atlas supports **Continuous Cloud Backup** (paid plans) — restore to a point
  in time from the Atlas dashboard if a bad migration corrupted data.
- For free tier, schedule periodic `mongodump`/`mongorestore` backups, or use
  `backend/verify_db.js` to sanity-check data after deploy.

### General rules

- **Always** test the exact env var set on a staging/service before promoting.
- If the app boots but misbehaves (e.g., wrong `CLIENT_URL`), the fail-fast guards in
  `server.js` are your friend — they force a visible failure instead of silent breakage.
- After any rollback, update Google OAuth **Authorized Redirect URIs** if the backend URL
  changed, then redeploy.

---

© Glazing Clip Optimizer — internal operations documentation.
