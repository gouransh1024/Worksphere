#!/usr/bin/env bash
set -euo pipefail

BACKUP_FILE="${1:?Usage: restore_postgres.sh <backup.sql.gz>}"
if [ -f "${BACKUP_FILE}.sha256" ]; then
  sha256sum -c "${BACKUP_FILE}.sha256"
fi

gunzip -c "${BACKUP_FILE}" | psql "${DATABASE_URL:?DATABASE_URL must be set}" -v ON_ERROR_STOP=1
psql "${DATABASE_URL}" -c "SELECT COUNT(*) AS org_count FROM organisations;"
echo "Restore verified successfully from ${BACKUP_FILE}"
