-- المراحل 2–5: فك الحجز، فهارس تشغيلية
SET search_path = midad, public;

-- فك حجز (عند إلغاء تحويل بعد إرساله أو تبقّي كمية محجوزة بعد الاستلام)
CREATE OR REPLACE FUNCTION release_reservation(p_ref_type text, p_ref_line_id uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = midad, public AS $$
DECLARE r stock_reservations%ROWTYPE; v_total numeric := 0;
BEGIN
  FOR r IN SELECT * FROM stock_reservations WHERE ref_type = p_ref_type AND ref_line_id = p_ref_line_id
            AND status = 'active' AND institution_id = current_institution() FOR UPDATE LOOP
    UPDATE stock_balances SET qty_reserved = greatest(qty_reserved - r.qty, 0), version = version + 1
     WHERE batch_id = r.batch_id AND location_id = r.location_id;
    UPDATE stock_reservations SET status = 'released', closed_at = now() WHERE id = r.id;
    v_total := v_total + r.qty;
  END LOOP;
  RETURN v_total;
END $$;

-- إغلاق حجز بعد استهلاكه بحركة صرف/تحويل
CREATE OR REPLACE FUNCTION consume_reservation(p_ref_type text, p_ref_line_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = midad, public AS $$
  UPDATE stock_reservations SET status = 'consumed', closed_at = now()
   WHERE ref_type = p_ref_type AND ref_line_id = p_ref_line_id AND status = 'active' AND institution_id = current_institution();
$$;
GRANT EXECUTE ON FUNCTION release_reservation(text, uuid), consume_reservation(text, uuid) TO midad_app;

CREATE INDEX IF NOT EXISTS disposal_items_report ON disposal_report_items (report_id);
CREATE INDEX IF NOT EXISTS transfer_items_transfer ON transfer_items (transfer_id);
CREATE INDEX IF NOT EXISTS po_items_po ON purchase_order_items (po_id);
CREATE INDEX IF NOT EXISTS recall_actions_recall ON recall_actions (recall_id);
CREATE INDEX IF NOT EXISTS handover_items_h ON shift_handover_items (handover_id);
