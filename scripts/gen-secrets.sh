#!/usr/bin/env bash
# Generate a cryptographically secure random secret.
# Usage: ./scripts/gen-secrets.sh [bytes]
#   bytes: number of random bytes (default 32)
set -euo pipefail

BYTES="${1:-32}"
openssl rand -hex "$BYTES"
