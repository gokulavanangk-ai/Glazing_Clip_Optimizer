# Glazing Clip Optimizer

A full-stack web application that generates optimized cutting plans for glazing clips. Given
a set of site measurements, it computes the best combination of pieces to fill each stock
length of material, reducing offcuts and waste on curtain-wall and glazing fabrication jobs.

---

## Overview

Curtain-wall and glazing fabrication starts with stock glazing clips of fixed lengths. Every
cutting job requires grouping many site-specific piece lengths onto individual clips, and
finding those groupings by hand produces avoidable offcuts — wasted material that adds up
across a project.

**Glazing Clip Optimizer solves this by automating the grouping problem.** It takes a list of
site measurements (each with a length and a quantity) and, using a greedy subset-sum
optimization, packs every piece into clips so that total waste is minimized. The resulting
cutting plan is saved, searchable, and visible as a colour-coded, print-ready blueprint.

This makes the tool genuinely useful on the job site: faster planning, measurable material
savings, and a persistent record of every run.

**Key capabilities**

- Optimizes piece groups to minimize offcut waste per clip.
- Saves every run for a signed-in user with searchable history.
- Renders a colour-coded 2D cutting blueprint suitable for printing.
- Restricts access with role-based authentication (JWT + Google OAuth).
- Provides an admin dashboard for managing users and projects.

---

## Features

| Area | Description |
| --- | --- |
| Material optimization | Subset-sum bin packing to minimize waste |
| Authentication | Email/password via JWT and Google OAuth |
| Project history | Searchable, expandable record of every run |
| Responsive UI | Modern layout that works on desktop and mobile |
| Secure REST API | Rate-limited auth, CORS allow-list, security headers |

---

## Project Highlights

- Greedy rod-filling with a dynamic-programming subset-sum engine for waste reduction.
- Stateless JWT authentication shared across email-password and Google sign-in.
- Account linking: a Google login on an existing email account merges identities safely.
- Print-ready, colour-coded blueprint view with per-length legends.
- Fail-fast environment validation that stops misconfigured servers before they run.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, Bootstrap 5 |
| Backend | Node.js, Express.js, Passport.js |
| Database | MongoDB |
| Authentication | JWT (jsonwebtoken), bcrypt, Google OAuth |

---

### Authentication Flow

Email-password and Google sign-in both produce the same stateless JWT, which the frontend
stores and sends on every protected request.

```mermaid
sequenceDiagram
    actor User
    participant Client as SPA
    participant API as Express API
    participant DB as MongoDB

    User->>Client: Enter credentials / pick Google
    Client->>API: POST /auth/login (or Google callback)
    API->>DB: Verify user (bcrypt) / find-or-create
    API-->>Client: { token, user }
    Client->>Client: store JWT (localStorage)
    Client->>API: Subsequent calls with Authorization: Bearer token
```

---

## Project Structure

```text
glazing_clip_optimizer/
├── backend/            Express REST API
│   ├── server.js       Entry point: all routes, OAuth, optimizer
│   ├── render.yaml     Render (Infrastructure-as-Code) blueprint
│   └── .env.example    Backend environment template
├── frontend/           React Single Page Application
│   ├── src/            Components, pages, auth context
│   └── public/         Static assets
└── README.md
```

---

## Installation

```bash
git clone <repository-url>

cd glassing_clip_optimizer

npm install
```

Install dependencies for each workspace:

```bash
cd backend
npm install

cd ../frontend
npm install
```

---

## Environment Variables

Backend (create `backend/.env` from `.env.example`):

| Variable | Purpose |
| --- | --- |
| `MONGO_URL` | MongoDB connection string |
| `JWT_SECRET` | Secret used to sign authentication tokens |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GOOGLE_CALLBACK_URL` | OAuth callback URL registered with Google |
| `CLIENT_URL` | Allowed frontend origin for CORS |

Frontend (create `frontend/.env`):

| Variable | Purpose |
| --- | --- |
| `REACT_APP_API_URL` | Base URL of the backend API |

---

## Run

Backend

```bash
cd backend
npm start
```

Frontend

```bash
cd frontend
npm start
```

Open `http://localhost:3000` in your browser.

---

## Deployment

| Layer | Provider |
| --- | --- |
| Frontend | Vercel |
| Backend | Render |
| Database | MongoDB Atlas |

---

## Workflow

1. Enter site measurements in the Optimizer form, then Calculate & Save a cutting plan
   as a set of clips with rod breakdown, waste, and waste rate.
2. Review the searchable history of saved projects.
3. Open the printable blueprint for a project and print or export it.
4. Admins manage users, projects, and platform statistics from the Admin dashboard.

---

## Future Improvements

- Add a refresh-token flow for longer-lived sessions and token rotation.
- Add pagination and basic caching for project lists.
- Add an automated test suite with unit and integration tests for the optimizer and auth.
- Move the optimization engine off the request thread so the event loop stays responsive.
- Support CSV/PDF export of saved plans, with optional email notifications.

---

## Author

**Gokulavanan** — software engineer focused on production web stacks and material
optimization. Reach out at <gokulavanangk@gmail.com>.

<div align="center">
  <b>Built with ❤️ by <a href="https://github.com/gokulavanangk-ai">gokulavanangk-ai</a></b>
</div>
