-- =====================================================================
--  MIDAD | مَدَد — Smart Pharmaceutical Management Platform
--  Database schema v1 (PostgreSQL 16)
--  مبادئ التصميم:
--   1) كل جدول تشغيلي يحمل institution_id ويخضع لـ Row Level Security.
--   2) المخزون دفتر حركات (Ledger) لا يُعدَّل إلا عبر الدالة post_stock_movement.
--   3) سجلات الحركة والتدقيق غير قابلة للتعديل أو الحذف (Append-only).
--   4) الحالات نصية مقيدة بـ CHECK لتسهيل التطوير، والانتقالات تُفرض في الخادم.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- بحث تقريبي بالأسماء العربية/الإنجليزية

CREATE SCHEMA IF NOT EXISTS midad;
SET search_path = midad, public;

-- ---------------------------------------------------------------------
-- دوال مساعدة لسياق الجلسة (تضبطها طبقة الخادم في بداية كل Transaction)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION current_institution() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.institution_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION current_app_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform_admin', true), 'off') = 'on'
$$;

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'السجل في الجدول % غير قابل للتعديل أو الحذف', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END $$;

-- =====================================================================
-- 1) المؤسسات والفروع والأقسام ومواقع التخزين
-- =====================================================================
CREATE TABLE institutions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE,
  name_ar       text NOT NULL,
  name_en       text,
  sector        text NOT NULL CHECK (sector IN ('government','private','military','other')),
  logo_path     text,
  address       text,
  phone         text,
  email         citext,
  is_demo       boolean NOT NULL DEFAULT false,   -- تمييز البيانات التجريبية
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (   -- صيدلية / مستشفى / مركز / مستودع
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  parent_id      uuid REFERENCES branches(id),
  code           text NOT NULL,
  name_ar        text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('pharmacy','hospital_pharmacy','health_center','warehouse','administration')),
  governorate    text,
  wilayat        text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, code),
  UNIQUE (institution_id, id)          -- لتمكين مفاتيح أجنبية مركّبة تمنع خلط المؤسسات
);

CREATE TABLE departments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  branch_id      uuid NOT NULL,
  name_ar        text NOT NULL,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  UNIQUE (branch_id, name_ar),
  UNIQUE (institution_id, id)
);

CREATE TABLE storage_locations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  branch_id      uuid NOT NULL,
  department_id  uuid,
  code           text NOT NULL,
  name_ar        text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('shelf','room','fridge','freezer','controlled_cabinet','quarantine_area','in_transit')),
  min_temp_c     numeric(5,2),
  max_temp_c     numeric(5,2),
  min_humidity   numeric(5,2),
  max_humidity   numeric(5,2),
  sensor_ref     text,                 -- معرف جهاز قياس مستقبلي (غير مفعّل حتى توفر الربط)
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, department_id) REFERENCES departments(institution_id, id),
  CHECK (min_temp_c IS NULL OR max_temp_c IS NULL OR min_temp_c < max_temp_c),
  UNIQUE (branch_id, code),
  UNIQUE (institution_id, id)
);

-- =====================================================================
-- 2) المستخدمون والأدوار والصلاحيات والجلسات
-- =====================================================================
CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           citext NOT NULL UNIQUE,
  full_name_ar    text NOT NULL,
  phone           text,
  password_hash   text NOT NULL,                 -- Argon2id فقط، لا تُخزَّن كلمات مرور مكشوفة
  is_platform_admin boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  failed_logins   int NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  last_login_at   timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  is_demo         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  code        text PRIMARY KEY,                  -- مثال: inventory.dispense
  module      text NOT NULL,
  name_ar     text NOT NULL
);

CREATE TABLE roles (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid REFERENCES institutions(id),  -- NULL = دور قياسي للمنصة
  code           text NOT NULL,
  name_ar        text NOT NULL,
  is_system      boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (institution_id, code)
);

CREATE TABLE role_permissions (
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);

-- عضوية المستخدم في مؤسسة بدور محدد ونطاق اختياري (فرع)
CREATE TABLE user_memberships (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  role_id        uuid NOT NULL REFERENCES roles(id),
  branch_id      uuid,                           -- NULL = كل فروع المؤسسة
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  UNIQUE NULLS NOT DISTINCT (user_id, institution_id, role_id, branch_id)
);

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  token_hash    text NOT NULL UNIQUE,            -- يُخزَّن Hash الرمز فقط
  institution_id uuid REFERENCES institutions(id),
  ip            inet,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE institution_settings (
  institution_id   uuid PRIMARY KEY REFERENCES institutions(id),
  fefo_policy      text NOT NULL DEFAULT 'enforce' CHECK (fefo_policy IN ('enforce','suggest','off')),
  expiry_warn_days int[] NOT NULL DEFAULT '{30,60,90}',
  default_lead_time_days int NOT NULL DEFAULT 14 CHECK (default_lead_time_days >= 0),
  service_level    numeric(4,3) NOT NULL DEFAULT 0.95 CHECK (service_level > 0.5 AND service_level < 1),
  dead_stock_days  int NOT NULL DEFAULT 90 CHECK (dead_stock_days > 0),
  currency         text NOT NULL DEFAULT 'OMR',
  extra            jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ترقيم المستندات لكل مؤسسة (DSP-2026-00012 ...)
CREATE TABLE document_counters (
  institution_id uuid NOT NULL REFERENCES institutions(id),
  doc_type       text NOT NULL,
  year           int  NOT NULL,
  last_value     int  NOT NULL DEFAULT 0,
  PRIMARY KEY (institution_id, doc_type, year)
);

-- =====================================================================
-- 3) الكتالوج: التصنيفات والأدوية والباركود والموردون
-- =====================================================================
CREATE TABLE categories (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  parent_id      uuid REFERENCES categories(id),
  name_ar        text NOT NULL,
  atc_code       text,
  UNIQUE (institution_id, name_ar),
  UNIQUE (institution_id, id)
);

