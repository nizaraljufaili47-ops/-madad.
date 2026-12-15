-- دوال المصادقة: تُقرأ قبل تحديد سياق المؤسسة، لذلك SECURITY DEFINER بنطاق ضيق جداً
SET search_path = midad, public;

CREATE OR REPLACE FUNCTION auth_user_memberships(p_user_id uuid)
RETURNS TABLE (institution_id uuid, institution_name text, institution_is_demo boolean,
               role_code text, role_name text, branch_id uuid, branch_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = midad, public AS $$
  SELECT i.id, i.name_ar, i.is_demo, r.code, r.name_ar, b.id, b.name_ar
    FROM user_memberships m
    JOIN institutions i ON i.id = m.institution_id AND i.is_active
    JOIN roles r ON r.id = m.role_id
    LEFT JOIN branches b ON b.id = m.branch_id
   WHERE m.user_id = p_user_id AND m.is_active
   ORDER BY i.name_ar, r.name_ar
$$;

CREATE OR REPLACE FUNCTION auth_user_permissions(p_user_id uuid, p_institution_id uuid)
RETURNS TABLE (permission_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = midad, public AS $$
  SELECT DISTINCT rp.permission_code
    FROM user_memberships m JOIN role_permissions rp ON rp.role_id = m.role_id
   WHERE m.user_id = p_user_id AND m.institution_id = p_institution_id AND m.is_active
$$;

-- نطاق الفروع: NULL يعني كل الفروع
CREATE OR REPLACE FUNCTION auth_user_branch_scope(p_user_id uuid, p_institution_id uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = midad, public AS $$
  SELECT CASE WHEN bool_or(m.branch_id IS NULL) THEN NULL ELSE array_agg(DISTINCT m.branch_id) END
    FROM user_memberships m WHERE m.user_id = p_user_id AND m.institution_id = p_institution_id AND m.is_active
$$;

REVOKE ALL ON FUNCTION auth_user_memberships(uuid), auth_user_permissions(uuid, uuid), auth_user_branch_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_user_memberships(uuid), auth_user_permissions(uuid, uuid), auth_user_branch_scope(uuid, uuid) TO midad_app;

CREATE TABLE IF NOT EXISTS login_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email citext NOT NULL, ip inet, success boolean NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON login_attempts TO midad_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA midad TO midad_app;

-- جدول الجلسات بنية تحتية للمصادقة يُقرأ قبل تحديد المؤسسة؛ يصل إليه الخادم فقط
DROP POLICY IF EXISTS tenant_isolation ON sessions;
ALTER TABLE sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions DISABLE ROW LEVEL SECURITY;
