# Architecture

> High-level diagrams and component descriptions. Source of truth is [`PLAN.md`](../PLAN.md).

## Components

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser (operator)                                             │
│  React + Vite  ──HTTPS──►  Caddy (reverse proxy + TLS)         │
└─────────────────────────────────────────────────────────────────┘
                │
                ▼
┌─────────────────────────────────────────────────────────────────┐
│  Backend (Fastify)                                              │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐    │
│  │ REST API     │  │ WS server    │  │ Webhook receiver   │    │
│  │ /api/v1/...  │  │ /ws          │  │ /webhooks/instagram│    │
│  └──────┬───────┘  └──────┬───────┘  └─────────┬──────────┘    │
│         │                 │                    │               │
│         └────────┬────────┴────────────────────┘               │
│                  ▼                                              │
│  ┌──────────────────────────────────────────────────────┐      │
│  │ Service layer (business logic)                        │      │
│  │  - AuthService, RbacService, AuditService             │      │
│  │  - InstagramAdapter (interface)                      │      │
│  │  - InstagramGraphAdapter (impl, v26)                 │      │
│  │  - TiktokAdapter / XAdapter / ... (future)           │      │
│  │  - PublishScheduler, CommentSync, InsightsSync       │      │
│  └──────────────────────────────────────────────────────┘      │
│                  │                                              │
│   ┌──────────────┼──────────────┐                              │
│   ▼              ▼              ▼                              │
│ Postgres       Redis (BullMQ)   MinIO                          │
│ - app data     - jobs           - media files                  │
│ - audit log    - rate limits    - thumbnails                   │
│ - tokens       - pub/sub                                      │
└─────────────────────────────────────────────────────────────────┘
                │
                ▼
┌─────────────────────────────────────────────────────────────────┐
│  Meta / X / TikTok (outbound)                                  │
│  graph.facebook.com / graph.instagram.com / api.x.com / ...    │
└─────────────────────────────────────────────────────────────────┘
                ▲
                │ webhooks
                │
       (HTTPS reverse, validated with HMAC)
```

## Identity layers

1. **Operators** (humans) — email + password + **mandatory 2FA (TOTP)**. JWT (RS256) + rotating refresh tokens.
2. **Connected social accounts** (Instagram, future platforms) — stored encrypted with AES-256-GCM. Refreshed before 60-day expiry.
3. **External API consumers** — API key + HMAC signature. Stateless, no JWT for them.

These three layers never share tokens or stores.

## Data flow examples

### Login

```
Browser                Fastify              Postgres       Redis
  │  POST /api/v1/auth/login                    │              │
  │  { email, password }                        │              │
  │ ────────────────────────────────────────►   │              │
  │                                             │              │
  │                                  lookup user ──►           │
  │                                  verify argon2             │
  │                                             │              │
  │                                  create mfa_token ────────►│
  │                                             │              │
  │  200 { mfa_required: true, mfa_token: ... } │              │
  │ ◄────────────────────────────────────────    │              │
  │                                             │              │
  │  POST /api/v1/auth/login/mfa                │              │
  │  { mfa_token, code }                        │              │
  │ ────────────────────────────────────────►   │              │
  │                                             │              │
  │                                  verify TOTP                │
  │                                  issue JWT (RS256)         │
  │                                  store refresh hash ──────►│
  │                                             │              │
  │  200 { access_token, refresh_token }        │              │
  │ ◄────────────────────────────────────────    │              │
```

### Instagram webhook

```
Meta                          Fastify                Postgres
  │  POST /webhooks/instagram                       │
  │  X-Hub-Signature-256: sha256=...                │
  │  { entry: [{ changes: [{ field: 'comments' }]}]}│
  │ ──────────────────────────────────────────►      │
  │                                                 │
  │                                verify HMAC       │
  │                                parse payload     │
  │                                enqueue job (idempotent by event_id) ──►
  │                                                 │
  │  200 OK                                          │
  │ ◄──────────────────────────────────────────      │
  │                                                 │
  │                              (background job)   │
  │                                                 │
  │                              fetch comment detail via /{comment-id}?fields=...
  │                                                 │
  │                              INSERT INTO comments ... ──►
```

## Why these choices

- **Fastify** over Express: built-in schema validation, 2-3× faster, native async, cleaner plugin model. Both are fine; Fastify wins for new projects.
- **Drizzle** over Prisma: SQL-first, no runtime query engine, smaller bundle, faster cold starts. Migrations are plain SQL.
- **BullMQ** over Bee-Queue or self-rolled: Redis-backed, survives restarts, retries with exponential backoff, widely used.
- **Caddy** over nginx: TLS auto-provisioning (Let's Encrypt DNS-01) means zero hand-rolled cert management.
- **shadcn/ui** over MUI/Chakra: components are copied into your repo (not a runtime dep), fully customizable, accessibility baked in via Radix.
- **TanStack Query** over SWR / Redux: best-in-class cache invalidation, optimistic updates, devtools.

## What's NOT in this repo

- No external CDN (we serve from the same origin via Caddy).
- No Kubernetes / Helm — Docker Compose is enough for a self-hosted instance.
- No monitoring stack (Prometheus / Grafana) — `/api/ready` + UptimeRobot is enough to start; add later if it hurts.
- No APM (Sentry etc.) — Pino logs to stdout, collected by `docker compose logs`.
