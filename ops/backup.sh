#!/usr/bin/env bash
# نسخة احتياطية مضغوطة ومشفّرة بحساب midad_backup (قراءة فقط + BYPASSRLS)؛ يحتفظ بآخر 30 نسخة.
# BACKUP_DB_URL=postgres://midad_backup:...@host/midad  BACKUP_PASSPHRASE=...  [BACKUP_DIR=/var/backups/madad]
set -euo pipefail
OUT=${BACKUP_DIR:-/var/backups/madad}; mkdir -p "$OUT"
STAMP=$(date +%Y%m%d-%H%M)
pg_dump -Fc "${BACKUP_DB_URL:?}" | gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase "${BACKUP_PASSPHRASE:?}" -o "$OUT/madad-$STAMP.dump.gpg"
ls -1t "$OUT"/madad-*.dump.gpg | tail -n +31 | xargs -r rm --
echo "تم: $OUT/madad-$STAMP.dump.gpg"
