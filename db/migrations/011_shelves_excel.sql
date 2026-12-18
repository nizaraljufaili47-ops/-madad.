-- مكان الدواء على الرف (رقم الرف + المستوى + الخانة) لكل فرع، وروابط Excel المباشرة للتقارير
SET search_path = midad, public;

CREATE TABLE IF NOT EXISTS medicine_shelf_slots (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  branch_id      uuid NOT NULL,
  medicine_id    uuid NOT NULL,
  location_id    uuid,
  shelf_no       text NOT NULL CHECK (shelf_no ~ '^[A-Z0-9][A-Z0-9-]{0,11}$'),
  level          smallint NOT NULL CHECK (level BETWEEN 1 AND 12),
  slot           smallint NOT NULL CHECK (slot BETWEEN 1 AND 40),
  note           text CHECK (note IS NULL OR length(note) <= 120),
  updated_by     uuid REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id),
  UNIQUE (branch_id, medicine_id),
  UNIQUE (branch_id, shelf_no, level, slot)
);
CREATE INDEX IF NOT EXISTS medicine_shelf_slots_inst ON medicine_shelf_slots (institution_id, branch_id);
ALTER TABLE medicine_shelf_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE medicine_shelf_slots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON medicine_shelf_slots;
CREATE POLICY tenant_isolation ON medicine_shelf_slots
  USING (institution_id = current_institution() OR is_platform_admin())
  WITH CHECK (institution_id = current_institution() OR is_platform_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON medicine_shelf_slots TO midad_app;

-- رابط Excel مباشر: رمز سري يُحفظ مشفّراً (SHA-256) ويُلغى في أي وقت.
-- يحمل صلاحيات صاحبه وقت كل طلب (تُحسب من جديد)، فلا يتجاوز ما يراه المستخدم داخل المنصة.
CREATE TABLE IF NOT EXISTS report_feed_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  user_id        uuid NOT NULL REFERENCES users(id),
  token_hash     text NOT NULL UNIQUE,
  report_key     text NOT NULL CHECK (length(report_key) BETWEEN 2 AND 40),
  branch_id      uuid,
  period_days    smallint NOT NULL DEFAULT 90 CHECK (period_days BETWEEN 1 AND 730),
  label          text CHECK (label IS NULL OR length(label) <= 80),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT now() + interval '180 days',
  last_used_at   timestamptz,
  use_count      integer NOT NULL DEFAULT 0,
  revoked_at     timestamptz,
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id)
);
CREATE INDEX IF NOT EXISTS report_feed_tokens_user ON report_feed_tokens (user_id, created_at DESC);
ALTER TABLE report_feed_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_feed_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON report_feed_tokens;
CREATE POLICY tenant_isolation ON report_feed_tokens
  USING (institution_id = current_institution() OR is_platform_admin())
  WITH CHECK (institution_id = current_institution() OR is_platform_admin());
GRANT SELECT, INSERT, UPDATE ON report_feed_tokens TO midad_app;

-- قراءة الرمز قبل معرفة المؤسسة (Excel لا يرسل جلسة)، لذلك دالة SECURITY DEFINER بنطاق ضيق جداً
CREATE OR REPLACE FUNCTION use_report_feed_token(p_hash text)
RETURNS TABLE (token_id uuid, user_id uuid, institution_id uuid, report_key text, branch_id uuid, period_days smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_prev text := coalesce(current_setting('app.platform_admin', true), 'off');
BEGIN
  PERFORM set_config('app.platform_admin', 'on', true);
  RETURN QUERY
  UPDATE report_feed_tokens t SET last_used_at = now(), use_count = t.use_count + 1
   WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now()
  RETURNING t.id, t.user_id, t.institution_id, t.report_key, t.branch_id, t.period_days;
  PERFORM set_config('app.platform_admin', v_prev, true);
END $$;
REVOKE ALL ON FUNCTION use_report_feed_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION use_report_feed_token(text) TO midad_app;
