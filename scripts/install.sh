#!/usr/bin/env bash
# First-run installer for AdministradorDeRedes.
# - Generates .env with random secrets if missing.
# - Generates an RSA keypair for JWT signing.
# - Validates docker + docker compose are available.
# - Builds and starts the stack.
#
# Idempotent: safe to re-run. Existing .env is preserved.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log() { echo -e "${GREEN}[install]${NC} $*"; }
warn() { echo -e "${YELLOW}[install]${NC} $*"; }
err() { echo -e "${RED}[install]${NC} $*" >&2; }

# --- 1. Sanity checks ---
command -v docker >/dev/null 2>&1 || { err "docker is not installed. Install Docker Desktop or docker-ce first."; exit 1; }
docker compose version >/dev/null 2>&1 || { err "docker compose plugin is missing."; exit 1; }

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)   ARCH_TAG=amd64 ;;
  aarch64|arm64) ARCH_TAG=arm64 ;;
  *) warn "Untested arch $ARCH — proceeding anyway." ;;
esac
log "Host arch: $ARCH"

# --- 2. Generate .env if missing ---
if [[ ! -f .env ]]; then
  if [[ ! -f .env.example ]]; then
    err ".env.example missing. Repo is broken."; exit 1
  fi
  log "Generating .env with random secrets…"
  cp .env.example .env

  # Replace placeholder passwords with random hex
  PG_PASS="$(openssl rand -hex 24)"
  MINIO_PASS="$(openssl rand -hex 24)"
  ENC_KEY="$(openssl rand -hex 32)"
  COOKIE_SEC="$(openssl rand -hex 32)"

  sed -i.bak "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${PG_PASS}|" .env
  sed -i.bak "s|^MINIO_ROOT_PASSWORD=.*|MINIO_ROOT_PASSWORD=${MINIO_PASS}|" .env
  sed -i.bak "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=${ENC_KEY}|" .env
  sed -i.bak "s|^COOKIE_SECRET=.*|COOKIE_SECRET=${COOKIE_SEC}|" .env
  rm -f .env.bak

  # Generate JWT keypair (2048-bit RSA). The backend reads the keys from
  # disk at startup, so they don't need to be in .env.
  if ! command -v openssl >/dev/null 2>&1; then
    err "openssl is required to generate JWT keys."
    exit 1
  fi
  JWT_DIR=".jwt-keys"
  if [[ ! -f "$JWT_DIR/private.pem" ]]; then
    mkdir -p "$JWT_DIR"
    chmod 700 "$JWT_DIR"
    openssl genpkey -algorithm RSA -out "$JWT_DIR/private.pem" -pkeyopt rsa_keygen_bits:2048 2>/dev/null
    openssl rsa -in "$JWT_DIR/private.pem" -pubout -out "$JWT_DIR/public.pem" 2>/dev/null
    chmod 600 "$JWT_DIR/private.pem"
    chmod 644 "$JWT_DIR/public.pem"
    log "JWT keypair generated in $JWT_DIR/ (gitignored, mode 700)"
  fi

  log ".env generated. Secrets stored locally; .env and .jwt-keys/ are gitignored."
else
  log ".env already exists — leaving it untouched."
fi

# --- 3. Build + start ---
log "Building images (this can take a while on first run)…"
docker compose build

log "Starting stack in detached mode…"
docker compose up -d

log "Waiting for backend to become ready (up to 90s)…"
for i in $(seq 1 90); do
  if curl -fsS http://localhost/api/ready >/dev/null 2>&1; then
    log "Backend is ready."
    break
  fi
  sleep 1
done

# --- 4. Run the seed (creates initial Owner user) ---
log "Seeding roles, permissions, and initial Owner user…"
docker compose exec -T backend npm run db:seed 2>&1 | tail -10 || warn "Seed may have already run or backend not yet healthy — that's OK."

# --- 5. Final report ---
echo
log "🎉 Stack is up."
echo
echo "  → App:        http://localhost/"
echo "  → Health:     http://localhost/api/health"
echo "  → Ready:      http://localhost/api/ready"
echo "  → MinIO:      http://localhost:9001 (console)"
echo
warn "Check the seed output above for the initial Owner password (if not set in .env)."
echo
log "Useful commands:"
echo "  docker compose ps            # show running services"
echo "  docker compose logs -f       # tail logs"
echo "  docker compose down          # stop everything"
echo "  ./scripts/dev.sh             # rebuild + restart after code changes"