CREATE TABLE medicines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  category_id     uuid,
  code            text NOT NULL,                 -- رمز داخلي
  name_ar         text NOT NULL,
  name_en         text,
  generic_name    text,
  dosage_form     text NOT NULL,                 -- أقراص، كبسولات، شراب، حقن ...
  strength        text,                          -- 500 mg
  unit            text NOT NULL,                 -- علبة، شريط، أمبولة ...
  pack_size       int CHECK (pack_size IS NULL OR pack_size > 0),
  storage_requirement text NOT NULL DEFAULT 'room' CHECK (storage_requirement IN ('room','cool','fridge','freezer')),
  req_min_temp_c  numeric(5,2),
  req_max_temp_c  numeric(5,2),
  is_controlled   boolean NOT NULL DEFAULT false,
  default_unit_price numeric(12,3) CHECK (default_unit_price IS NULL OR default_unit_price >= 0),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, category_id) REFERENCES categories(institution_id, id),
  UNIQUE (institution_id, code),
  UNIQUE (institution_id, id)
);
CREATE INDEX medicines_name_trgm ON medicines USING gin (name_ar gin_trgm_ops);
CREATE INDEX medicines_name_en_trgm ON medicines USING gin (name_en gin_trgm_ops);

CREATE TABLE medicine_barcodes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  medicine_id    uuid NOT NULL,
  barcode        text NOT NULL,
  symbology      text NOT NULL DEFAULT 'unknown' CHECK (symbology IN ('ean13','ean8','upca','code128','gs1_datamatrix','qr','internal','unknown')),
  gtin           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  UNIQUE (institution_id, barcode)
);

-- إعدادات الدواء على مستوى الفرع: الحد الأدنى، مدة التوريد، مخزون الأمان
CREATE TABLE branch_medicine_settings (
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  min_qty         numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  max_qty         numeric(14,3) CHECK (max_qty IS NULL OR max_qty >= 0),
  safety_stock    numeric(14,3) CHECK (safety_stock IS NULL OR safety_stock >= 0), -- NULL = يُحسب إحصائياً
  lead_time_days  int CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  PRIMARY KEY (branch_id, medicine_id),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id)
);

CREATE TABLE suppliers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  name_ar        text NOT NULL,
  name_en        text,
  cr_number      text,          -- السجل التجاري
  contact_person text,
  phone          text,
  email          citext,
  address        text,
  default_lead_time_days int CHECK (default_lead_time_days IS NULL OR default_lead_time_days >= 0),
  management_notes text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, name_ar),
  UNIQUE (institution_id, id)
);

CREATE TABLE supplier_products (
  institution_id uuid NOT NULL REFERENCES institutions(id),
  supplier_id    uuid NOT NULL,
  medicine_id    uuid NOT NULL,
  unit_price     numeric(12,3) NOT NULL CHECK (unit_price >= 0),
  lead_time_days int CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  supplier_sku   text,
  valid_from     date NOT NULL DEFAULT current_date,
  PRIMARY KEY (supplier_id, medicine_id, valid_from),
  FOREIGN KEY (institution_id, supplier_id) REFERENCES suppliers(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id)
);

-- =====================================================================
-- 4) الدفعات والأرصدة ودفتر الحركات
-- =====================================================================
CREATE TABLE batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  medicine_id     uuid NOT NULL,
  batch_no        text NOT NULL,
  mfg_date        date,
  exp_date        date NOT NULL,
  supplier_id     uuid,
  unit_cost       numeric(12,3) CHECK (unit_cost IS NULL OR unit_cost >= 0),
  qty_received_total numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received_total >= 0),
  first_received_at timestamptz,
  status          text NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active','quarantined','recalled','depleted','disposed')),
  status_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  FOREIGN KEY (institution_id, supplier_id) REFERENCES suppliers(institution_id, id),
  CHECK (mfg_date IS NULL OR mfg_date < exp_date),
  UNIQUE (institution_id, medicine_id, batch_no, exp_date),
  UNIQUE (institution_id, id)
);
CREATE INDEX batches_exp ON batches (institution_id, exp_date) WHERE status IN ('active','quarantined');
CREATE INDEX batches_no ON batches (institution_id, batch_no);

-- رصيد الدفعة في موقع محدد. لا يُعدَّل إلا عبر post_stock_movement
CREATE TABLE stock_balances (
  institution_id uuid NOT NULL REFERENCES institutions(id),
  batch_id       uuid NOT NULL,
  branch_id      uuid NOT NULL,
  location_id    uuid NOT NULL,
  qty_on_hand    numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  qty_reserved   numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  version        bigint NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, location_id),
  CHECK (qty_reserved <= qty_on_hand),
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id)
);
CREATE INDEX stock_balances_branch ON stock_balances (branch_id) WHERE qty_on_hand > 0;

CREATE TABLE stock_movements (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  location_id     uuid NOT NULL,
  batch_id        uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  movement_type   text NOT NULL CHECK (movement_type IN (
                    'opening_balance','receipt','dispense','return_from_patient',
                    'transfer_out','transfer_in','transfer_loss',
                    'disposal','recall_return','count_adjustment',
                    'damage','correction','relocation_out','relocation_in')),
  qty_delta       numeric(14,3) NOT NULL CHECK (qty_delta <> 0),
  balance_after   numeric(14,3) NOT NULL CHECK (balance_after >= 0),
  unit_cost       numeric(12,3),
  reason          text,
  ref_type        text,     -- purchase_receipt | transfer | disposal_receipt | stock_count | recall_action | manual
  ref_id          uuid,
  ref_line_id     uuid,
  performed_by    uuid NOT NULL REFERENCES users(id),
  performed_at    timestamptz NOT NULL DEFAULT now(),
  client_request_id text,   -- مفتاح منع التكرار (Idempotency)
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  CHECK (ref_line_id IS NULL OR ref_type IS NOT NULL)
);
-- يمنع ترحيل سطر المستند نفسه مرتين (مثل تكرار الاستلام)
CREATE UNIQUE INDEX stock_movements_ref_unique
  ON stock_movements (ref_type, ref_line_id, movement_type, location_id)
  WHERE ref_line_id IS NOT NULL;
CREATE UNIQUE INDEX stock_movements_idem
  ON stock_movements (institution_id, client_request_id, batch_id, location_id, movement_type)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX stock_movements_batch ON stock_movements (batch_id, performed_at);
