-- المرحلة الأولى
SET search_path = midad, public;

-- العروض تعمل بصلاحيات المستعلِم حتى تخضع لعزل المؤسسات (RLS) ولا تتجاوزه بصلاحية المالك
ALTER VIEW v_dispensable_stock SET (security_invoker = true);
ALTER VIEW v_batch_expiry SET (security_invoker = true);

-- رصيد مجمّع لكل دواء في كل فرع (المتاح للصرف = غير المنتهي وغير المعزول وغير المحجوز)
CREATE OR REPLACE VIEW v_branch_medicine_stock WITH (security_invoker = true) AS
SELECT sb.institution_id, sb.branch_id, b.medicine_id,
       sum(sb.qty_on_hand) AS qty_on_hand,
       sum(sb.qty_on_hand) FILTER (WHERE b.status = 'active' AND b.exp_date >= current_date) - 
         coalesce(sum(sb.qty_reserved) FILTER (WHERE b.status = 'active' AND b.exp_date >= current_date), 0) AS qty_available,
       sum(sb.qty_on_hand) FILTER (WHERE b.exp_date < current_date) AS qty_expired,
       sum(sb.qty_on_hand) FILTER (WHERE b.status IN ('quarantined','recalled')) AS qty_quarantined,
       sum(sb.qty_on_hand * coalesce(b.unit_cost, 0)) AS stock_value,
       min(b.exp_date) FILTER (WHERE sb.qty_on_hand > 0 AND b.exp_date >= current_date) AS nearest_expiry,
       count(DISTINCT b.id) FILTER (WHERE sb.qty_on_hand > 0) AS batch_count
  FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id
 GROUP BY sb.institution_id, sb.branch_id, b.medicine_id;
GRANT SELECT ON v_branch_medicine_stock, v_dispensable_stock, v_batch_expiry TO midad_app;

-- تجاوز FEFO يُوثَّق في سبب الحركة؛ فهرس للبحث السريع برقم التشغيلة والباركود
CREATE INDEX IF NOT EXISTS batches_no_trgm ON batches USING gin (batch_no gin_trgm_ops);
CREATE INDEX IF NOT EXISTS medicines_code_trgm ON medicines USING gin (code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS medicines_generic_trgm ON medicines USING gin (generic_name gin_trgm_ops);
