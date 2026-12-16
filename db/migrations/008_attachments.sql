-- المرفقات تُحفظ داخل قاعدة البيانات (الاستضافة السحابية لا توفر قرصاً دائماً). التطبيق يحد الملف بـ3 ميغابايت؛ القيد هنا 5 كحد أقصى مطلق.
SET search_path = midad, public;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS label text;
CREATE TABLE IF NOT EXISTS attachment_blobs (
  attachment_id  uuid PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id),
  data           bytea NOT NULL
);
ALTER TABLE attachment_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachment_blobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON attachment_blobs
  USING (institution_id = current_institution() OR is_platform_admin())
  WITH CHECK (institution_id = current_institution() OR is_platform_admin());
GRANT SELECT, INSERT, DELETE ON attachment_blobs TO midad_app;
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_size_bytes_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_size_bytes_check CHECK (size_bytes > 0 AND size_bytes <= 5242880);