CREATE INDEX stock_movements_med_time ON stock_movements (institution_id, medicine_id, performed_at);
CREATE INDEX stock_movements_branch_time ON stock_movements (branch_id, performed_at);
CREATE TRIGGER stock_movements_immutable BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- مفاتيح عدم التكرار على مستوى العملية الكاملة (طلب API واحد)
CREATE TABLE idempotency_keys (
  institution_id uuid NOT NULL REFERENCES institutions(id),
  key            text NOT NULL,
  operation      text NOT NULL,
  user_id        uuid NOT NULL REFERENCES users(id),
  response       jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id, key)
);

-- حجوزات المخزون (للتحويلات المرسلة وغيرها)
CREATE TABLE stock_reservations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  batch_id       uuid NOT NULL,
  location_id    uuid NOT NULL,
  qty            numeric(14,3) NOT NULL CHECK (qty > 0),
  ref_type       text NOT NULL,
  ref_line_id    uuid NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','consumed','released')),
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  closed_at      timestamptz,
  FOREIGN KEY (batch_id, location_id) REFERENCES stock_balances(batch_id, location_id),
  UNIQUE (ref_type, ref_line_id, location_id)
);

-- ---------------------------------------------------------------------
-- الدالة الوحيدة المسموح لها بتغيير الأرصدة
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION post_stock_movement(
  p_batch_id uuid, p_location_id uuid, p_type text, p_qty_delta numeric,
  p_reason text DEFAULT NULL, p_ref_type text DEFAULT NULL, p_ref_id uuid DEFAULT NULL,
  p_ref_line_id uuid DEFAULT NULL, p_client_request_id text DEFAULT NULL,
  p_consume_reservation boolean DEFAULT false
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE
  v_inst uuid := current_institution();
  v_user uuid := current_app_user();
  v_batch batches%ROWTYPE;
  v_loc storage_locations%ROWTYPE;
  v_bal stock_balances%ROWTYPE;
  v_new numeric;
  v_id bigint;
  v_outbound_sale boolean := p_type IN ('dispense','transfer_out','relocation_out');
BEGIN
  IF v_inst IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'سياق المؤسسة أو المستخدم غير محدد' USING ERRCODE = '42501';
  END IF;
  IF p_qty_delta IS NULL OR p_qty_delta = 0 THEN
    RAISE EXCEPTION 'الكمية يجب ألا تكون صفراً' USING ERRCODE = '22023';
  END IF;
  IF p_type IN ('receipt','transfer_in','return_from_patient','opening_balance','relocation_in') AND p_qty_delta < 0
     OR p_type IN ('dispense','transfer_out','transfer_loss','disposal','recall_return','damage','relocation_out') AND p_qty_delta > 0 THEN
    RAISE EXCEPTION 'اتجاه الكمية لا يتوافق مع نوع الحركة %', p_type USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_batch FROM batches WHERE id = p_batch_id AND institution_id = v_inst FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الدفعة غير موجودة ضمن المؤسسة' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_loc FROM storage_locations WHERE id = p_location_id AND institution_id = v_inst;
  IF NOT FOUND THEN RAISE EXCEPTION 'موقع التخزين غير موجود ضمن المؤسسة' USING ERRCODE = '42501'; END IF;

  -- منع صرف المنتهي أو المعزول أو المسحوب
  IF v_outbound_sale AND p_type = 'dispense' AND v_batch.exp_date < current_date THEN
    RAISE EXCEPTION 'لا يمكن صرف دفعة منتهية الصلاحية (%)', v_batch.batch_no USING ERRCODE = 'P0002';
  END IF;
  IF v_outbound_sale AND v_batch.status IN ('quarantined','recalled','disposed') THEN
    RAISE EXCEPTION 'الدفعة % بحالة % ولا يمكن صرفها أو تحويلها', v_batch.batch_no, v_batch.status USING ERRCODE = 'P0003';
  END IF;
  IF p_type = 'receipt' AND v_batch.status <> 'active' AND v_batch.status <> 'depleted' THEN
    RAISE EXCEPTION 'لا يمكن الاستلام على دفعة بحالة %', v_batch.status USING ERRCODE = 'P0003';
  END IF;

  -- قفل صف الرصيد لمنع التعارض عند التزامن
  INSERT INTO stock_balances (institution_id, batch_id, branch_id, location_id)
  VALUES (v_inst, p_batch_id, v_loc.branch_id, p_location_id)
  ON CONFLICT (batch_id, location_id) DO NOTHING;
  SELECT * INTO v_bal FROM stock_balances WHERE batch_id = p_batch_id AND location_id = p_location_id FOR UPDATE;

  v_new := v_bal.qty_on_hand + p_qty_delta;
  IF v_new < 0 THEN
    RAISE EXCEPTION 'الكمية المطلوبة (%) أكبر من المتاح (%)', abs(p_qty_delta), v_bal.qty_on_hand USING ERRCODE = 'P0004';
  END IF;
  IF p_qty_delta < 0 AND NOT p_consume_reservation
     AND (v_bal.qty_on_hand - v_bal.qty_reserved) < abs(p_qty_delta) THEN
    RAISE EXCEPTION 'الكمية المتاحة غير المحجوزة (%) أقل من المطلوب', v_bal.qty_on_hand - v_bal.qty_reserved USING ERRCODE = 'P0004';
  END IF;

  INSERT INTO stock_movements (institution_id, branch_id, location_id, batch_id, medicine_id, movement_type,
                               qty_delta, balance_after, unit_cost, reason, ref_type, ref_id, ref_line_id,
                               performed_by, client_request_id)
  VALUES (v_inst, v_loc.branch_id, p_location_id, p_batch_id, v_batch.medicine_id, p_type,
          p_qty_delta, v_new, v_batch.unit_cost, p_reason, p_ref_type, p_ref_id, p_ref_line_id,
          v_user, p_client_request_id)
  RETURNING id INTO v_id;

  PERFORM set_config('midad.ledger', 'on', true);
  UPDATE stock_balances
     SET qty_on_hand = v_new,
         qty_reserved = CASE WHEN p_consume_reservation THEN greatest(qty_reserved + p_qty_delta, 0) ELSE qty_reserved END,
         version = version + 1, updated_at = now()
   WHERE batch_id = p_batch_id AND location_id = p_location_id;
  PERFORM set_config('midad.ledger', 'off', true);

  IF p_type IN ('receipt','opening_balance') THEN
    UPDATE batches SET qty_received_total = qty_received_total + p_qty_delta,
                       first_received_at = coalesce(first_received_at, now()),
                       status = CASE WHEN status = 'depleted' THEN 'active' ELSE status END
     WHERE id = p_batch_id;
  END IF;
  RETURN v_id;
END $$;

-- حارس: لا تعديل مباشر لكمية الرصيد خارج الدالة
CREATE OR REPLACE FUNCTION guard_stock_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'لا يمكن حذف أرصدة المخزون' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.qty_on_hand IS DISTINCT FROM OLD.qty_on_hand
     AND coalesce(current_setting('midad.ledger', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'لا يمكن تغيير الكمية مباشرة؛ يجب تسجيل حركة مخزون موثقة' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.qty_on_hand <> 0 THEN
    RAISE EXCEPTION 'الرصيد الافتتاحي يُسجَّل كحركة opening_balance' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_balances_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_balances
  FOR EACH ROW EXECUTE FUNCTION guard_stock_balance();

-- حجز/فك حجز كمية (للتحويلات المرسلة)
CREATE OR REPLACE FUNCTION reserve_stock(p_batch_id uuid, p_location_id uuid, p_qty numeric,
                                         p_ref_type text, p_ref_line_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE v_bal stock_balances%ROWTYPE; v_id uuid; v_batch batches%ROWTYPE;
BEGIN
  SELECT * INTO v_batch FROM batches WHERE id = p_batch_id AND institution_id = current_institution();
  IF NOT FOUND THEN RAISE EXCEPTION 'الدفعة غير موجودة ضمن المؤسسة' USING ERRCODE = '42501'; END IF;
  IF v_batch.status <> 'active' OR v_batch.exp_date < current_date THEN
    RAISE EXCEPTION 'لا يمكن حجز دفعة غير صالحة للصرف' USING ERRCODE = 'P0003';
  END IF;
  SELECT * INTO v_bal FROM stock_balances WHERE batch_id = p_batch_id AND location_id = p_location_id FOR UPDATE;
  IF NOT FOUND OR v_bal.qty_on_hand - v_bal.qty_reserved < p_qty THEN
    RAISE EXCEPTION 'الكمية المتاحة غير كافية للحجز' USING ERRCODE = 'P0004';
  END IF;
  UPDATE stock_balances SET qty_reserved = qty_reserved + p_qty, version = version + 1
   WHERE batch_id = p_batch_id AND location_id = p_location_id;
  INSERT INTO stock_reservations (institution_id, batch_id, location_id, qty, ref_type, ref_line_id, created_by)
  VALUES (current_institution(), p_batch_id, p_location_id, p_qty, p_ref_type, p_ref_line_id, current_app_user())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ترتيب FEFO للدفعات الصالحة للصرف
CREATE OR REPLACE VIEW v_dispensable_stock AS
SELECT sb.institution_id, sb.branch_id, sb.location_id, b.medicine_id, b.id AS batch_id, b.batch_no, b.exp_date,
       sb.qty_on_hand, sb.qty_reserved, (sb.qty_on_hand - sb.qty_reserved) AS qty_available,
       row_number() OVER (PARTITION BY sb.branch_id, b.medicine_id ORDER BY b.exp_date, b.first_received_at) AS fefo_rank
FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id
WHERE b.status = 'active' AND b.exp_date >= current_date AND sb.qty_on_hand - sb.qty_reserved > 0;

-- تصنيف الصلاحية
CREATE OR REPLACE VIEW v_batch_expiry AS
SELECT b.*, (b.exp_date - current_date) AS days_left,
       CASE WHEN b.exp_date < current_date THEN 'expired'
            WHEN b.exp_date <= current_date + 30 THEN 'within_30'
            WHEN b.exp_date <= current_date + 60 THEN 'within_60'
            WHEN b.exp_date <= current_date + 90 THEN 'within_90'
            ELSE 'safe' END AS expiry_bucket,
       coalesce((SELECT sum(qty_on_hand) FROM stock_balances sb WHERE sb.batch_id = b.id), 0) AS qty_on_hand
FROM batches b;

-- =====================================================================
-- 5) الجرد والتسويات
-- =====================================================================
CREATE TABLE stock_counts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  branch_id      uuid NOT NULL,
  number         text NOT NULL,
  scope          text NOT NULL DEFAULT 'full' CHECK (scope IN ('full','partial','cycle')),
  status         text NOT NULL DEFAULT 'in_progress'
                 CHECK (status IN ('in_progress','submitted','approved','posted','cancelled')),
  is_blind       boolean NOT NULL DEFAULT true,      -- إخفاء الكمية النظامية عن العادّ
  started_by     uuid NOT NULL REFERENCES users(id),
  started_at     timestamptz NOT NULL DEFAULT now(),
  approved_by    uuid REFERENCES users(id),
  approved_at    timestamptz,
  notes          text,
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);

CREATE TABLE stock_count_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  count_id       uuid NOT NULL,
  batch_id       uuid NOT NULL,
  location_id    uuid NOT NULL,
  system_qty     numeric(14,3) NOT NULL,             -- لقطة لحظة الجرد
  counted_qty    numeric(14,3) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  variance       numeric(14,3) GENERATED ALWAYS AS (counted_qty - system_qty) STORED,
  variance_reason text,
  counted_by     uuid REFERENCES users(id),
  counted_at     timestamptz,
  FOREIGN KEY (institution_id, count_id) REFERENCES stock_counts(institution_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  UNIQUE (count_id, batch_id, location_id)
);

-- =====================================================================
-- 6) مراقبة ظروف التخزين والعزل
-- =====================================================================
CREATE TABLE temperature_readings (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id),
  location_id    uuid NOT NULL,
  temp_c         numeric(5,2) NOT NULL CHECK (temp_c BETWEEN -80 AND 80),
  humidity       numeric(5,2) CHECK (humidity IS NULL OR humidity BETWEEN 0 AND 100),
  measured_at    timestamptz NOT NULL,
  source         text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','device_import','device_api')),
  recorded_by    uuid REFERENCES users(id),
  is_out_of_range boolean NOT NULL DEFAULT false,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id),
  CHECK (source <> 'manual' OR recorded_by IS NOT NULL),
  CHECK (measured_at <= created_at + interval '5 minutes')   -- لا قراءات بتاريخ مستقبلي
);
CREATE INDEX temp_loc_time ON temperature_readings (location_id, measured_at DESC);
CREATE TRIGGER temperature_readings_immutable BEFORE UPDATE OR DELETE ON temperature_readings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE temperature_excursions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  location_id     uuid NOT NULL,
  started_at      timestamptz NOT NULL,
  ended_at        timestamptz,
  duration_minutes int GENERATED ALWAYS AS (CASE WHEN ended_at IS NULL THEN NULL
                     ELSE (extract(epoch FROM ended_at - started_at) / 60)::int END) STORED,
  min_temp_c      numeric(5,2),
  max_temp_c      numeric(5,2),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_assessment','closed')),
  action_taken    text,
  assessment      text,          -- تقييم المختص
  assessed_by     uuid REFERENCES users(id),
  assessed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  UNIQUE (institution_id, id)
);
CREATE UNIQUE INDEX one_open_excursion_per_location ON temperature_excursions (location_id) WHERE status = 'open';

