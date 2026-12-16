-- يسمح بترحيل الحركات التاريخية (استيراد/بيانات تجريبية) بتاريخها الأصلي من حساب المالك فقط
SET search_path = midad, public;
DROP FUNCTION IF EXISTS post_stock_movement(uuid, uuid, text, numeric, text, text, uuid, uuid, text, boolean);
CREATE OR REPLACE FUNCTION post_stock_movement(
  p_batch_id uuid, p_location_id uuid, p_type text, p_qty_delta numeric,
  p_reason text DEFAULT NULL, p_ref_type text DEFAULT NULL, p_ref_id uuid DEFAULT NULL,
  p_ref_line_id uuid DEFAULT NULL, p_client_request_id text DEFAULT NULL,
  p_consume_reservation boolean DEFAULT false,
  p_performed_at timestamptz DEFAULT NULL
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
  -- التاريخ الرجعي مسموح لترحيل البيانات التاريخية بحساب المالك فقط، وليس من حساب التطبيق
  IF p_performed_at IS NOT NULL AND session_user = 'midad_app' THEN
    RAISE EXCEPTION 'لا يُسمح بتسجيل حركة بتاريخ رجعي من التطبيق' USING ERRCODE = '42501';
  END IF;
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
                               performed_by, client_request_id, performed_at)
  VALUES (v_inst, v_loc.branch_id, p_location_id, p_batch_id, v_batch.medicine_id, p_type,
          p_qty_delta, v_new, v_batch.unit_cost, p_reason, p_ref_type, p_ref_id, p_ref_line_id,
          v_user, p_client_request_id, coalesce(p_performed_at, now()))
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
GRANT EXECUTE ON FUNCTION post_stock_movement(uuid, uuid, text, numeric, text, text, uuid, uuid, text, boolean, timestamptz) TO midad_app;
