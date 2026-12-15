#!/usr/bin/env bash
# استعادة نسخة إلى قاعدة فارغة بحساب مدير PostgreSQL (لتجاوز RLS أثناء الاستيراد مع الحفاظ على الملكية):
# ADMIN_DB_URL=postgres://postgres:...@host/midad_restore BACKUP_PASSPHRASE=... ./restore.sh madad-YYYYMMDD-HHMM.dump.gpg
set -euo pipefail
gpg --batch --decrypt --passphrase "${BACKUP_PASSPHRASE:?}" "$1" | pg_restore --exit-on-error -d "${ADMIN_DB_URL:?}"
echo "تمت الاستعادة. تحقّق بتشغيل اختبارات الخادم على القاعدة المستعادة."