CREATE TABLE excursion_affected_batches (
  institution_id uuid NOT NULL REFERENCES institutions(id),
  excursion_id   uuid NOT NULL,
  batch_id       uuid NOT NULL,
  qty_at_time    numeric(14,3) NOT NULL,
  decision       text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','released','dispose','return_to_supplier')),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  PRIMARY KEY (excursion_id, batch_id),
  FOREIGN KEY (institution_id, excursion_id) REFERENCES temperature_excursions(institution_id, id),
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id)
);

-- سجل العزل (تاريخ تغيّر حالة الدفعة)
CREATE TABLE batch_status_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id),
  batch_id       uuid NOT NULL,
  from_status    text NOT NULL,
  to_status      text NOT NULL,
  reason         text NOT NULL,
  ref_type       text,
  ref_id         uuid,
  changed_by     uuid NOT NULL REFERENCES users(id),
  changed_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id)
);
CREATE TRIGGER batch_status_history_immutable BEFORE UPDATE OR DELETE ON batch_status_history
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- =====================================================================
-- 7) سير الموافقات القابل للتخصيص (عام لكل المستندات)
-- =====================================================================
CREATE TABLE workflow_templates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  doc_type       text NOT NULL CHECK (doc_type IN ('disposal_report','purchase_order','transfer','stock_count')),
  name_ar        text NOT NULL,
  version        int NOT NULL DEFAULT 1,
  is_active      boolean NOT NULL DEFAULT true,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, doc_type, name_ar, version),
  UNIQUE (institution_id, id)
);
-- قالب نشط واحد لكل نوع مستند في المؤسسة
CREATE UNIQUE INDEX one_active_template ON workflow_templates (institution_id, doc_type) WHERE is_active;

