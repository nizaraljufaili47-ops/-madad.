-- دوال المصادقة يملكها midad_owner، والجداول مفروض عليها RLS حتى على المالك (FORCE)،
-- لذلك ترفع الدالة سياق «مدير المنصة» داخلياً لمدة الاستعلام فقط ثم تعيده كما كان.
SET search_path = midad, public;

CREATE OR REPLACE FUNCTION auth_user_memberships(p_user_id uuid)
RETURNS TABLE (institution_id uuid, institution_name text, institution_is_demo boolean,
               role_code text, role_name text, branch_id uuid, branch_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_prev text := coalesce(current_setting('app.platform_admin', true), 'off');
BEGIN
  PERFORM set_config('app.platform_admin', 'on', true);
  RETURN QUERY
  SELECT i.id, i.name_ar, i.is_demo, r.code, r.name_ar, b.id, b.name_ar
    FROM user_memberships m
    JOIN institutions i ON i.id = m.institution_id AND i.is_active
    JOIN roles r ON r.id = m.role_id
    LEFT JOIN branches b ON b.id = m.branch_id
   WHERE m.user_id = p_user_id AND m.is_active
   ORDER BY i.name_ar, r.name_ar;
  PERFORM set_config('app.platform_admin', v_prev, true);
END $$;

CREATE OR REPLACE FUNCTION auth_user_permissions(p_user_id uuid, p_institution_id uuid)
RETURNS TABLE (permission_code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_prev text := coalesce(current_setting('app.platform_admin', true), 'off');
BEGIN
  PERFORM set_config('app.platform_admin', 'on', true);
  RETURN QUERY SELECT DISTINCT rp.permission_code
    FROM user_memberships m JOIN role_permissions rp ON rp.role_id = m.role_id
   WHERE m.user_id = p_user_id AND m.institution_id = p_institution_id AND m.is_active;
  PERFORM set_config('app.platform_admin', v_prev, true);
END $$;

CREATE OR REPLACE FUNCTION auth_user_branch_scope(p_user_id uuid, p_institution_id uuid)
RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_prev text := coalesce(current_setting('app.platform_admin', true), 'off'); v uuid[];
BEGIN
  PERFORM set_config('app.platform_admin', 'on', true);
  SELECT CASE WHEN bool_or(m.branch_id IS NULL) THEN NULL ELSE array_agg(DISTINCT m.branch_id) END INTO v
    FROM user_memberships m WHERE m.user_id = p_user_id AND m.institution_id = p_institution_id AND m.is_active;
  PERFORM set_config('app.platform_admin', v_prev, true);
  RETURN v;
END $$;
