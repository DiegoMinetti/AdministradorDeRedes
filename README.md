# Administrador de Redes

> Self-hosted social media management platform. Instagram first, extensible to other platforms.

## Status

🚧 **Phase 0 (Bootstrap)** — see [`PLAN.md`](./PLAN.md) for the full roadmap.

## What is this?

A self-hosted platform to manage multiple social media accounts from a single place:

- Read posts, comments, DMs, insights.
- Reply, moderate, publish, schedule.
- Custom REST API for external integrations.
- Multi-user with role-based access control and mandatory 2FA.
- Webhooks in (Meta) and out (to n8n, Slack, custom endpoints).

Designed to run on a small VPS with Docker, accessible from the LAN and (optionally) the public Internet.

## Quickstart

```bash
git clone <this-repo>
cd AdministradorDeRedes
./scripts/install.sh
docker compose up -d --build
```

Then open <http://localhost/>.

## Stack

- **Backend**: Node 22 + Fastify + TypeScript + Drizzle ORM
- **Frontend**: React 18 + Vite + shadcn/ui + react-i18next
- **Storage**: PostgreSQL 16, Redis 7, MinIO (S3-compatible)
- **Proxy**: Caddy (auto-TLS via Let's Encrypt DNS-01)
- **Deployment**: Docker Compose, multi-arch (linux/amd64 + linux/arm64)

## Documentation

- [`PLAN.md`](./PLAN.md) — full architecture, security, notifications, phases
- [`docs/SERVER-HARDENING.md`](./docs/SERVER-HARDENING.md) — checklist for the production VPS
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — component diagrams

## License

MIT — see [`LICENSE`](./LICENSE).