CREATE TABLE workflow_steps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  template_id     uuid NOT NULL,
  step_order      int NOT NULL CHECK (step_order > 0),
  code            text NOT NULL,               -- review / approve / refer_admin / refer_disposal / schedule_pickup / receive / close
  name_ar         text NOT NULL,
  actor_role_code text NOT NULL,               -- الدور المخوّل بتنفيذ الخطوة
  status_on_enter text NOT NULL,               -- الحالة عند الوصول للخطوة
  status_on_done  text NOT NULL,
  can_return      boolean NOT NULL DEFAULT true,
  can_reject      boolean NOT NULL DEFAULT false,
  required_documents text[] NOT NULL DEFAULT '{}',
  sla_hours       int CHECK (sla_hours IS NULL OR sla_hours > 0),
  is_optional     boolean NOT NULL DEFAULT false,
  FOREIGN KEY (institution_id, template_id) REFERENCES workflow_templates(institution_id, id) ON DELETE CASCADE,
  UNIQUE (template_id, step_order),
  UNIQUE (template_id, code)
);

-- سجل الإجراءات على أي مستند (مراجعة، اعتماد، إعادة، إحالة ...)
CREATE TABLE workflow_actions (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id),
  doc_type       text NOT NULL,
  doc_id         uuid NOT NULL,
  step_id        uuid REFERENCES workflow_steps(id),
  action         text NOT NULL CHECK (action IN ('create','submit','start_review','approve','return','reject',
                                                  'refer','schedule_pickup','receive','partial_receive','close','cancel','edit','reopen')),
  from_status    text,
  to_status      text NOT NULL,
  comment        text,
  actor_id       uuid NOT NULL REFERENCES users(id),
  acted_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_actions_doc ON workflow_actions (doc_type, doc_id, acted_at);
CREATE TRIGGER workflow_actions_immutable BEFORE UPDATE OR DELETE ON workflow_actions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- =====================================================================
-- 8) تقارير التخلص من الأدوية
-- =====================================================================
CREATE TABLE disposal_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  department_id   uuid,
  number          text NOT NULL,
  template_id     uuid NOT NULL,
  current_step_id uuid REFERENCES workflow_steps(id),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN (
                    'draft','submitted','under_review','returned','approved','referred',
                    'awaiting_pickup','received','completed','rejected','cancelled')),
  reason_summary  text,
  notes           text,
  prepared_by     uuid NOT NULL REFERENCES users(id),
  prepared_at     timestamptz NOT NULL DEFAULT now(),
  submitted_at    timestamptz,
  reviewed_by     uuid REFERENCES users(id),
  reviewed_at     timestamptz,
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  referred_to     text,                         -- الجهة المحال إليها (نص حر حتى يتم اعتماد قائمة رسمية)
  referred_at     timestamptz,
  pickup_scheduled_at timestamptz,
  received_at     timestamptz,
  closed_at       timestamptz,
  rejection_reason text,
  is_locked       boolean NOT NULL DEFAULT false,   -- يُقفل بعد الاعتماد
  row_version     int NOT NULL DEFAULT 0,           -- Optimistic locking
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, department_id) REFERENCES departments(institution_id, id),
  FOREIGN KEY (institution_id, template_id) REFERENCES workflow_templates(institution_id, id),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);
CREATE INDEX disposal_reports_status ON disposal_reports (institution_id, status);

