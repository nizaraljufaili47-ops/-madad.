// مركز التقارير: 19 تقريراً كما في القسم «سابعاً». كل تقرير يُعرض على الشاشة ويُطبع (PDF عبر الطباعة) ويُصدّر Excel وCSV.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { isoDate, pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';
import { send } from './routes.js';

type Col = { key: string; header: string; width?: number };
interface Ctx { scope: string[] | null; from: string; to: string; req: FastifyRequest }
interface Def { key: string; title: string; group: string; desc: string; perms: string[]; period: boolean; cols: Col[]; run: (tx: Transaction<any>, c: Ctx) => Promise<any[]> }
const inScope = (col: string, s: string[] | null) => (s ? sql`${sql.ref(col)} = ANY(${s}::uuid[])` : sql`true`);
const rows = async (tx: Transaction<any>, q: any) => (await q.execute(tx)).rows;
const MOVE: Record<string, string> = { opening_balance: 'رصيد افتتاحي', receipt: 'استلام', dispense: 'صرف', return_from_patient: 'إرجاع من مريض', transfer_out: 'تحويل صادر', transfer_in: 'تحويل وارد',
  transfer_loss: 'فقد تحويل', disposal: 'تخلص', recall_return: 'إرجاع مسحوب', count_adjustment: 'تسوية جرد', damage: 'تالف', correction: 'تصحيح' };
const DSP: Record<string, string> = { draft: 'مسودة', submitted: 'مرسل', under_review: 'قيد المراجعة', returned: 'معاد للتعديل', approved: 'معتمد', referred: 'محال', awaiting_pickup: 'بانتظار الاستلام', received: 'مستلم', completed: 'مكتمل', rejected: 'مرفوض', cancelled: 'ملغى' };
const REASON: Record<string, string> = { expired: 'منتهي الصلاحية', damaged: 'تالف', temperature_excursion: 'انحراف حراري', recalled: 'مسحوب', contaminated: 'ملوث', returned_unusable: 'مرتجع غير صالح', other: 'أخرى' };
const PO: Record<string, string> = { new: 'جديد', under_review: 'قيد المراجعة', approved: 'معتمد', sent: 'مرسل', partially_received: 'استلام جزئي', completed: 'مكتمل', rejected: 'مرفوض', cancelled: 'ملغى' };
const TRF: Record<string, string> = { pending_approval: 'بانتظار الموافقة', approved: 'معتمد', dispatched: 'مرسل', partially_received: 'استلام جزئي', received: 'مستلم', rejected: 'مرفوض', cancelled: 'ملغى' };
const map = (r: any[], k: string, m: Record<string, string>) => r.map((x) => ({ ...x, [k]: m[x[k]] ?? x[k] }));

