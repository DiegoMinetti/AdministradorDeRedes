#!/usr/bin/env bash
# Rebuild images and restart the stack. Use after pulling new code or
# changing Dockerfiles / package.json.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
docker compose up --build -d
