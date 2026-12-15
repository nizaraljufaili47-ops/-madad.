# مَدَد MADAD — منصة ذكية لإدارة العمليات الصيدلانية

الإصدار 0.1 — **المرحلة التحضيرية** (الأساس الهندسي + الهوية + الدخول والصلاحيات). وحدات المراحل 1–5 تُبنى تباعاً.

## التشغيل محلياً (بدون Docker)
المتطلبات: Node.js 22، PostgreSQL 16.

```bash
# 1) إنشاء الأدوار والقاعدة (مرة واحدة، بحساب مدير PostgreSQL)
psql -U postgres -v owner_pw="'...'" -v app_pw="'...'" -v backup_pw="'...'" -f ops/init-db.sql
# 2) الإعدادات
cp apps/api/.env.example apps/api/.env   # عدّل كلمات المرور
npm install
# 3) الترحيلات والبيانات الأولية والتجريبية
npm run db:migrate && npm run db:seed      # npm run db:seed -- --no-demo لبيئة الإنتاج
# 4) التشغيل
npm run dev:api     # http://localhost:4000
npm run dev:web     # http://localhost:5173
```

## التشغيل بـ Docker
```bash
cp ops/.env.example ops/.env   # ضع كلمات مرور قوية
docker compose -f ops/docker-compose.yml --env-file ops/.env up -d --build
docker compose -f ops/docker-compose.yml exec api npx tsx src/scripts/seed.ts
```
> ملفات Docker مكتوبة لكنها **لم تُختبر بعد** في بيئة التطوير الحالية (لا يتوفر فيها Docker daemon).

## النشر على Vercel (مع قاعدة Neon PostgreSQL)
1. في Vercel: **Add New → Project** واستورد هذا المستودع (الإعدادات تُقرأ من `vercel.json`).
2. من تبويب **Storage** أنشئ قاعدة **Neon (Postgres)** واربطها بالمشروع؛ تُضاف `DATABASE_URL` و`DATABASE_URL_UNPOOLED` تلقائياً.
3. أضف متغيرات البيئة:
   - `APP_DB_PASSWORD` — كلمة مرور قوية (16 حرفاً فأكثر) لحساب التطبيق `midad_app` الخاضع لـ RLS.
   - `SEED_DEMO` = `true` لإدراج البيانات التجريبية (احذفه في الإنتاج الحقيقي).
   - `DEMO_PASSWORD` — كلمة مرور الحسابات التجريبية.
4. **Deploy**. أثناء البناء يُنشأ دور التطبيق وتُطبَّق الترحيلات والبذر تلقائياً (`npm run vercel-build`).

الخادم نفسه يعمل كدالة Vercel عبر `api/index.ts`. النسخ الاحتياطي في Neon يتم من لوحة Neon (نقاط استعادة زمنية).

## الحسابات التجريبية (للاختبار فقط)
كلمة المرور = قيمة `DEMO_PASSWORD` في إعدادات الخادم.

| البريد | الدور | النطاق |
|---|---|---|
| pharmacist@demo.madad.om | صيدلي | الصيدلية الرئيسية |
| manager@demo.madad.om | مسؤول الصيدلية | الصيدلية الرئيسية |
| admin.inst@demo.madad.om | إدارة المؤسسة | كل فروع المؤسسة |
| receiver@demo.madad.om | الجهة المختصة بالاستلام | التقارير المحالة |
| procurement@demo.madad.om | مسؤول المشتريات | المؤسسة |
| branch@demo.madad.om | مسؤول الفرع | صيدلية العيادات الخارجية |
| sysadmin@demo.madad.om | مدير النظام | المؤسستان التجريبيتان |
| private@demo.madad.om | مسؤول صيدلية (قطاع خاص) | فرع الخوض |

المؤسستان «مستشفى الوادي المرجعي (تجريبي)» و«صيدليات الريف (تجريبي)» افتراضيتان وموسومتان `is_demo`.

## الاختبارات
```bash
bash ops/test-db.sh          # 35 اختبار سلامة لقاعدة البيانات على قاعدة منفصلة midad_test
npm test                     # 14 اختبار تكامل للخادم (مصادقة، جلسات، صلاحيات، عزل)
```

## النسخ الاحتياطي والاستعادة
```bash
BACKUP_DB_URL=postgres://midad_backup:...@host/midad BACKUP_PASSPHRASE=... ops/backup.sh
ADMIN_DB_URL=postgres://postgres:...@host/midad_restore BACKUP_PASSPHRASE=... ops/restore.sh <ملف>.dump.gpg
```
النسخ يتم بحساب قراءة فقط (`midad_backup`) يتجاوز RLS ليشمل كل المؤسسات، مشفّر AES-256، ويُحتفظ بآخر 30 نسخة. الاستعادة بحساب المدير.

## الهيكل
```
apps/api        خادم Fastify (core/ للمصادقة والصلاحيات والتدقيق، modules/ للوحدات)
apps/web        واجهة React + Tailwind (عربية RTL)
packages/shared الصلاحيات والأدوار والقائمة (مصدر واحد للخادم والواجهة)
db/migrations   مخطط PostgreSQL والأمان (RLS) ودوال المصادقة
db/tests        اختبارات سلامة قاعدة البيانات
brand           الشعار بصيغة SVG مستخرج كمتجهات من دليل الهوية دون تعديل
ops             Docker وNginx والنسخ الاحتياطي
```