export const REPORTS: Def[] = [
  { key: 'inventory', group: 'المخزون', title: 'المخزون الحالي', desc: 'الرصيد لكل دفعة وموقع مع القيمة والحالة', perms: ['reports.view'], period: false,
    cols: [{ key: 'code', header: 'الرمز', width: 10 }, { key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'category', header: 'التصنيف', width: 18 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'location', header: 'الموقع', width: 16 },
      { key: 'batch_no', header: 'التشغيلة' }, { key: 'exp_date', header: 'الانتهاء', width: 12 }, { key: 'qty', header: 'الكمية', width: 10 }, { key: 'reserved', header: 'محجوز', width: 9 }, { key: 'unit', header: 'الوحدة', width: 9 }, { key: 'value', header: 'القيمة ر.ع', width: 11 }, { key: 'status', header: 'الحالة', width: 10 }],
    run: (tx, c) => rows(tx, sql`SELECT m.code, m.name_ar, cat.name_ar category, br.name_ar branch, l.name_ar location, b.batch_no, b.exp_date::text exp_date, sb.qty_on_hand qty, sb.qty_reserved reserved, m.unit,
        round(sb.qty_on_hand * coalesce(b.unit_cost,0),3) value, CASE b.status WHEN 'active' THEN 'نشطة' WHEN 'quarantined' THEN 'معزولة' WHEN 'recalled' THEN 'مسحوبة' ELSE b.status END status
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id LEFT JOIN midad.categories cat ON cat.id = m.category_id
      JOIN midad.branches br ON br.id = sb.branch_id JOIN midad.storage_locations l ON l.id = sb.location_id WHERE sb.qty_on_hand > 0 AND ${inScope('sb.branch_id', c.scope)} ORDER BY m.name_ar, b.exp_date`) },
  { key: 'movements', group: 'المخزون', title: 'حركة الأدوية', desc: 'كل حركات الاستلام والصرف والتحويل والتخلص في الفترة', perms: ['reports.view'], period: true,
    cols: [{ key: 'at', header: 'الوقت', width: 17 }, { key: 'type', header: 'النوع', width: 12 }, { key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'batch_no', header: 'التشغيلة' }, { key: 'branch', header: 'الفرع', width: 20 },
      { key: 'qty', header: 'الكمية', width: 9 }, { key: 'balance', header: 'الرصيد بعد', width: 10 }, { key: 'reason', header: 'السبب/المرجع', width: 28 }, { key: 'user_name', header: 'المستخدم', width: 18 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT to_char(mv.performed_at, 'YYYY-MM-DD HH24:MI') at, mv.movement_type type, m.name_ar, b.batch_no, br.name_ar branch, mv.qty_delta qty, mv.balance_after balance, mv.reason, u.full_name_ar user_name
      FROM midad.stock_movements mv JOIN midad.medicines m ON m.id = mv.medicine_id JOIN midad.batches b ON b.id = mv.batch_id JOIN midad.branches br ON br.id = mv.branch_id JOIN midad.users u ON u.id = mv.performed_by
      WHERE mv.performed_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('mv.branch_id', c.scope)} ORDER BY mv.performed_at DESC LIMIT 50000`), 'type', MOVE) },
  { key: 'consumption_monthly', group: 'المخزون', title: 'الاستهلاك الشهري', desc: 'الكميات المصروفة لكل دواء وفرع وشهر', perms: ['reports.view'], period: true,
    cols: [{ key: 'month', header: 'الشهر', width: 10 }, { key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'qty', header: 'الكمية المصروفة', width: 14 }, { key: 'unit', header: 'الوحدة', width: 9 },
      { key: 'ops', header: 'عمليات الصرف', width: 12 }, { key: 'value', header: 'القيمة ر.ع', width: 12 }],
    run: (tx, c) => rows(tx, sql`SELECT to_char(mv.performed_at, 'YYYY-MM') AS month, m.name_ar, br.name_ar branch, sum(-mv.qty_delta) qty, m.unit, count(*)::int ops, round(sum(-mv.qty_delta * coalesce(mv.unit_cost,0)),3) value
      FROM midad.stock_movements mv JOIN midad.medicines m ON m.id = mv.medicine_id JOIN midad.branches br ON br.id = mv.branch_id
      WHERE mv.movement_type = 'dispense' AND mv.performed_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('mv.branch_id', c.scope)} GROUP BY 1,2,3,5 ORDER BY 1 DESC, 4 DESC`) },
  { key: 'expiring', group: 'الصلاحية', title: 'الأدوية القريبة من الانتهاء', desc: 'تنتهي خلال 90 يوماً مرتبة بالأقرب', perms: ['reports.view', 'expiry.view'], period: false,
    cols: [{ key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'batch_no', header: 'التشغيلة' }, { key: 'exp_date', header: 'الانتهاء', width: 12 }, { key: 'days_left', header: 'الأيام المتبقية', width: 12 },
      { key: 'qty', header: 'الكمية', width: 9 }, { key: 'unit', header: 'الوحدة', width: 9 }, { key: 'value', header: 'القيمة ر.ع', width: 11 }],
    run: (tx, c) => rows(tx, sql`SELECT m.name_ar, br.name_ar branch, b.batch_no, b.exp_date::text exp_date, (b.exp_date - current_date) days_left, sum(sb.qty_on_hand) qty, m.unit, round(sum(sb.qty_on_hand*coalesce(b.unit_cost,0)),3) value
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id
      WHERE sb.qty_on_hand > 0 AND b.exp_date BETWEEN current_date AND current_date + 90 AND ${inScope('sb.branch_id', c.scope)} GROUP BY 1,2,3,4,5,7 ORDER BY 4`) },
  { key: 'expired', group: 'الصلاحية', title: 'الأدوية المنتهية', desc: 'دفعات منتهية ما زالت في المخزون بانتظار التخلص', perms: ['reports.view', 'expiry.view'], period: false,
    cols: [{ key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'batch_no', header: 'التشغيلة' }, { key: 'exp_date', header: 'انتهى في', width: 12 }, { key: 'qty', header: 'الكمية', width: 9 },
      { key: 'value', header: 'القيمة ر.ع', width: 11 }, { key: 'in_report', header: 'في تقرير تخلص', width: 14 }],
    run: (tx, c) => rows(tx, sql`SELECT m.name_ar, br.name_ar branch, b.batch_no, b.exp_date::text exp_date, sum(sb.qty_on_hand) qty, round(sum(sb.qty_on_hand*coalesce(b.unit_cost,0)),3) value,
        coalesce((SELECT string_agg(DISTINCT d.number, '، ') FROM midad.disposal_report_items i JOIN midad.disposal_reports d ON d.id = i.report_id WHERE i.batch_id = b.id AND d.status NOT IN ('rejected','cancelled')), '—') in_report
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id
      WHERE sb.qty_on_hand > 0 AND b.exp_date < current_date AND ${inScope('sb.branch_id', c.scope)} GROUP BY 1,2,3,4,b.id ORDER BY 4`) },
  { key: 'disposed', group: 'التخلص والهدر', title: 'الأدوية التي تم التخلص منها', desc: 'الكميات المستلمة فعلياً من جهة الاستلام', perms: ['reports.view'], period: true,
    cols: [{ key: 'received_at', header: 'تاريخ الاستلام', width: 14 }, { key: 'number', header: 'رقم التقرير', width: 16 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'medicine_name', header: 'الدواء', width: 30 },
      { key: 'batch_no', header: 'التشغيلة' }, { key: 'reason', header: 'السبب', width: 16 }, { key: 'qty', header: 'الكمية', width: 9 }, { key: 'value', header: 'القيمة ر.ع', width: 11 }, { key: 'receiver', header: 'الجهة المستلمة', width: 22 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT to_char(r.received_at, 'YYYY-MM-DD') received_at, d.number, br.name_ar branch, i.medicine_name, i.batch_no, i.reason, l.qty_received qty, round(l.qty_received*coalesce(i.unit_cost,0),3) value, r.receiver_org receiver
      FROM midad.disposal_receipt_lines l JOIN midad.disposal_receipts r ON r.id = l.receipt_id JOIN midad.disposal_report_items i ON i.id = l.item_id JOIN midad.disposal_reports d ON d.id = r.report_id JOIN midad.branches br ON br.id = d.branch_id
      WHERE r.received_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('d.branch_id', c.scope)} ORDER BY r.received_at DESC`), 'reason', REASON) },
  { key: 'waste_value', group: 'التخلص والهدر', title: 'قيمة الهدر', desc: 'الهدر الفعلي المسجل حسب الشهر والنوع (تخلص، تلف، فقد، فروقات جرد)', perms: ['reports.view'], period: true,
    cols: [{ key: 'month', header: 'الشهر', width: 10 }, { key: 'kind', header: 'النوع', width: 16 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'qty', header: 'الكمية', width: 10 }, { key: 'value', header: 'القيمة ر.ع', width: 12 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT to_char(mv.performed_at, 'YYYY-MM') AS month, mv.movement_type kind, br.name_ar branch, sum(-mv.qty_delta) qty, round(sum(-mv.qty_delta*coalesce(mv.unit_cost,0)),3) value
      FROM midad.stock_movements mv JOIN midad.branches br ON br.id = mv.branch_id
      WHERE (mv.movement_type IN ('disposal','damage','transfer_loss') OR (mv.movement_type = 'count_adjustment' AND mv.qty_delta < 0)) AND mv.performed_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('mv.branch_id', c.scope)}
      GROUP BY 1,2,3 ORDER BY 1 DESC, 5 DESC`), 'kind', { ...MOVE, count_adjustment: 'عجز جرد' }) },
  { key: 'pending_reports', group: 'التخلص والهدر', title: 'التقارير قيد الاعتماد', desc: 'تقارير التخلص المفتوحة مع المرحلة والمدة', perms: ['reports.view'], period: false,
    cols: [{ key: 'number', header: 'الرقم', width: 16 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'status', header: 'الحالة', width: 16 }, { key: 'step', header: 'بانتظار', width: 22 }, { key: 'prepared_by', header: 'المعد', width: 18 },
      { key: 'submitted_at', header: 'أُرسل', width: 12 }, { key: 'age_days', header: 'العمر بالأيام', width: 12 }, { key: 'items', header: 'البنود', width: 8 }, { key: 'value', header: 'القيمة ر.ع', width: 11 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT d.number, br.name_ar branch, d.status, coalesce(s.name_ar, '—') step, u.full_name_ar prepared_by, to_char(d.submitted_at, 'YYYY-MM-DD') submitted_at,
        (current_date - coalesce(d.submitted_at, d.prepared_at)::date) age_days, (SELECT count(*)::int FROM midad.disposal_report_items i WHERE i.report_id = d.id) items,
        (SELECT round(sum(i.qty*coalesce(i.unit_cost,0)),3) FROM midad.disposal_report_items i WHERE i.report_id = d.id) value
      FROM midad.disposal_reports d JOIN midad.branches br ON br.id = d.branch_id JOIN midad.users u ON u.id = d.prepared_by LEFT JOIN midad.workflow_steps s ON s.template_id = d.template_id AND s.status_on_enter = d.status
      WHERE d.status NOT IN ('completed','rejected','cancelled') AND ${inScope('d.branch_id', c.scope)} ORDER BY age_days DESC`), 'status', DSP) },
  { key: 'approval_duration', group: 'التخلص والهدر', title: 'متوسط مدة اعتماد التقارير', desc: 'بالساعات: من الإرسال للاعتماد، ومن الاعتماد للاستلام، والدورة كاملة', perms: ['reports.view'], period: true,
    cols: [{ key: 'month', header: 'الشهر', width: 10 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'reports', header: 'عدد التقارير', width: 11 }, { key: 'submit_to_approve_h', header: 'إرسال ← اعتماد (ساعة)', width: 18 },
      { key: 'approve_to_receive_h', header: 'اعتماد ← استلام (ساعة)', width: 18 }, { key: 'total_cycle_h', header: 'الدورة كاملة (ساعة)', width: 17 }, { key: 'returned', header: 'مرات الإعادة', width: 11 }],
    run: (tx, c) => rows(tx, sql`SELECT to_char(d.submitted_at, 'YYYY-MM') AS month, br.name_ar branch, count(*)::int reports,
        round(avg(EXTRACT(epoch FROM d.approved_at - d.submitted_at)/3600)::numeric,1) submit_to_approve_h, round(avg(EXTRACT(epoch FROM d.received_at - d.approved_at)/3600)::numeric,1) approve_to_receive_h,
        round(avg(EXTRACT(epoch FROM d.closed_at - d.submitted_at)/3600) FILTER (WHERE d.status = 'completed')::numeric,1) total_cycle_h,
        coalesce(sum((SELECT count(*) FROM midad.workflow_actions a WHERE a.doc_id = d.id AND a.action = 'return')),0)::int returned
      FROM midad.disposal_reports d JOIN midad.branches br ON br.id = d.branch_id WHERE d.approved_at IS NOT NULL AND d.submitted_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('d.branch_id', c.scope)}
      GROUP BY 1, 2, d.branch_id ORDER BY 1 DESC`) },
  { key: 'branch_performance', group: 'الأداء', title: 'أداء الفروع والمؤسسة', desc: 'مؤشرات مقارنة لكل فرع: قيمة المخزون، الصرف، الهدر، النواقص، التقارير', perms: ['reports.view'], period: true,
    cols: [{ key: 'branch', header: 'الفرع', width: 22 }, { key: 'stock_value', header: 'قيمة المخزون ر.ع', width: 15 }, { key: 'dispensed', header: 'المصروف في الفترة', width: 15 }, { key: 'waste_value', header: 'الهدر الفعلي ر.ع', width: 14 },
      { key: 'waste_pct', header: 'الهدر % من الصرف', width: 14 }, { key: 'expired_qty', header: 'منتهٍ في المخزون', width: 14 }, { key: 'low_items', header: 'أصناف دون الحد', width: 13 }, { key: 'open_reports', header: 'تقارير مفتوحة', width: 12 }, { key: 'excursions', header: 'انحرافات حرارية', width: 13 }],
    run: (tx, c) => rows(tx, sql`WITH a AS (SELECT branch_id, medicine_id, sum(qty_available) av FROM midad.v_branch_medicine_stock GROUP BY 1,2),
      mv AS (SELECT branch_id, sum(-qty_delta) FILTER (WHERE movement_type='dispense') disp, sum(-qty_delta*coalesce(unit_cost,0)) FILTER (WHERE movement_type='dispense') disp_v,
                    sum(-qty_delta*coalesce(unit_cost,0)) FILTER (WHERE movement_type IN ('disposal','damage','transfer_loss') OR (movement_type='count_adjustment' AND qty_delta<0)) waste_v
               FROM midad.stock_movements WHERE performed_at::date BETWEEN ${c.from}::date AND ${c.to}::date GROUP BY 1)
      SELECT br.name_ar branch, round(coalesce((SELECT sum(stock_value) FROM midad.v_branch_medicine_stock v WHERE v.branch_id = br.id),0),3) stock_value, coalesce(mv.disp,0) dispensed, round(coalesce(mv.waste_v,0),3) waste_value,
        CASE WHEN coalesce(mv.disp_v,0) > 0 THEN round(100*coalesce(mv.waste_v,0)/mv.disp_v,2) END waste_pct,
        coalesce((SELECT sum(qty_expired) FROM midad.v_branch_medicine_stock v WHERE v.branch_id = br.id),0) expired_qty,
        (SELECT count(*)::int FROM midad.branch_medicine_settings s LEFT JOIN a ON a.branch_id = s.branch_id AND a.medicine_id = s.medicine_id WHERE s.branch_id = br.id AND s.min_qty > 0 AND coalesce(a.av,0) <= s.min_qty) low_items,
        (SELECT count(*)::int FROM midad.disposal_reports d WHERE d.branch_id = br.id AND d.status NOT IN ('completed','rejected','cancelled')) open_reports,
        (SELECT count(*)::int FROM midad.temperature_excursions e JOIN midad.storage_locations l ON l.id = e.location_id WHERE l.branch_id = br.id AND e.started_at::date BETWEEN ${c.from}::date AND ${c.to}::date) excursions
      FROM midad.branches br LEFT JOIN mv ON mv.branch_id = br.id WHERE br.is_active AND ${inScope('br.id', c.scope)} ORDER BY 2 DESC`) },
  { key: 'purchase_orders', group: 'الشراء والتحويل', title: 'طلبات الشراء', desc: 'الطلبات وحالتها ونسبة التوريد', perms: ['reports.view'], period: true,
    cols: [{ key: 'number', header: 'الرقم', width: 15 }, { key: 'created', header: 'التاريخ', width: 12 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'supplier', header: 'المورد', width: 24 }, { key: 'status', header: 'الحالة', width: 13 },
      { key: 'lines', header: 'الأصناف', width: 8 }, { key: 'ordered', header: 'المطلوب', width: 10 }, { key: 'received', header: 'المستلم', width: 10 }, { key: 'fill_pct', header: 'نسبة التوريد %', width: 12 }, { key: 'value', header: 'القيمة ر.ع', width: 11 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT p.number, to_char(p.created_at,'YYYY-MM-DD') created, br.name_ar branch, s.name_ar supplier, p.status, count(i.id)::int lines, sum(i.qty_ordered) ordered, sum(i.qty_received) received,
        round(100*sum(i.qty_received)/nullif(sum(i.qty_ordered),0),1) fill_pct, round(sum(i.qty_ordered*i.unit_price),3) value
      FROM midad.purchase_orders p JOIN midad.branches br ON br.id = p.branch_id JOIN midad.suppliers s ON s.id = p.supplier_id LEFT JOIN midad.purchase_order_items i ON i.po_id = p.id
      WHERE p.created_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('p.branch_id', c.scope)} GROUP BY p.id, br.name_ar, s.name_ar ORDER BY p.created_at DESC`), 'status', PO) },
  { key: 'transfers', group: 'الشراء والتحويل', title: 'التحويلات بين الفروع', desc: 'التحويلات مع الكميات والفروقات', perms: ['reports.view'], period: true,
    cols: [{ key: 'number', header: 'الرقم', width: 15 }, { key: 'created', header: 'التاريخ', width: 12 }, { key: 'from_b', header: 'من', width: 20 }, { key: 'to_b', header: 'إلى', width: 20 }, { key: 'status', header: 'الحالة', width: 14 },
      { key: 'requested', header: 'المطلوب', width: 10 }, { key: 'sent', header: 'المرسل', width: 10 }, { key: 'received', header: 'المستلم', width: 10 }, { key: 'variance', header: 'الفرق', width: 8 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT t.number, to_char(t.created_at,'YYYY-MM-DD') created, f.name_ar from_b, d.name_ar to_b, t.status, sum(i.qty_requested) requested, sum(i.qty_sent) sent, sum(i.qty_received) received,
        sum(i.qty_sent - i.qty_received) variance
      FROM midad.transfers t JOIN midad.branches f ON f.id = t.from_branch_id JOIN midad.branches d ON d.id = t.to_branch_id LEFT JOIN midad.transfer_items i ON i.transfer_id = t.id
      WHERE t.created_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND (${c.scope}::uuid[] IS NULL OR t.from_branch_id = ANY(${c.scope}::uuid[]) OR t.to_branch_id = ANY(${c.scope}::uuid[]))
      GROUP BY t.id, f.name_ar, d.name_ar ORDER BY t.created_at DESC`), 'status', TRF) },
  { key: 'recalls', group: 'السلامة', title: 'الأدوية المسحوبة', desc: 'إشعارات السحب والإجراءات والكميات المسترجعة', perms: ['reports.view'], period: true,
    cols: [{ key: 'number', header: 'الرقم', width: 15 }, { key: 'notice', header: 'الإشعار', width: 18 }, { key: 'notice_date', header: 'تاريخه', width: 12 }, { key: 'name_ar', header: 'الدواء', width: 28 }, { key: 'batches', header: 'التشغيلات', width: 20 },
      { key: 'status', header: 'الحالة', width: 10 }, { key: 'found', header: 'الموجود', width: 9 }, { key: 'returned', header: 'المسترجع', width: 9 }, { key: 'remaining', header: 'المتبقي', width: 9 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT r.number, r.notice_source || ' ' || r.notice_ref notice, r.notice_date::text notice_date, m.name_ar, array_to_string(r.batch_numbers, '، ') batches, r.status,
        coalesce((SELECT sum(qty_found) FROM midad.recall_actions a WHERE a.recall_id = r.id),0) found, coalesce((SELECT sum(qty_returned) FROM midad.recall_actions a WHERE a.recall_id = r.id),0) returned,
        coalesce((SELECT sum(sb.qty_on_hand) FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id WHERE b.medicine_id = r.medicine_id AND b.batch_no = ANY(r.batch_numbers)),0) remaining
      FROM midad.recalls r JOIN midad.medicines m ON m.id = r.medicine_id WHERE r.created_at::date BETWEEN ${c.from}::date AND ${c.to}::date ORDER BY r.created_at DESC`), 'status', { open: 'جديد', in_progress: 'قيد التنفيذ', closed: 'مغلق' }) },
  { key: 'temperatures', group: 'السلامة', title: 'درجات الحرارة', desc: 'القراءات اليومية لكل موقع مبرد مع عدد القراءات خارج المدى', perms: ['reports.view'], period: true,
    cols: [{ key: 'day', header: 'اليوم', width: 12 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'location', header: 'الموقع', width: 18 }, { key: 'range', header: 'المدى المسموح', width: 13 }, { key: 'readings', header: 'القراءات', width: 9 },
      { key: 'min_t', header: 'الأدنى', width: 8 }, { key: 'max_t', header: 'الأعلى', width: 8 }, { key: 'avg_t', header: 'المتوسط', width: 8 }, { key: 'out_of_range', header: 'خارج المدى', width: 10 }],
    run: (tx, c) => rows(tx, sql`SELECT r.measured_at::date::text AS day, br.name_ar branch, l.name_ar location, l.min_temp_c || '–' || l.max_temp_c AS range, count(*)::int readings, min(r.temp_c) min_t, max(r.temp_c) max_t, round(avg(r.temp_c),1) avg_t,
        count(*) FILTER (WHERE r.is_out_of_range)::int out_of_range
      FROM midad.temperature_readings r JOIN midad.storage_locations l ON l.id = r.location_id JOIN midad.branches br ON br.id = l.branch_id
      WHERE r.measured_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('l.branch_id', c.scope)} GROUP BY 1,2,3,4 ORDER BY 1 DESC, 2, 3`) },
  { key: 'counts', group: 'المخزون', title: 'الجرد والفروقات', desc: 'أسطر الجرد المعتمدة مع الفروقات وأسبابها', perms: ['reports.view'], period: true,
    cols: [{ key: 'number', header: 'رقم الجرد', width: 15 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'status', header: 'الحالة', width: 10 }, { key: 'name_ar', header: 'الدواء', width: 28 }, { key: 'batch_no', header: 'التشغيلة' },
      { key: 'system_qty', header: 'رصيد النظام', width: 11 }, { key: 'counted_qty', header: 'المعدود', width: 9 }, { key: 'variance', header: 'الفرق', width: 8 }, { key: 'variance_value', header: 'قيمة الفرق ر.ع', width: 13 }, { key: 'variance_reason', header: 'السبب', width: 22 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT sc.number, br.name_ar branch, sc.status, m.name_ar, b.batch_no, l.system_qty, l.counted_qty, l.variance, round(coalesce(l.variance,0)*coalesce(b.unit_cost,0),3) variance_value, l.variance_reason
      FROM midad.stock_count_lines l JOIN midad.stock_counts sc ON sc.id = l.count_id JOIN midad.batches b ON b.id = l.batch_id JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sc.branch_id
      WHERE sc.started_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND sc.status IN ('approved','posted','submitted') AND l.counted_qty IS NOT NULL AND ${inScope('sc.branch_id', c.scope)}
      ORDER BY sc.started_at DESC, abs(coalesce(l.variance,0)) DESC`), 'status', { submitted: 'بانتظار الاعتماد', approved: 'معتمد', posted: 'مرحّل' }) },
  { key: 'shifts', group: 'التشغيل', title: 'تسليم واستلام المناوبات', desc: 'سجل المناوبات والمسؤولين والبنود المفتوحة', perms: ['reports.view'], period: true,
    cols: [{ key: 'shift_end', header: 'نهاية المناوبة', width: 17 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'shift_label', header: 'المناوبة', width: 12 }, { key: 'handed_by', header: 'المسلِّم', width: 18 }, { key: 'received_by', header: 'المستلم', width: 18 },
      { key: 'status', header: 'الحالة', width: 14 }, { key: 'items', header: 'البنود', width: 8 }, { key: 'open_items', header: 'مفتوحة', width: 8 }, { key: 'accepted_at', header: 'وقت الاستلام', width: 17 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT to_char(h.shift_end,'YYYY-MM-DD HH24:MI') shift_end, br.name_ar branch, h.shift_label, u.full_name_ar handed_by, coalesce(r.full_name_ar,'—') received_by, h.status,
        (SELECT count(*)::int FROM midad.shift_handover_items i WHERE i.handover_id = h.id) items, (SELECT count(*)::int FROM midad.shift_handover_items i WHERE i.handover_id = h.id AND i.status <> 'done') open_items,
        to_char(h.accepted_at,'YYYY-MM-DD HH24:MI') accepted_at
      FROM midad.shift_handovers h JOIN midad.branches br ON br.id = h.branch_id JOIN midad.users u ON u.id = h.handed_by LEFT JOIN midad.users r ON r.id = h.received_by
      WHERE h.shift_end::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('h.branch_id', c.scope)} ORDER BY h.shift_end DESC`), 'status', { draft: 'مسودة', submitted: 'بانتظار الاستلام', acknowledged: 'تم الاطلاع', accepted: 'مستلمة' }) },
  { key: 'prescriptions', group: 'السلامة', title: 'الصرف بوصفة طبية', desc: 'كل صرف لدواء بوصفة أو مراقب: رقم الوصفة والطبيب والمريض والصيدلي', perms: ['reports.view'], period: true,
    cols: [{ key: 'at', header: 'الوقت', width: 17 }, { key: 'name_ar', header: 'الدواء', width: 28 }, { key: 'rx_class', header: 'النوع', width: 10 }, { key: 'qty', header: 'الكمية', width: 9 }, { key: 'rx_number', header: 'رقم الوصفة', width: 15 },
      { key: 'prescriber', header: 'الطبيب الواصف', width: 20 }, { key: 'issuer', header: 'الجهة', width: 20 }, { key: 'rx_date', header: 'تاريخ الوصفة', width: 12 }, { key: 'patient_ref', header: 'مرجع المريض', width: 14 },
      { key: 'branch', header: 'الفرع', width: 18 }, { key: 'pharmacist', header: 'الصيدلي', width: 18 }],
    run: async (tx, c) => map(await rows(tx, sql`SELECT to_char(p.created_at, 'YYYY-MM-DD HH24:MI') at, m.name_ar, p.rx_class, p.qty, p.rx_number, p.prescriber, p.issuer, p.rx_date::text rx_date, p.patient_ref, b.name_ar branch, u.full_name_ar pharmacist
      FROM midad.dispense_prescriptions p JOIN midad.medicines m ON m.id = p.medicine_id JOIN midad.branches b ON b.id = p.branch_id JOIN midad.users u ON u.id = p.dispensed_by
      WHERE p.created_at::date BETWEEN ${c.from}::date AND ${c.to}::date AND ${inScope('p.branch_id', c.scope)} ORDER BY p.created_at DESC`), 'rx_class', { prescription: 'بوصفة', controlled: 'مراقب' }) },
  { key: 'forecast', group: 'التحليلات', title: 'التنبؤ بالطلب', desc: 'آخر تشغيل للتنبؤ: المتوقع للأشهر الثلاثة مع فترة الثقة والطريقة', perms: ['reports.view', 'forecast.view'], period: false,
    cols: [{ key: 'name_ar', header: 'الدواء', width: 28 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'month', header: 'الشهر', width: 10 }, { key: 'yhat', header: 'المتوقع', width: 10 }, { key: 'lower', header: 'الحد الأدنى 90%', width: 13 },
      { key: 'upper', header: 'الحد الأعلى 90%', width: 13 }, { key: 'method', header: 'الطريقة', width: 22 }, { key: 'sufficiency', header: 'كفاية البيانات', width: 13 }, { key: 'run_at', header: 'تاريخ النموذج', width: 16 }],
    run: async (tx, c) => {
      const SUF: Record<string, string> = { insufficient: 'غير كافية', limited: 'محدودة', adequate: 'كافية', strong: 'قوية' };
      const MET: Record<string, string> = { insufficient_avg: 'متوسط (بيانات غير كافية)', sma3: 'متوسط متحرك 3 أشهر', holt: 'Holt للاتجاه', seasonal_naive: 'موسمي بسيط', holt_winters: 'هولت-وينترز الموسمي' };
      const r = await rows(tx, sql`SELECT m.name_ar, br.name_ar branch, to_char(f.period_start,'YYYY-MM') AS month, f.yhat, f.yhat_lower lower, f.yhat_upper upper, f.method, f.sufficiency, to_char(fr.finished_at,'YYYY-MM-DD HH24:MI') run_at
        FROM midad.forecast_results f JOIN midad.forecast_runs fr ON fr.id = f.run_id JOIN midad.medicines m ON m.id = f.medicine_id JOIN midad.branches br ON br.id = f.branch_id
        WHERE f.run_id = (SELECT id FROM midad.forecast_runs WHERE status = 'succeeded' ORDER BY finished_at DESC LIMIT 1) AND ${inScope('f.branch_id', c.scope)} ORDER BY 1, 2, 3`);
      return map(map(r, 'method', MET), 'sufficiency', SUF);
    } },
  { key: 'dead_stock', group: 'التحليلات', title: 'المخزون الراكد', desc: 'دفعات صالحة لم يُصرف صنفها في الفرع خلال مدة الركود المحددة في الإعدادات', perms: ['reports.view'], period: false,
    cols: [{ key: 'name_ar', header: 'الدواء', width: 28 }, { key: 'branch', header: 'الفرع', width: 20 }, { key: 'batch_no', header: 'التشغيلة' }, { key: 'exp_date', header: 'الانتهاء', width: 12 }, { key: 'qty', header: 'الكمية', width: 9 },
      { key: 'value', header: 'القيمة ر.ع', width: 11 }, { key: 'last_dispense', header: 'آخر صرف في الفرع', width: 15 }, { key: 'received', header: 'أول استلام', width: 12 }],
    run: (tx, c) => rows(tx, sql`WITH st AS (SELECT coalesce((SELECT dead_stock_days FROM midad.institution_settings LIMIT 1), 90) d)
      SELECT m.name_ar, br.name_ar branch, b.batch_no, b.exp_date::text exp_date, sum(sb.qty_on_hand) qty, round(sum(sb.qty_on_hand*coalesce(b.unit_cost,0)),3) value,
        coalesce((SELECT to_char(max(performed_at),'YYYY-MM-DD') FROM midad.stock_movements mv WHERE mv.branch_id = sb.branch_id AND mv.medicine_id = m.id AND mv.movement_type = 'dispense'), 'لم يُصرف') last_dispense,
        to_char(coalesce(b.first_received_at, b.created_at),'YYYY-MM-DD') received
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id AND b.status = 'active' JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id, st
      WHERE sb.qty_on_hand > 0 AND b.exp_date > current_date AND coalesce(b.first_received_at, b.created_at) < now() - make_interval(days => st.d)
        AND NOT EXISTS (SELECT 1 FROM midad.stock_movements mv WHERE mv.branch_id = sb.branch_id AND mv.medicine_id = m.id AND mv.movement_type = 'dispense' AND mv.performed_at > now() - make_interval(days => st.d))
        AND ${inScope('sb.branch_id', c.scope)} GROUP BY 1,2,3,4,7,8 ORDER BY 6 DESC`) },
];

export async function reportCenterRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  app.get('/api/reports/catalog', auth, async (req) => {
    const p = req.auth!.permissions;
    return { items: REPORTS.filter((r) => r.perms.every((x) => p.has(x))).map((r) => ({ key: r.key, title: r.title, group: r.group, desc: r.desc, period: r.period })) };
  });
  app.get('/api/reports/center/:key', auth, async (req, reply) => {
    const { key } = z.object({ key: z.string().max(40) }).parse(req.params);
    const def = REPORTS.find((r) => r.key === key); if (!def) throw NotFound('التقرير غير موجود');
    if (!def.perms.every((x) => req.auth!.permissions.has(x))) throw Forbidden();
    const today = new Date().toISOString().slice(0, 10);
    const q = z.object({ format: z.enum(['json', 'xlsx', 'csv']).default('json'), branchId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const from = q.from ?? new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10), to = q.to ?? today;
    if (from > to) throw BadRequest('تاريخ البداية بعد تاريخ النهاية');
    const b = pickBranch(req, q.branchId); const scope = b ? [b] : req.auth!.branchScope;
    const data = await withTenant(tenant(req), async (tx) => {
      const r = await def.run(tx, { scope, from, to, req });
      const inst = await tx.selectFrom('institutions').select(['name_ar']).where('id', '=', req.auth!.institutionId!).executeTakeFirst();
      const branch = b ? await tx.selectFrom('branches').select('name_ar').where('id', '=', b).executeTakeFirst() : null;
      if (q.format !== 'json') await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'report_export', entityType: 'report', entityId: key, after: { format: q.format, from, to, branchId: b, rows: r.length } });
      return { rows: r, institution: inst?.name_ar, branch: branch?.name_ar ?? null };
    });
    if (q.format === 'json') return { key, title: def.title, desc: def.desc, columns: def.cols, rows: data.rows.slice(0, 5000), total: data.rows.length, period: def.period ? { from, to } : null,
      institution: data.institution, branch: data.branch ?? (scope ? 'فروعك' : 'كل الفروع'), generatedAt: new Date().toISOString() };
    return send(reply, q.format, `madad-${key}`, def.title, def.cols, data.rows);
  });
}