CREATE TABLE disposal_report_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  report_id       uuid NOT NULL,
  batch_id        uuid NOT NULL,
  location_id     uuid NOT NULL,
  -- لقطة بيانات الدواء وقت التقرير (لثبات التقرير المعتمد حتى لو تغيّر الكتالوج)
  medicine_name   text NOT NULL,
  category_name   text,
  dosage_form     text NOT NULL,
  strength        text,
  unit            text NOT NULL,
  batch_no        text NOT NULL,
  mfg_date        date,
  exp_date        date NOT NULL,
  unit_cost       numeric(12,3),
  qty             numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_received    numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  reason          text NOT NULL CHECK (reason IN ('expired','damaged','temperature_excursion','recalled','contaminated','returned_unusable','other')),
  reason_note     text,
  over_available_justification text,   -- تصحيح موثق عند تجاوز المتاح
  FOREIGN KEY (institution_id, report_id) REFERENCES disposal_reports(institution_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  CHECK (qty_received <= qty),
  UNIQUE (report_id, batch_id, location_id)
);

CREATE TABLE disposal_receipts (   -- عمليات الاستلام من الجهة المختصة (تدعم الاستلام الجزئي)
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  report_id       uuid NOT NULL,
  receiver_org    text NOT NULL,
  receiver_name   text NOT NULL,
  received_at     timestamptz NOT NULL,
  recorded_by     uuid NOT NULL REFERENCES users(id),
  handover_doc_no text,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, report_id) REFERENCES disposal_reports(institution_id, id),
  UNIQUE (institution_id, id)
);

CREATE TABLE disposal_receipt_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  receipt_id      uuid NOT NULL,
  item_id         uuid NOT NULL REFERENCES disposal_report_items(id),
  qty_received    numeric(14,3) NOT NULL CHECK (qty_received > 0),
  variance_note   text,
  FOREIGN KEY (institution_id, receipt_id) REFERENCES disposal_receipts(institution_id, id),
  UNIQUE (receipt_id, item_id)
);

-- =====================================================================
-- 9) التحويل بين الفروع
-- =====================================================================
CREATE TABLE transfers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  number          text NOT NULL,
  from_branch_id  uuid NOT NULL,
  to_branch_id    uuid NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN (
                    'draft','pending_approval','approved','dispatched','partially_received','received','rejected','cancelled')),
  reason          text,
  requested_by    uuid NOT NULL REFERENCES users(id),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  dispatched_by   uuid REFERENCES users(id),
  dispatched_at   timestamptz,
  received_by     uuid REFERENCES users(id),
  received_at     timestamptz,
  rejection_reason text,
  row_version     int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, from_branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, to_branch_id) REFERENCES branches(institution_id, id),
  CHECK (from_branch_id <> to_branch_id),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);

CREATE TABLE transfer_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  transfer_id     uuid NOT NULL,
  batch_id        uuid NOT NULL,
  from_location_id uuid NOT NULL,
  to_location_id  uuid,
  qty_requested   numeric(14,3) NOT NULL CHECK (qty_requested > 0),
  qty_sent        numeric(14,3) CHECK (qty_sent IS NULL OR qty_sent >= 0),
  qty_received    numeric(14,3) CHECK (qty_received IS NULL OR qty_received >= 0),
  variance_reason text,
  FOREIGN KEY (institution_id, transfer_id) REFERENCES transfers(institution_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  CHECK (qty_sent IS NULL OR qty_sent <= qty_requested),
  CHECK (qty_received IS NULL OR qty_sent IS NULL OR qty_received <= qty_sent),
  CHECK (qty_received IS NULL OR qty_received = qty_sent OR variance_reason IS NOT NULL),
  UNIQUE (transfer_id, batch_id, from_location_id)
);

-- =====================================================================
-- 10) المشتريات والتوريد
-- =====================================================================
CREATE TABLE purchase_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  supplier_id     uuid NOT NULL,
  number          text NOT NULL,
  origin          text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','min_level_suggestion','forecast_suggestion')),
  status          text NOT NULL DEFAULT 'new' CHECK (status IN (
                    'new','under_review','approved','sent','partially_received','completed','rejected','cancelled')),
  expected_at     date,
  requested_by    uuid NOT NULL REFERENCES users(id),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  sent_at         timestamptz,
  closed_at       timestamptz,
  rejection_reason text,
  notes           text,
  row_version     int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, supplier_id) REFERENCES suppliers(institution_id, id),
  CHECK (status NOT IN ('rejected','cancelled') OR rejection_reason IS NOT NULL),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);

CREATE TABLE purchase_order_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  po_id           uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  qty_ordered     numeric(14,3) NOT NULL CHECK (qty_ordered > 0),
  unit_price      numeric(12,3) NOT NULL CHECK (unit_price >= 0),
  qty_received    numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  suggestion_basis jsonb,         -- طريقة حساب الاقتراح عند وجوده
  FOREIGN KEY (institution_id, po_id) REFERENCES purchase_orders(institution_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  UNIQUE (po_id, medicine_id),
  UNIQUE (institution_id, id)
);

CREATE TABLE goods_receipts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  po_id           uuid NOT NULL,
  number          text NOT NULL,
  supplier_invoice_no text,
  received_by     uuid NOT NULL REFERENCES users(id),
  received_at     timestamptz NOT NULL DEFAULT now(),
  notes           text,
  FOREIGN KEY (institution_id, po_id) REFERENCES purchase_orders(institution_id, id),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);

CREATE TABLE goods_receipt_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  receipt_id      uuid NOT NULL,
  po_item_id      uuid NOT NULL,
  batch_id        uuid NOT NULL,
  location_id     uuid NOT NULL,
  qty             numeric(14,3) NOT NULL CHECK (qty > 0),
  rejected_qty    numeric(14,3) NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  rejection_note  text,
  FOREIGN KEY (institution_id, receipt_id) REFERENCES goods_receipts(institution_id, id),
  FOREIGN KEY (institution_id, po_item_id) REFERENCES purchase_order_items(institution_id, id),
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  FOREIGN KEY (institution_id, location_id) REFERENCES storage_locations(institution_id, id)
);

