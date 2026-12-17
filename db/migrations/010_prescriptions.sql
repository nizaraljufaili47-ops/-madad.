-- تصنيف الوصفة لكل دواء + سجل الصرف بوصفة طبية
SET search_path = midad, public;
ALTER TABLE medicines ADD COLUMN IF NOT EXISTS rx_class text NOT NULL DEFAULT 'prescription'
  CHECK (rx_class IN ('otc', 'prescription', 'controlled'));
-- تحديث البيانات الموجودة يتطلب تجاوز عزل المؤسسات أثناء الترحيل فقط
SELECT set_config('app.platform_admin', 'on', false);
UPDATE medicines SET rx_class = 'controlled' WHERE is_controlled AND rx_class <> 'controlled';
-- تصنيف مبدئي لأدوية العرض التجريبي فقط (قابل للتعديل من الصيدلي المسؤول)
UPDATE medicines m SET rx_class = 'otc' FROM institutions i
 WHERE i.id = m.institution_id AND i.is_demo AND m.rx_class = 'prescription'
   AND m.code IN ('PAR500','IBU400','LOR10','CET5S','ORS','DICGEL','FES200','ASP81','HYD1C','LAC');
SELECT set_config('app.platform_admin', 'off', false);
CREATE INDEX IF NOT EXISTS medicines_rx_class_idx ON medicines (institution_id, rx_class);

CREATE TABLE IF NOT EXISTS dispense_prescriptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  branch_id      uuid NOT NULL,
  medicine_id    uuid NOT NULL,
  dispense_ref   uuid NOT NULL,
  rx_class       text NOT NULL CHECK (rx_class IN ('prescription', 'controlled')),
  rx_number      text NOT NULL CHECK (length(rx_number) BETWEEN 1 AND 60),
  prescriber     text NOT NULL CHECK (length(prescriber) BETWEEN 2 AND 120),
  issuer         text,
  rx_date        date,
  patient_ref    text,
  qty            numeric(14,3) NOT NULL CHECK (qty > 0),
  dispensed_by   uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id)
);
CREATE INDEX IF NOT EXISTS dispense_prescriptions_idx ON dispense_prescriptions (institution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS dispense_prescriptions_rx_idx ON dispense_prescriptions (institution_id, rx_number);
ALTER TABLE dispense_prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispense_prescriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dispense_prescriptions
  USING (institution_id = current_institution() OR is_platform_admin())
  WITH CHECK (institution_id = current_institution() OR is_platform_admin());
-- سجل الصرف بوصفة لا يُعدّل ولا يُحذف
GRANT SELECT, INSERT ON dispense_prescriptions TO midad_app;
