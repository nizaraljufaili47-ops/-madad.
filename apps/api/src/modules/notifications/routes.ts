import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, tenant } from '../../core/auth.js';
import { sql, withTenant } from '../../db.js';
import { notify } from '../../core/notify.js';

const lastScan = new Map<string, number>();
// تنبيهات آلية من البيانات (نواقص، صلاحية، انحرافات) — مرة كل 10 دقائق لكل مؤسسة، دون تكرار يومي
async function scanAlerts(req: FastifyRequest) {
  const inst = req.auth!.institutionId!; const now = Date.now();
  if ((lastScan.get(inst) ?? 0) > now - 10 * 60_000) return;
  lastScan.set(inst, now);
  const day = new Date().toISOString().slice(0, 10);
  await withTenant(tenant(req), async (tx) => {
    const low = (await sql<any>`WITH a AS (SELECT branch_id, medicine_id, sum(qty_available) avail FROM midad.v_branch_medicine_stock GROUP BY 1,2)
      SELECT s.branch_id, s.medicine_id, m.name_ar, coalesce(a.avail,0) avail, s.min_qty, b.name_ar branch FROM midad.branch_medicine_settings s
        JOIN midad.medicines m ON m.id = s.medicine_id JOIN midad.branches b ON b.id = s.branch_id
        LEFT JOIN a ON a.branch_id = s.branch_id AND a.medicine_id = s.medicine_id WHERE s.min_qty > 0 AND coalesce(a.avail,0) <= s.min_qty LIMIT 60`.execute(tx)).rows;
    for (const r of low) await notify(tx, req, { permission: 'procurement.request', branchId: r.branch_id }, { kind: 'low_stock', severity: Number(r.avail) === 0 ? 'critical' : 'warning',
      title: `${Number(r.avail) === 0 ? 'نفد' : 'نقص'}: ${r.name_ar}`, body: `${r.branch}: المتاح ${Number(r.avail)} والحد الأدنى ${Number(r.min_qty)}`, link: `/inventory/${r.medicine_id}`, dedupeKey: `low:${r.branch_id}:${r.medicine_id}:${day}` });
    const exp = (await sql<any>`SELECT DISTINCT ON (b.id) b.id, b.batch_no, b.exp_date, m.id mid, m.name_ar, sb.branch_id, (b.exp_date - current_date) d
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id
      WHERE sb.qty_on_hand > 0 AND b.exp_date <= current_date + 30 LIMIT 60`.execute(tx)).rows;
    for (const r of exp) await notify(tx, req, { permission: 'expiry.view', branchId: r.branch_id }, { kind: 'expiry', severity: r.d < 0 ? 'critical' : 'warning',
      title: r.d < 0 ? `دفعة منتهية: ${r.name_ar}` : `تنتهي خلال ${r.d} يوماً: ${r.name_ar}`, body: `التشغيلة ${r.batch_no}`, link: `/inventory/${r.mid}`, dedupeKey: `exp:${r.id}:${r.d < 0 ? 'x' : 'w'}` });
    // مخزون راكد (أسبوعياً لكل فرع)
    const wk = `${new Date().getUTCFullYear()}-${Math.ceil((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 604800000)}`;
    const dead = (await sql<any>`WITH st AS (SELECT coalesce((SELECT dead_stock_days FROM midad.institution_settings LIMIT 1), 90) d)
      SELECT sb.branch_id, count(DISTINCT b.id)::int n, round(sum(sb.qty_on_hand*coalesce(b.unit_cost,0)),3) v FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id AND b.status = 'active', st
       WHERE sb.qty_on_hand > 0 AND b.exp_date > current_date AND coalesce(b.first_received_at, b.created_at) < now() - make_interval(days => st.d)
         AND NOT EXISTS (SELECT 1 FROM midad.stock_movements mv WHERE mv.branch_id = sb.branch_id AND mv.medicine_id = b.medicine_id AND mv.movement_type = 'dispense' AND mv.performed_at > now() - make_interval(days => st.d))
       GROUP BY 1`.execute(tx)).rows;
    for (const r of dead) await notify(tx, req, { permission: 'forecast.view', branchId: r.branch_id }, { kind: 'dead_stock', severity: 'info', title: `مخزون راكد: ${r.n} دفعة`,
      body: `قيمتها ${r.v} ر.ع — راجع اقتراحات إعادة التوزيع`, link: '/waste?tab=dead', dedupeKey: `dead:${r.branch_id}:${wk}` });
    // اقتراب موسم: مؤشر الشهر القادم ≥ 1.25 لدواء موسمي
    const nm = (new Date().getUTCMonth() + 1) % 12;
    const seas = (await sql<any>`SELECT sp.branch_id, sp.medicine_id, m.name_ar, sp.month_indices[${nm + 1}] idx FROM midad.seasonal_profiles sp JOIN midad.medicines m ON m.id = sp.medicine_id
       WHERE sp.is_seasonal AND sp.month_indices[${nm + 1}] >= 1.25 LIMIT 40`.execute(tx)).rows;
    for (const r of seas) await notify(tx, req, { permission: 'forecast.view', branchId: r.branch_id }, { kind: 'season', severity: 'info', title: `موسم طلب مرتفع قادم: ${r.name_ar}`,
      body: `الطلب المعتاد الشهر القادم ≈ ${Math.round(Number(r.idx) * 100)}% من المتوسط بحسب سجل السنوات السابقة`, link: `/forecast/${r.medicine_id}?branchId=${r.branch_id}`, dedupeKey: `season:${r.branch_id}:${r.medicine_id}:${nm}` });
    const ex = (await sql<any>`SELECT e.id, l.name_ar, l.branch_id, e.status FROM midad.temperature_excursions e JOIN midad.storage_locations l ON l.id = e.location_id WHERE e.status <> 'closed'`.execute(tx)).rows;
    for (const r of ex) await notify(tx, req, { permission: 'storage.assess', branchId: r.branch_id }, { kind: 'temp_excursion', severity: 'critical',
      title: `انحراف حرارة في ${r.name_ar}`, body: r.status === 'open' ? 'الحرارة ما زالت خارج المدى' : 'بانتظار التقييم', link: '/storage', dedupeKey: `ex:${r.id}:${r.status}` });
  });
}

