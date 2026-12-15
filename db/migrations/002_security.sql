-- =====================================================================
--  MIDAD — الأدوار على مستوى قاعدة البيانات + عزل المؤسسات (RLS)
--  midad_owner : يملك الكائنات ويشغّل الترحيلات فقط
--  midad_app   : الحساب الذي يتصل به الخادم؛ لا يملك الجداول فيخضع لـ RLS
-- =====================================================================
SET search_path = midad, public;

-- يُنشأ الدور midad_app مسبقاً بواسطة ops/init-db.sql (يتطلب صلاحية مدير القاعدة)

GRANT USAGE ON SCHEMA midad TO midad_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA midad TO midad_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA midad TO midad_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA midad TO midad_app;

-- دفاتر غير قابلة للتعديل: صلاحية إدراج وقراءة فقط
REVOKE UPDATE, DELETE ON stock_movements, audit_logs, workflow_actions,
                         temperature_readings, batch_status_history FROM midad_app;
-- الأرصدة لا تُكتب إلا عبر الدوال (SECURITY DEFINER)
REVOKE INSERT, UPDATE, DELETE ON stock_balances FROM midad_app;
REVOKE INSERT ON stock_movements FROM midad_app;

-- تفعيل RLS على كل جدول يحمل institution_id
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name, c.is_nullable
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'midad' AND c.column_name = 'institution_id' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.table_name);
    IF r.is_nullable = 'YES' THEN
      EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
        USING (institution_id IS NULL OR institution_id = current_institution() OR is_platform_admin())
        WITH CHECK (institution_id = current_institution() OR is_platform_admin()
                    OR (institution_id IS NULL AND is_platform_admin()))$p$, r.table_name);
    ELSE
      EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
        USING (institution_id = current_institution() OR is_platform_admin())
        WITH CHECK (institution_id = current_institution() OR is_platform_admin())$p$, r.table_name);
    END IF;
  END LOOP;
END $$;

-- جدول المؤسسات نفسه: يرى المستخدم مؤسسته فقط
ALTER TABLE institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE institutions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON institutions
  USING (id = current_institution() OR is_platform_admin())
  WITH CHECK (is_platform_admin());

-- الدوال ذات الامتياز يملكها midad_owner (الذي ينفذ هذا الملف) ولها BYPASS عبر الملكية،
-- لذلك تتحقق داخلياً من institution_id = current_institution().
ALTER TABLE stock_balances NO FORCE ROW LEVEL SECURITY;  -- لتتمكن الدالة المالكة من التحديث
ALTER TABLE stock_movements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_reservations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE batches NO FORCE ROW LEVEL SECURITY;