-- =====================================================================
-- 11) الأدوية المسحوبة (Recall)
-- =====================================================================
CREATE TABLE recalls (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  number          text NOT NULL,
  notice_ref      text NOT NULL,          -- رقم إشعار السحب من المصدر
  notice_source   text NOT NULL,          -- الجهة المصدرة كما وردت في الإشعار
  notice_date     date NOT NULL,
  medicine_id     uuid NOT NULL,
  batch_numbers   text[] NOT NULL CHECK (cardinality(batch_numbers) > 0),
  severity        text NOT NULL DEFAULT 'unspecified' CHECK (severity IN ('class_1','class_2','class_3','unspecified')),
  instructions    text,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id),
  UNIQUE (institution_id, number),
  UNIQUE (institution_id, id)
);

CREATE TABLE recall_actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  recall_id       uuid NOT NULL,
  batch_id        uuid NOT NULL,
  branch_id       uuid NOT NULL,
  location_id     uuid,
  qty_found       numeric(14,3) NOT NULL CHECK (qty_found >= 0),
  qty_returned    numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_returned >= 0),
  action          text NOT NULL CHECK (action IN ('quarantined','returned_to_supplier','handed_to_authority','destroyed','none_found')),
  notes           text,
  performed_by    uuid NOT NULL REFERENCES users(id),
  performed_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, recall_id) REFERENCES recalls(institution_id, id),
  FOREIGN KEY (institution_id, batch_id) REFERENCES batches(institution_id, id),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  CHECK (qty_returned <= qty_found)
);

-- =====================================================================
-- 12) تسليم واستلام المناوبات
-- =====================================================================
CREATE TABLE shift_handovers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  shift_label     text NOT NULL,          -- صباحية / مسائية / ليلية
  shift_start     timestamptz NOT NULL,
  shift_end       timestamptz NOT NULL,
  handed_by       uuid NOT NULL REFERENCES users(id),
  received_by     uuid REFERENCES users(id),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','acknowledged','accepted')),
  summary         text,
  auto_snapshot   jsonb NOT NULL DEFAULT '{}'::jsonb,   -- لقطة آلية: نواقص، طلبات معلقة، تقارير منتظرة، تنبيهات تخزين
  submitted_at    timestamptz,
  acknowledged_at timestamptz,
  accepted_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  CHECK (shift_end > shift_start),
  CHECK (received_by IS NULL OR received_by <> handed_by),
  UNIQUE (institution_id, id)
);

CREATE TABLE shift_handover_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  handover_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('low_stock','pending_order','pending_report','storage_issue','task','note','incomplete_operation')),
  title           text NOT NULL,
  details         text,
  ref_type        text,
  ref_id          uuid,
  priority        text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
  assignee_id     uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, handover_id) REFERENCES shift_handovers(institution_id, id) ON DELETE CASCADE
);

CREATE TABLE shift_handover_comments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  handover_id     uuid NOT NULL,
  author_id       uuid NOT NULL REFERENCES users(id),
  body            text NOT NULL CHECK (length(body) > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, handover_id) REFERENCES shift_handovers(institution_id, id) ON DELETE CASCADE
);

-- =====================================================================
-- 13) المهام والإشعارات
-- =====================================================================
CREATE TABLE tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid,
  kind            text NOT NULL,              -- review_disposal / approve_po / receive_transfer / temp_excursion / recall / handover ...
  title           text NOT NULL,
  ref_type        text NOT NULL,
  ref_id          uuid NOT NULL,
  assignee_user_id uuid REFERENCES users(id),
  assignee_role_code text,
  due_at          timestamptz,
  priority        text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  completed_by    uuid REFERENCES users(id),
  CHECK (assignee_user_id IS NOT NULL OR assignee_role_code IS NOT NULL)
);
CREATE UNIQUE INDEX tasks_one_open_per_ref ON tasks (ref_type, ref_id, kind) WHERE status = 'open';
CREATE INDEX tasks_assignee ON tasks (institution_id, assignee_user_id, status);

CREATE TABLE notifications (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  kind            text NOT NULL,              -- low_stock / expiry / dead_stock / consumption_spike / seasonal / disposal_* / po_* / transfer_* / temp_excursion / recall
  severity        text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  title           text NOT NULL,
  body            text,
  link            text,
  dedupe_key      text,                        -- يمنع تكرار التنبيه نفسه لنفس المستخدم
  created_at      timestamptz NOT NULL DEFAULT now(),
  read_at         timestamptz
);
CREATE UNIQUE INDEX notifications_dedupe ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notifications_user_unread ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;

-- =====================================================================
-- 14) الاستهلاك والتنبؤ والتحليلات
-- =====================================================================
-- استهلاك يومي مجمّع (صرف فعلي للمرضى/الأقسام فقط، لا يشمل التحويل والتخلص)
CREATE TABLE consumption_daily (
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  day             date NOT NULL,
  qty             numeric(14,3) NOT NULL CHECK (qty >= 0),
  source          text NOT NULL DEFAULT 'ledger' CHECK (source IN ('ledger','historical_import')),
  PRIMARY KEY (branch_id, medicine_id, day),
  FOREIGN KEY (institution_id, branch_id) REFERENCES branches(institution_id, id),
  FOREIGN KEY (institution_id, medicine_id) REFERENCES medicines(institution_id, id)
);
CREATE INDEX consumption_med_day ON consumption_daily (institution_id, medicine_id, day);

CREATE TABLE forecast_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  method          text NOT NULL,             -- sma / holt / seasonal_naive / holt_winters / ml_*
  params          jsonb NOT NULL DEFAULT '{}'::jsonb,
  data_from       date NOT NULL,
  data_to         date NOT NULL,
  horizon_days    int NOT NULL CHECK (horizon_days > 0),
  backtest_metrics jsonb,                    -- MAPE / MAE / تغطية حدود التوقع
  triggered_by    uuid REFERENCES users(id),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  status          text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed')),
  error           text,
  UNIQUE (institution_id, id)
);