export async function notificationRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  app.get('/api/notifications', auth, async (req) => {
    const q = z.object({ unread: z.coerce.boolean().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    await scanAlerts(req).catch((e) => req.log.warn(e));
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('notifications').where('user_id', '=', req.auth!.userId);
      const unread = await base.where('read_at', 'is', null).select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      if (q.unread) base = base.where('read_at', 'is', null);
      const items = await base.select(['id', 'kind', 'severity', 'title', 'body', 'link', 'created_at', 'read_at']).orderBy('created_at', 'desc').limit(q.limit).execute();
      return { items, unread: unread.n };
    });
  });
  app.post('/api/notifications/read', auth, async (req) => {
    const b = z.object({ ids: z.array(z.coerce.number().int()).max(500).optional(), all: z.boolean().optional() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      let q = tx.updateTable('notifications').set({ read_at: new Date() }).where('user_id', '=', req.auth!.userId).where('read_at', 'is', null);
      if (!b.all) q = q.where('id', 'in', b.ids?.length ? b.ids : [-1]);
      const r = await q.executeTakeFirst();
      return { updated: Number(r.numUpdatedRows) };
    });
  });

  // مركز المهام: كل ما ينتظر إجراءً من المستخدم الحالي، محسوب من حالات المستندات وصلاحياته
  app.get('/api/tasks', auth, async (req) => {
    const p = req.auth!.permissions; const scope = req.auth!.branchScope; const roles = req.auth!.user.memberships.filter((m) => m.institutionId === req.auth!.institutionId).map((m) => m.roleCode);
    const sc = (col: string) => scope ? sql`${sql.ref(col)} = ANY(${scope}::uuid[])` : sql`true`;
    return withTenant(tenant(req), async (tx) => {
      const tasks: any[] = [];
      // كل تقرير يتبع خطوات قالبه (قد يختلف إصداره عن القالب النشط)
      const admin = roles.includes('system_admin');
      const dsp = (await sql<any>`SELECT d.id, d.number, d.updated_at, b.name_ar branch, s.name_ar step_name, s.sla_hours
          FROM midad.disposal_reports d JOIN midad.branches b ON b.id = d.branch_id
          JOIN midad.workflow_steps s ON s.template_id = d.template_id AND s.status_on_enter = d.status
         WHERE (${admin} OR s.actor_role_code = ANY(${roles}::text[])) AND ${sc('d.branch_id')} ORDER BY d.updated_at`.execute(tx)).rows;
      for (const r of dsp) tasks.push({ kind: 'disposal', title: `تقرير تخلص: ${r.step_name}`, ref: r.number, branch: r.branch, since: r.updated_at, link: `/disposal/${r.id}`,
        overdue: r.sla_hours ? Date.now() - new Date(r.updated_at).getTime() > r.sla_hours * 3600_000 : false, due: r.sla_hours ? new Date(new Date(r.updated_at).getTime() + r.sla_hours * 3600_000) : null });
      const mineReturned = (await sql<any>`SELECT id, number, updated_at FROM midad.disposal_reports WHERE status = 'returned' AND prepared_by = ${req.auth!.userId}`.execute(tx)).rows;
      for (const r of mineReturned) tasks.push({ kind: 'disposal', title: 'تقرير معاد للتعديل', ref: r.number, since: r.updated_at, link: `/disposal/${r.id}` });
      if (p.has('transfers.approve')) for (const r of (await sql<any>`SELECT t.id, t.number, t.updated_at, b.name_ar branch FROM midad.transfers t JOIN midad.branches b ON b.id = t.from_branch_id WHERE t.status = 'pending_approval' AND ${sc('t.from_branch_id')}`.execute(tx)).rows)
        tasks.push({ kind: 'transfer', title: 'موافقة على طلب تحويل', ref: r.number, branch: r.branch, since: r.updated_at, link: `/transfers/${r.id}` });
      if (p.has('transfers.dispatch')) {
        for (const r of (await sql<any>`SELECT t.id, t.number, t.updated_at, b.name_ar branch FROM midad.transfers t JOIN midad.branches b ON b.id = t.from_branch_id WHERE t.status = 'approved' AND ${sc('t.from_branch_id')}`.execute(tx)).rows)
          tasks.push({ kind: 'transfer', title: 'إرسال تحويل معتمد', ref: r.number, branch: r.branch, since: r.updated_at, link: `/transfers/${r.id}` });
        for (const r of (await sql<any>`SELECT t.id, t.number, t.updated_at, b.name_ar branch FROM midad.transfers t JOIN midad.branches b ON b.id = t.to_branch_id WHERE t.status = 'dispatched' AND ${sc('t.to_branch_id')}`.execute(tx)).rows)
          tasks.push({ kind: 'transfer', title: 'تأكيد استلام تحويل', ref: r.number, branch: r.branch, since: r.updated_at, link: `/transfers/${r.id}` });
      }
      if (p.has('procurement.approve')) for (const r of (await sql<any>`SELECT id, number, updated_at FROM midad.purchase_orders WHERE status IN ('new','under_review') AND ${sc('branch_id')}`.execute(tx)).rows)
        tasks.push({ kind: 'purchase', title: 'اعتماد طلب شراء', ref: r.number, since: r.updated_at, link: `/procurement/${r.id}` });
      if (p.has('procurement.receive')) for (const r of (await sql<any>`SELECT id, number, updated_at FROM midad.purchase_orders WHERE status IN ('sent','partially_received') AND ${sc('branch_id')}`.execute(tx)).rows)
        tasks.push({ kind: 'purchase', title: 'استلام توريد', ref: r.number, since: r.updated_at, link: `/procurement/${r.id}` });
      if (p.has('counts.approve')) for (const r of (await sql<any>`SELECT id, number, started_at FROM midad.stock_counts WHERE status = 'submitted' AND ${sc('branch_id')}`.execute(tx)).rows)
        tasks.push({ kind: 'count', title: 'اعتماد جرد', ref: r.number, since: r.started_at, link: `/movements/counts/${r.id}` });
      if (p.has('storage.assess')) for (const r of (await sql<any>`SELECT e.id, l.name_ar, e.started_at FROM midad.temperature_excursions e JOIN midad.storage_locations l ON l.id = e.location_id WHERE e.status = 'under_assessment' AND ${sc('l.branch_id')}`.execute(tx)).rows)
        tasks.push({ kind: 'storage', title: 'تقييم انحراف حراري', ref: r.name_ar, since: r.started_at, link: '/storage' });
      if (p.has('recalls.manage')) for (const r of (await sql<any>`SELECT id, number, created_at FROM midad.recalls WHERE status <> 'closed'`.execute(tx)).rows)
        tasks.push({ kind: 'recall', title: 'متابعة سحب دواء', ref: r.number, since: r.created_at, link: `/recalls/${r.id}` });
      for (const r of (await sql<any>`SELECT id, shift_label, submitted_at FROM midad.shift_handovers WHERE status = 'submitted' AND received_by = ${req.auth!.userId}`.execute(tx)).rows)
        tasks.push({ kind: 'shift', title: 'استلام مناوبة', ref: r.shift_label, since: r.submitted_at, link: `/shifts/${r.id}` });
      tasks.sort((a, b) => new Date(a.since).getTime() - new Date(b.since).getTime());
      return { items: tasks };
    });
  });
}
