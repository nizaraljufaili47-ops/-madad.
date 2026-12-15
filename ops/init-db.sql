-- يُنفَّذ مرة واحدة بحساب مدير PostgreSQL. كلمات المرور تُمرَّر كمتغيرات:
-- psql -v owner_pw="'...'" -v app_pw="'...'" -v backup_pw="'...'" -f ops/init-db.sql
CREATE ROLE midad_owner LOGIN PASSWORD :owner_pw;
CREATE ROLE midad_app LOGIN PASSWORD :app_pw;
-- حساب النسخ الاحتياطي: قراءة فقط ويتجاوز RLS لأخذ نسخة كاملة لكل المؤسسات
CREATE ROLE midad_backup LOGIN BYPASSRLS PASSWORD :backup_pw;
GRANT pg_read_all_data TO midad_backup;
CREATE DATABASE midad OWNER midad_owner;
\c midad
CREATE SCHEMA midad AUTHORIZATION midad_owner;
ALTER ROLE midad_app IN DATABASE midad SET search_path = midad, public;
ALTER ROLE midad_app IN DATABASE midad SET timezone = 'Asia/Muscat';
