-- المرحلة الخامسة: إنشاء مؤسسة جديدة بأمان، وحماية صلاحيات الأدوار القياسية من التعديل عبر التطبيق
SET search_path = midad, public;

-- لا يعدّل حساب التطبيق صلاحيات الأدوار القياسية أو أدوار مؤسسة أخرى
CREATE OR REPLACE FUNCTION guard_role_permissions() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_role uuid := coalesce(NEW.role_id, OLD.role_id); v_inst uuid;
BEGIN
  IF session_user = 'midad_app' THEN
    SELECT institution_id INTO v_inst FROM roles WHERE id = v_role;
    IF v_inst IS NULL OR v_inst IS DISTINCT FROM current_institution() THEN
      RAISE EXCEPTION 'لا يمكن تعديل صلاحيات الأدوار القياسية' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS role_permissions_guard ON role_permissions;
CREATE TRIGGER role_permissions_guard BEFORE INSERT OR UPDATE OR DELETE ON role_permissions FOR EACH ROW EXECUTE FUNCTION guard_role_permissions();

-- إنشاء مؤسسة صحية جديدة: يتطلب أن يكون المنفذ مدير نظام في مؤسسته الحالية؛ يُنشئ الإعدادات والفرع الرئيسي
-- وقالب موافقات مستقلاً (نسخة قابلة للتخصيص) وعضوية مدير النظام للمنشئ.
CREATE OR REPLACE FUNCTION create_institution(p_code text, p_name text, p_sector text, p_branch_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_user uuid := current_app_user(); v_src uuid := current_institution(); v_id uuid; v_tpl uuid; v_src_tpl uuid; v_role uuid; v_prev text;
BEGIN
  IF v_user IS NULL OR v_src IS NULL OR NOT EXISTS (
      SELECT 1 FROM user_memberships m JOIN roles r ON r.id = m.role_id
       WHERE m.user_id = v_user AND m.institution_id = v_src AND m.is_active AND r.code = 'system_admin') THEN
    RAISE EXCEPTION 'إنشاء المؤسسات لمدير النظام فقط' USING ERRCODE = '42501';
  END IF;
  v_prev := current_setting('app.platform_admin', true);
  PERFORM set_config('app.platform_admin', 'on', true);
  INSERT INTO institutions (code, name_ar, sector) VALUES (p_code, p_name, p_sector) RETURNING id INTO v_id;
  INSERT INTO institution_settings (institution_id) VALUES (v_id);
  INSERT INTO branches (institution_id, code, name_ar, kind) VALUES (v_id, 'MAIN', p_branch_name, 'pharmacy');
  SELECT id INTO v_role FROM roles WHERE institution_id IS NULL AND code = 'system_admin';
  INSERT INTO user_memberships (user_id, institution_id, role_id, branch_id) VALUES (v_user, v_id, v_role, NULL);
  SELECT id INTO v_src_tpl FROM workflow_templates WHERE institution_id = v_src AND doc_type = 'disposal_report' AND is_active;
  IF v_src_tpl IS NOT NULL THEN
    INSERT INTO workflow_templates (institution_id, doc_type, name_ar, version, is_active)
      SELECT v_id, doc_type, name_ar, 1, true FROM workflow_templates WHERE id = v_src_tpl RETURNING id INTO v_tpl;
    INSERT INTO workflow_steps (institution_id, template_id, step_order, code, name_ar, actor_role_code, status_on_enter, status_on_done, can_return, can_reject, required_documents, sla_hours, is_optional)
      SELECT v_id, v_tpl, step_order, code, name_ar, actor_role_code, status_on_enter, status_on_done, can_return, can_reject, required_documents, sla_hours, is_optional
        FROM workflow_steps WHERE template_id = v_src_tpl;
  END IF;
  PERFORM set_config('app.platform_admin', coalesce(v_prev, 'off'), true);
  RETURN v_id;
END $$;
GRANT EXECUTE ON FUNCTION create_institution(text, text, text, text) TO midad_app;
