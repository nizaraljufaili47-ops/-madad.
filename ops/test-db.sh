#!/usr/bin/env bash
# ينشئ قاعدة اختبار منفصلة midad_test من الترحيلات ويشغّل اختبارات سلامة قاعدة البيانات عليها
set -euo pipefail
cd "$(dirname "$0")/.."
H=${PGHOST:-/tmp}
psql -h "$H" -U postgres -q -c "DROP DATABASE IF EXISTS midad_test" -c "CREATE DATABASE midad_test OWNER midad_owner"
psql -h "$H" -U midad_owner -d midad_test -q -c "CREATE SCHEMA midad"
for f in db/migrations/*.sql; do psql -h "$H" -U midad_owner -d midad_test -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null; done
DB=midad_test bash db/tests/integrity_test.sh