CREATE TABLE forecast_results (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  run_id          uuid NOT NULL,
  branch_id       uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  period_start    date NOT NULL,
  period_end      date NOT NULL,
  method          text NOT NULL,
  yhat            numeric(14,3) NOT NULL,
  yhat_lower      numeric(14,3) NOT NULL,
  yhat_upper      numeric(14,3) NOT NULL,
  data_points     int NOT NULL,
  sufficiency     text NOT NULL CHECK (sufficiency IN ('insufficient','limited','adequate','strong')),
  explanation     jsonb NOT NULL,            -- العوامل والبيانات التي استند إليها التوقع
  FOREIGN KEY (institution_id, run_id) REFERENCES forecast_runs(institution_id, id) ON DELETE CASCADE,
  CHECK (yhat_lower <= yhat AND yhat <= yhat_upper),
  UNIQUE (run_id, branch_id, medicine_id, period_start)
);

CREATE TABLE seasonal_profiles (
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid,
  medicine_id     uuid NOT NULL,
  month_indices   numeric(6,3)[] NOT NULL CHECK (cardinality(month_indices) = 12),
  seasonality_strength numeric(5,3) NOT NULL,
  is_seasonal     boolean NOT NULL,
  years_of_data   numeric(4,1) NOT NULL,
  computed_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (institution_id, branch_id, medicine_id)
);

-- مقارنة التوقع بالفعلي بعد انتهاء الفترة (لتحسين النماذج)
CREATE TABLE forecast_evaluations (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  forecast_result_id bigint NOT NULL REFERENCES forecast_results(id),
  actual_qty      numeric(14,3) NOT NULL,
  abs_pct_error   numeric(8,3),
  within_interval boolean NOT NULL,
  evaluated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (forecast_result_id)
);

CREATE TABLE anomaly_alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  branch_id       uuid NOT NULL,
  medicine_id     uuid NOT NULL,
  window_start    date NOT NULL,
  window_end      date NOT NULL,
  observed_qty    numeric(14,3) NOT NULL,
  baseline_mean   numeric(14,3) NOT NULL,
  baseline_std    numeric(14,3) NOT NULL,
  z_score         numeric(8,3) NOT NULL,
  evidence        jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'new' CHECK (status IN ('new','acknowledged','dismissed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, medicine_id, window_start, window_end)
);

-- مصادر بيانات صحية خارجية (بنية فقط؛ غير مفعّلة حتى توفر مصدر رسمي)
CREATE TABLE external_data_sources (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid REFERENCES institutions(id),
  kind            text NOT NULL CHECK (kind IN ('health_statistics','epidemiology','temperature_device','supplier_catalog','government_system')),
  name_ar         text NOT NULL,
  status          text NOT NULL DEFAULT 'not_configured' CHECK (status IN ('not_configured','pending_approval','active','disabled')),
  approval_ref    text,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- لا أسرار هنا؛ الأسرار في متغيرات البيئة
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 15) المساعد الذكي
-- =====================================================================
CREATE TABLE assistant_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  title           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, id)
);

CREATE TABLE assistant_messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  conversation_id uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('user','assistant','tool')),
  content         text NOT NULL,
  tool_name       text,
  tool_args       jsonb,
  data_sources    jsonb,                 -- الجداول والفترة التي بُني عليها الرد
  engine          text NOT NULL DEFAULT 'rules' CHECK (engine IN ('rules','llm')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (institution_id, conversation_id) REFERENCES assistant_conversations(institution_id, id) ON DELETE CASCADE
);

-- =====================================================================
-- 16) المرفقات وسجل التدقيق
-- =====================================================================
CREATE TABLE attachments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  owner_type      text NOT NULL,          -- disposal_report / recall / temperature_excursion / goods_receipt ...
  owner_id        uuid NOT NULL,
  file_name       text NOT NULL,
  mime_type       text NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png','image/webp',
                     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/csv')),
  size_bytes      bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  sha256          text NOT NULL,
  storage_key     text NOT NULL UNIQUE,   -- مسار خارج مجلد الويب، يُقدَّم عبر الخادم بعد التحقق من الصلاحية
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX attachments_owner ON attachments (owner_type, owner_id);

CREATE TABLE audit_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id  uuid REFERENCES institutions(id),
  actor_id        uuid REFERENCES users(id),
  action          text NOT NULL,          -- login / login_failed / create / update / approve / dispense ...
  entity_type     text NOT NULL,
  entity_id       text,
  before_data     jsonb,
  after_data      jsonb,
  ip              inet,
  user_agent      text,
  request_id      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity ON audit_logs (entity_type, entity_id, created_at);
CREATE INDEX audit_inst_time ON audit_logs (institution_id, created_at DESC);
CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- =====================================================================
-- 17) updated_at triggers
-- =====================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['institutions','branches','users','medicines','suppliers','batches',
                           'disposal_reports','transfers','purchase_orders'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()', t, t);
  END LOOP;
END $$;

-- منع تعديل تقرير تخلص مقفل (معتمد) إلا لتغيير الحالة عبر سير العمل
CREATE OR REPLACE FUNCTION guard_locked_disposal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'لا يمكن حذف تقرير تخلص بعد إرساله' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.is_locked AND (NEW.branch_id, NEW.department_id, NEW.notes, NEW.reason_summary, NEW.prepared_by)
       IS DISTINCT FROM (OLD.branch_id, OLD.department_id, OLD.notes, OLD.reason_summary, OLD.prepared_by) THEN
    RAISE EXCEPTION 'التقرير معتمد ومقفل؛ لا يمكن تعديل بياناته' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER disposal_reports_guard BEFORE UPDATE OR DELETE ON disposal_reports
  FOR EACH ROW EXECUTE FUNCTION guard_locked_disposal();

CREATE OR REPLACE FUNCTION guard_locked_disposal_items() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_locked boolean;
BEGIN
  SELECT is_locked INTO v_locked FROM disposal_reports
   WHERE id = coalesce(NEW.report_id, OLD.report_id);
  IF v_locked THEN
    IF TG_OP = 'UPDATE' AND (NEW.qty, NEW.batch_id, NEW.reason) IS NOT DISTINCT FROM (OLD.qty, OLD.batch_id, OLD.reason) THEN
      RETURN NEW;   -- يُسمح فقط بتحديث qty_received أثناء الاستلام
    END IF;
    RAISE EXCEPTION 'لا يمكن تعديل بنود تقرير معتمد' USING ERRCODE = 'P0001';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER disposal_items_guard BEFORE INSERT OR UPDATE OR DELETE ON disposal_report_items
  FOR EACH ROW EXECUTE FUNCTION guard_locked_disposal_items();
