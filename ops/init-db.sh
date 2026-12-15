#!/bin/bash
# يُنفَّذ تلقائياً عند أول تشغيل لحاوية PostgreSQL
set -e
psql -v ON_ERROR_STOP=1 -U postgres <<SQL
CREATE ROLE midad_owner LOGIN PASSWORD '${OWNER_DB_PASSWORD}';
CREATE ROLE midad_app LOGIN PASSWORD '${APP_DB_PASSWORD}';
CREATE ROLE midad_backup LOGIN BYPASSRLS PASSWORD '${BACKUP_DB_PASSWORD}';
GRANT pg_read_all_data TO midad_backup;
CREATE DATABASE midad OWNER midad_owner;
\c midad
CREATE SCHEMA midad AUTHORIZATION midad_owner;
ALTER ROLE midad_app IN DATABASE midad SET search_path = midad, public;
ALTER ROLE midad_app IN DATABASE midad SET timezone = 'Asia/Muscat';
SQL
