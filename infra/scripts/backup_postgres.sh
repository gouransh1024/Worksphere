#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
mkdir -p "${BACKUP_DIR}"

OUT_FILE="${BACKUP_DIR}/worksphere_${TIMESTAMP}.sql.gz"
pg_dump "${DATABASE_URL:?DATABASE_URL must be set}" --no-owner --no-acl | gzip > "${OUT_FILE}"
sha256sum "${OUT_FILE}" > "${OUT_FILE}.sha256"
echo "Backup created: ${OUT_FILE}"
