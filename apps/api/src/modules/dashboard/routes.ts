import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

// كل رقم هنا محسوب من قاعدة البيانات لحظة الطلب ضمن نطاق المستخدم
export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/api/dashboard', { preHandler: authenticate }, async (req) => {
    requirePermission(req, 'dashboard.view');
    const { branchId } = z.object({ branchId: uuid.optional() }).parse(req.query);
    const b = pickBranch(req, branchId);
    const scope = b ? [b] : req.auth!.branchScope;
    const inScope = (col: string) => scope ? sql`${sql.ref(col)} = ANY(${scope}::uuid[])` : sql`true`;
    return withTenant(tenant(req), async (tx) => {
      const k = (await sql<any>`
        WITH s AS (SELECT * FROM midad.v_branch_medicine_stock WHERE ${inScope('branch_id')}),
             m AS (SELECT medicine_id, sum(min_qty) min_qty FROM midad.branch_medicine_settings WHERE ${inScope('branch_id')} GROUP BY 1),
             agg AS (SELECT s.medicine_id, sum(qty_available) avail FROM s GROUP BY 1)
        SELECT
          (SELECT count(*)::int FROM midad.medicines WHERE is_active) AS medicines,
          (SELECT count(DISTINCT medicine_id)::int FROM s WHERE qty_on_hand > 0) AS medicines_in_stock,
          (SELECT coalesce(sum(batch_count),0)::int FROM s) AS batches,
          (SELECT coalesce(sum(stock_value),0) FROM s) AS stock_value,
          (SELECT count(*)::int FROM m LEFT JOIN agg ON agg.medicine_id = m.medicine_id WHERE coalesce(agg.avail,0) <= m.min_qty AND m.min_qty > 0) AS low_stock,
          (SELECT count(*)::int FROM m LEFT JOIN agg ON agg.medicine_id = m.medicine_id WHERE coalesce(agg.avail,0) = 0 AND m.min_qty > 0) AS out_of_stock`.execute(tx)).rows[0];
      const exp = (await sql<any>`
        SELECT CASE WHEN b.exp_date < current_date THEN 'expired' WHEN b.exp_date <= current_date + 30 THEN 'within_30'
                    WHEN b.exp_date <= current_date + 60 THEN 'within_60' WHEN b.exp_date <= current_date + 90 THEN 'within_90' ELSE 'safe' END AS bucket,
               count(DISTINCT b.id)::int AS batches, sum(sb.qty_on_hand * coalesce(b.unit_cost,0)) AS value
          FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id
         WHERE sb.qty_on_hand > 0 AND ${inScope('sb.branch_id')} GROUP BY 1`.execute(tx)).rows;
      const quarantine = (await sql<any>`SELECT count(DISTINCT b.id)::int n, coalesce(sum(sb.qty_on_hand * coalesce(b.unit_cost,0)),0) value
          FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id WHERE sb.qty_on_hand > 0 AND b.status IN ('quarantined','recalled') AND ${inScope('sb.branch_id')}`.execute(tx)).rows[0];
      const excursions = (await sql<any>`SELECT count(*)::int n FROM midad.temperature_excursions e JOIN midad.storage_locations l ON l.id = e.location_id
          WHERE e.status <> 'closed' AND ${inScope('l.branch_id')}`.execute(tx)).rows[0];
      const waste = (await sql<any>`SELECT coalesce(sum(-qty_delta * coalesce(unit_cost,0)),0) value, coalesce(sum(-qty_delta),0) qty
          FROM midad.stock_movements WHERE (movement_type IN ('disposal','damage','transfer_loss') OR (movement_type = 'count_adjustment' AND qty_delta < 0)) AND performed_at >= date_trunc('year', now()) AND ${inScope('branch_id')}`.execute(tx)).rows[0];
      const daily = (await sql<any>`SELECT d::date AS day, coalesce(sum(-mv.qty_delta),0) AS qty
          FROM generate_series(current_date - 29, current_date, interval '1 day') d
          LEFT JOIN midad.stock_movements mv ON mv.movement_type = 'dispense' AND (mv.performed_at AT TIME ZONE 'Asia/Muscat')::date = d::date AND ${inScope('mv.branch_id')}
          GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
      const lowList = (await sql<any>`
        WITH m AS (SELECT medicine_id, sum(min_qty) min_qty FROM midad.branch_medicine_settings WHERE ${inScope('branch_id')} GROUP BY 1),
             a AS (SELECT medicine_id, sum(qty_available) avail FROM midad.v_branch_medicine_stock WHERE ${inScope('branch_id')} GROUP BY 1)
        SELECT md.id, md.name_ar, md.unit, coalesce(a.avail,0) AS available, m.min_qty FROM m JOIN midad.medicines md ON md.id = m.medicine_id
          LEFT JOIN a ON a.medicine_id = m.medicine_id WHERE coalesce(a.avail,0) <= m.min_qty AND m.min_qty > 0
         ORDER BY coalesce(a.avail,0) / nullif(m.min_qty,0) ASC LIMIT 8`.execute(tx)).rows;
      const expList = (await sql<any>`SELECT b.id, md.id AS medicine_id, md.name_ar, b.batch_no, b.exp_date, (b.exp_date - current_date) AS days_left, sum(sb.qty_on_hand) qty, md.unit
          FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines md ON md.id = b.medicine_id
         WHERE sb.qty_on_hand > 0 AND b.exp_date >= current_date AND b.exp_date <= current_date + 90 AND ${inScope('sb.branch_id')}
         GROUP BY b.id, md.id ORDER BY b.exp_date LIMIT 8`.execute(tx)).rows;
      const recent = (await sql<any>`SELECT mv.id, mv.movement_type, mv.qty_delta, mv.performed_at, md.name_ar, b.batch_no, u.full_name_ar user_name
          FROM midad.stock_movements mv JOIN midad.medicines md ON md.id = mv.medicine_id JOIN midad.batches b ON b.id = mv.batch_id JOIN midad.users u ON u.id = mv.performed_by
         WHERE ${inScope('mv.branch_id')} ORDER BY mv.performed_at DESC, mv.id DESC LIMIT 8`.execute(tx)).rows;
      const ops = (await sql<any>`SELECT
          (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int n FROM midad.disposal_reports WHERE ${inScope('branch_id')} GROUP BY 1) x) disposal,
          (SELECT count(*)::int FROM midad.purchase_orders WHERE status IN ('new','under_review','approved','sent','partially_received') AND ${inScope('branch_id')}) open_pos,
          (SELECT count(*)::int FROM midad.transfers WHERE status IN ('pending_approval','approved','dispatched','partially_received') AND (${scope}::uuid[] IS NULL OR from_branch_id = ANY(${scope}::uuid[]) OR to_branch_id = ANY(${scope}::uuid[]))) open_transfers,
          (SELECT count(*)::int FROM midad.recalls WHERE status <> 'closed') open_recalls`.execute(tx)).rows[0];
      // الهدر المحتمل: كميات ستنتهي قبل استهلاكها بمعدل آخر 90 يوماً (FEFO)
      const pot = (await sql<any>`WITH rate AS (SELECT branch_id, medicine_id, sum(qty)/90.0 d FROM midad.consumption_daily WHERE day >= current_date - 90 GROUP BY 1,2),
          x AS (SELECT sb.branch_id, b.medicine_id, b.exp_date, b.unit_cost, sum(sb.qty_on_hand - sb.qty_reserved) q FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id AND b.status = 'active'
                 WHERE sb.qty_on_hand > 0 AND b.exp_date >= current_date AND ${inScope('sb.branch_id')} GROUP BY 1,2,3,4),
          y AS (SELECT x.*, coalesce(rate.d,0) * (x.exp_date - current_date) cap, sum(x.q) OVER (PARTITION BY x.branch_id, x.medicine_id ORDER BY x.exp_date) cum FROM x LEFT JOIN rate USING (branch_id, medicine_id))
        SELECT coalesce(round(sum(greatest(0, least(q, cum - cap)) * coalesce(unit_cost,0)),3),0) value, coalesce(sum(greatest(0, least(q, cum - cap))),0) qty FROM y`.execute(tx)).rows[0];
      const monthly = (await sql<any>`SELECT to_char(m, 'YYYY-MM') AS month,
          coalesce((SELECT sum(qty) FROM midad.consumption_daily c WHERE date_trunc('month', c.day) = m AND ${inScope('c.branch_id')}),0) consumption,
          coalesce((SELECT sum(-qty_delta*coalesce(unit_cost,0)) FROM midad.stock_movements mv WHERE date_trunc('month', mv.performed_at) = m AND (mv.movement_type IN ('disposal','damage','transfer_loss') OR (mv.movement_type='count_adjustment' AND mv.qty_delta<0)) AND ${inScope('mv.branch_id')}),0) waste_value,
          coalesce((SELECT sum(-qty_delta) FROM midad.stock_movements mv WHERE date_trunc('month', mv.performed_at) = m AND mv.movement_type = 'receipt' AND ${inScope('mv.branch_id')}) * -1,0) received
        FROM generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month') m ORDER BY 1`.execute(tx)).rows;
      const fc = (await sql<any>`SELECT to_char(period_start,'YYYY-MM') AS month, round(sum(yhat)) yhat, round(sum(yhat_lower)) lo, round(sum(yhat_upper)) hi FROM midad.forecast_results
          WHERE run_id = (SELECT id FROM midad.forecast_runs WHERE status = 'succeeded' ORDER BY finished_at DESC LIMIT 1) AND ${inScope('branch_id')} GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
      return { branchId: b, operations: { ...ops, waste_potential_value: pot.value, waste_potential_qty: pot.qty }, monthly, forecast: fc, kpis: { ...k, quarantined_batches: quarantine.n, quarantined_value: quarantine.value, open_excursions: excursions.n,
        waste_value_ytd: waste.value, waste_qty_ytd: waste.qty }, expiry: exp, dailyDispense: daily, lowStock: lowList, expiringSoon: expList, recentMovements: recent,
        generatedAt: new Date().toISOString() };
    });
  });
}
