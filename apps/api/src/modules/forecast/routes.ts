import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { NotFound } from '../../core/errors.js';
import { isoDate, pickBranch, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';
import { forecastSeries, METHOD_LABEL, reorder } from './engine.js';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1));

// يحدّث سجل الاستهلاك اليومي من حركات الصرف الفعلية (آخر 90 يوماً)
export async function refreshConsumption(tx: Transaction<any>) {
  await sql`INSERT INTO midad.consumption_daily (institution_id, branch_id, medicine_id, day, qty, source)
    SELECT institution_id, branch_id, medicine_id, performed_at::date, sum(-qty_delta), 'ledger' FROM midad.stock_movements
     WHERE movement_type = 'dispense' AND performed_at >= current_date - 90 GROUP BY 1,2,3,4
    ON CONFLICT (branch_id, medicine_id, day) DO UPDATE SET qty = EXCLUDED.qty WHERE midad.consumption_daily.source = 'ledger'`.execute(tx);
}

export async function runForecast(tx: Transaction<any>, req: FastifyRequest) {
  const inst = req.auth!.institutionId!;
  await refreshConsumption(tx);
  const now = new Date(); const cy = now.getUTCFullYear(), cm = now.getUTCMonth();
  const curStart = ymd(monthStart(cy, cm));
  const run = await tx.insertInto('forecast_runs').values({ institution_id: inst, method: 'auto', params: JSON.stringify({ horizon_months: 3, holdout_months: 3, interval: 0.9 }),
    data_from: ymd(monthStart(cy - 3, cm)), data_to: ymd(new Date(Date.now() - 86400_000)), horizon_days: 90, triggered_by: req.auth!.userId, status: 'running' }).returning('id').executeTakeFirstOrThrow();
  const rows = (await sql<any>`SELECT branch_id, medicine_id, date_trunc('month', day)::date m, sum(qty) q, min(day) first_day
      FROM midad.consumption_daily WHERE day < ${curStart}::date GROUP BY 1,2,3 ORDER BY 1,2,3`.execute(tx)).rows;
  const firstDay = (await sql<any>`SELECT branch_id, medicine_id, min(day) d FROM midad.consumption_daily GROUP BY 1,2`.execute(tx)).rows;
  const groups = new Map<string, { branch: string; med: string; months: Map<string, number> }>();
  for (const r of rows) {
    const k = `${r.branch_id}|${r.medicine_id}`;
    if (!groups.has(k)) groups.set(k, { branch: r.branch_id, med: r.medicine_id, months: new Map() });
    groups.get(k)!.months.set(String(r.m).slice(0, 7), Number(r.q));
  }
  // الأصناف ذات الإعدادات بلا أي سجل تظهر أيضاً كـ"بيانات غير كافية"
  for (const s of (await sql<any>`SELECT branch_id, medicine_id FROM midad.branch_medicine_settings`.execute(tx)).rows) {
    const k = `${s.branch_id}|${s.medicine_id}`; if (!groups.has(k)) groups.set(k, { branch: s.branch_id, med: s.medicine_id, months: new Map() });
  }
  const results: any[] = []; const profiles: any[] = []; let anomalies = 0;
  const stats = { pairs: 0, insufficient: 0, limited: 0, adequate: 0, strong: 0, seasonal: 0, mapeSum: 0, mapeN: 0 };
  for (const g of groups.values()) {
    const fd = firstDay.find((x) => x.branch_id === g.branch && x.medicine_id === g.med)?.d;
    const start = fd ? new Date(String(fd).slice(0, 10) + 'T00:00:00Z') : null;
    const days = start ? Math.max(Math.round((Date.now() - start.getTime()) / 86400_000), 0) : 0;
    // سلسلة شهرية مكتملة من شهر أول بيان إلى الشهر السابق (الأشهر بلا صرف = صفر)
    const y: number[] = []; let sm = 0;
    if (start) {
      // نتجاهل الشهر الأول إن كان جزئياً
      let yy = start.getUTCFullYear(), mm = start.getUTCMonth(); if (start.getUTCDate() > 1) { mm++; if (mm > 11) { mm = 0; yy++; } }
      sm = mm;
      while (yy < cy || (yy === cy && mm < cm)) { y.push(g.months.get(`${yy}-${String(mm + 1).padStart(2, '0')}`) ?? 0); mm++; if (mm > 11) { mm = 0; yy++; } }
    }
    const f = y.length ? forecastSeries(y, sm, days, 3) : forecastSeries([0], cm, days, 3);
    stats.pairs++; stats[f.sufficiency]++; if (f.seasonal?.isSeasonal) stats.seasonal++; if (f.mape !== null) { stats.mapeSum += f.mape; stats.mapeN++; }
    for (let k = 0; k < 3; k++) {
      const ps = monthStart(cy, cm + k), pe = new Date(monthStart(cy, cm + k + 1).getTime() - 86400_000);
      results.push({ institution_id: inst, run_id: run.id, branch_id: g.branch, medicine_id: g.med, period_start: ymd(ps), period_end: ymd(pe), method: f.method,
        yhat: f.yhat[k], yhat_lower: f.lower[k], yhat_upper: f.upper[k], data_points: days, sufficiency: f.sufficiency,
        explanation: JSON.stringify(k === 0 ? { label: f.label, mape: f.mape, mae: f.mae, candidates: f.candidates, seasonal: f.seasonal, sigma: f.sigma, note: f.note, months: f.months, history: y.slice(-24), history_start: y.length ? ymd(monthStart(cy, cm - Math.min(y.length, 24))) : null } : { label: f.label }) });
    }
    if (f.seasonal) profiles.push({ institution_id: inst, branch_id: g.branch, medicine_id: g.med, month_indices: f.seasonal.indices, seasonality_strength: f.seasonal.strength, is_seasonal: f.seasonal.isSeasonal, years_of_data: Math.round((f.months / 12) * 10) / 10 });
  }
  for (let i = 0; i < results.length; i += 500) await tx.insertInto('forecast_results').values(results.slice(i, i + 500)).execute();
  for (const p of profiles) await tx.insertInto('seasonal_profiles').values({ ...p, computed_at: new Date() })
    .onConflict((oc) => oc.columns(['institution_id', 'branch_id', 'medicine_id']).doUpdateSet({ month_indices: p.month_indices, seasonality_strength: p.seasonality_strength, is_seasonal: p.is_seasonal, years_of_data: p.years_of_data, computed_at: new Date() })).execute();

  // كشف الشذوذ: كل أسبوع من آخر 8 أسابيع مقابل 26 أسبوعاً قبلها
  const weeks = (await sql<any>`SELECT branch_id, medicine_id, (current_date - day) / 7 w, sum(qty) q FROM midad.consumption_daily
    WHERE day >= current_date - 34 * 7 AND day < current_date GROUP BY 1,2,3`.execute(tx)).rows;
  const wg = new Map<string, number[]>();
  for (const r of weeks) { const k = `${r.branch_id}|${r.medicine_id}`; if (!wg.has(k)) wg.set(k, Array(34).fill(0)); wg.get(k)![Number(r.w)] = Number(r.q); }
  // تعديل موسمي: تُقسم قيمة كل أسبوع على مؤشر شهرها للأصناف الموسمية، حتى لا يُعدّ دخول الموسم المعتاد شذوذاً
  const seasonalIdx = new Map(profiles.filter((p) => p.is_seasonal).map((p) => [`${p.branch_id}|${p.medicine_id}`, p.month_indices as number[]]));
  const weekMonth = (w: number) => new Date(Date.now() - (w * 7 + 3) * 86400_000).getUTCMonth();
  for (const [k, raw] of wg) {
    const idx = seasonalIdx.get(k);
    const arr = idx ? raw.map((v, w) => v / Math.max(Number(idx[weekMonth(w)]) || 1, 0.2)) : raw;
    // خط أساس متين: الوسيط والانحراف المطلق الوسيط، مع حد أدنى للتشتت الطبيعي للأعداد (√الوسيط و15%)
    const base = arr.slice(8, 34).slice().sort((a, b) => a - b); const med = (base[12] + base[13]) / 2;
    const mad = base.map((x) => Math.abs(x - med)).sort((a, b) => a - b); const madv = (mad[12] + mad[13]) / 2;
    const m = med, sd = Math.max(1.4826 * madv, Math.sqrt(med), 0.15 * med);
    if (m < 3) continue;
    // المطلوب اكتشاف الارتفاع غير المعتاد؛ الانخفاض غالباً سببه نفاد المخزون وليس الطلب
    for (let w = 0; w < 8; w++) {
      const z = (arr[w] - m) / sd;
      if (z < 3.5 || arr[w] < 1.5 * m || arr[w] - m < 5) continue;
      const [branch, med] = k.split('|');
      const ws = ymd(new Date(Date.now() - (w + 1) * 7 * 86400_000 + 86400_000)), we = ymd(new Date(Date.now() - w * 7 * 86400_000));
      const exists = await tx.selectFrom('anomaly_alerts').select('id').where('branch_id', '=', branch).where('medicine_id', '=', med).where('window_start', '=', ws).executeTakeFirst();
      if (exists) continue;
      const expected = idx ? m * (Number(idx[weekMonth(w)]) || 1) : m;
      await tx.insertInto('anomaly_alerts').values({ institution_id: inst, branch_id: branch, medicine_id: med, window_start: ws, window_end: we, observed_qty: raw[w],
        baseline_mean: Math.round(expected * 100) / 100, baseline_std: Math.round(sd * (idx ? Number(idx[weekMonth(w)]) || 1 : 1) * 100) / 100, z_score: Math.round(z * 100) / 100,
        evidence: JSON.stringify({ rule: `أعلى من المعتاد: z ≥ 3.5 و≥ 150% من وسيط 26 أسبوعاً سابقة${idx ? ' بعد التعديل الموسمي' : ''}`, seasonal_adjusted: !!idx, recent_weeks: raw.slice(0, 8).reverse() }), status: 'new' }).execute();
      anomalies++;
      await notify(tx, req, { permission: 'forecast.view', branchId: branch }, { kind: 'anomaly', severity: 'warning', title: 'استهلاك أعلى من المعتاد بشكل لافت',
        body: `أسبوع ${ws}: ${raw[w]} مقابل المتوقع ${Math.round(expected)}`, link: `/forecast/${med}?branchId=${branch}`, dedupeKey: `anom:${branch}:${med}:${ws}` });
    }
  }
  const metrics = { ...stats, avg_mape: stats.mapeN ? Math.round((stats.mapeSum / stats.mapeN) * 10) / 10 : null, anomalies };
  await tx.updateTable('forecast_runs').set({ status: 'succeeded', finished_at: new Date(), backtest_metrics: JSON.stringify(metrics) }).where('id', '=', run.id).execute();
  await audit(tx, { institutionId: inst, actorId: req.auth!.userId, action: 'forecast_run', entityType: 'forecast_run', entityId: run.id, after: metrics });
  return { runId: run.id, ...metrics };
}

async function latestRun(tx: Transaction<any>) {
  return tx.selectFrom('forecast_runs').selectAll().where('status', '=', 'succeeded').orderBy('finished_at', 'desc').limit(1).executeTakeFirst();
}

export async function forecastRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  app.post('/api/forecast/run', auth, async (req) => {
    requirePermission(req, 'forecast.run');
    return withTenant(tenant(req), (tx) => runForecast(tx, req));
  });

  // ملخص التنبؤ مع توصيات الطلب
  app.get('/api/forecast', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const q = z.object({ branchId: uuid.optional(), search: z.string().trim().max(100).optional(), filter: z.enum(['all', 'reorder', 'seasonal', 'insufficient']).default('all') }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      const run = await latestRun(tx);
      if (!run) return { run: null, items: [] };
      const st = await tx.selectFrom('institution_settings').selectAll().executeTakeFirst();
      const rows = (await sql<any>`
        WITH r AS (SELECT * FROM midad.forecast_results WHERE run_id = ${run.id}),
        a AS (SELECT branch_id, medicine_id, sum(qty_available) avail FROM midad.v_branch_medicine_stock GROUP BY 1,2),
        o AS (SELECT po.branch_id, i.medicine_id, sum(i.qty_ordered - i.qty_received) q FROM midad.purchase_orders po JOIN midad.purchase_order_items i ON i.po_id = po.id
               WHERE po.status IN ('new','under_review','approved','sent','partially_received') GROUP BY 1,2)
        SELECT r0.branch_id, b.name_ar branch_name, m.id medicine_id, m.code, m.name_ar, m.unit, r0.method, r0.sufficiency, r0.yhat m0, r0.yhat_lower l0, r0.yhat_upper u0, r1.yhat m1, r2.yhat m2,
               r0.explanation, coalesce(a.avail,0) available, coalesce(o.q,0) on_order, coalesce(s.lead_time_days, ${st?.default_lead_time_days ?? 14}) lead_time, sp.is_seasonal
          FROM r r0 JOIN r r1 ON r1.branch_id = r0.branch_id AND r1.medicine_id = r0.medicine_id AND r1.period_start = (r0.period_start + interval '1 month')::date
          JOIN r r2 ON r2.branch_id = r0.branch_id AND r2.medicine_id = r0.medicine_id AND r2.period_start = (r0.period_start + interval '2 month')::date
          JOIN midad.medicines m ON m.id = r0.medicine_id JOIN midad.branches b ON b.id = r0.branch_id
          LEFT JOIN a ON a.branch_id = r0.branch_id AND a.medicine_id = r0.medicine_id LEFT JOIN o ON o.branch_id = r0.branch_id AND o.medicine_id = r0.medicine_id
          LEFT JOIN midad.branch_medicine_settings s ON s.branch_id = r0.branch_id AND s.medicine_id = r0.medicine_id
          LEFT JOIN midad.seasonal_profiles sp ON sp.branch_id = r0.branch_id AND sp.medicine_id = r0.medicine_id
         WHERE r0.period_start = (SELECT min(period_start) FROM r)
           AND (${branchId ?? null}::uuid IS NULL OR r0.branch_id = ${branchId ?? null})
           AND (${req.auth!.branchScope ?? null}::uuid[] IS NULL OR r0.branch_id = ANY(${req.auth!.branchScope ?? null}::uuid[]))
           AND (${q.search ?? null}::text IS NULL OR m.name_ar ILIKE '%' || ${q.search ?? null} || '%' OR m.code ILIKE '%' || ${q.search ?? null} || '%')
         ORDER BY m.name_ar, b.name_ar`.execute(tx)).rows;
      let items = rows.map((r: any) => {
        const daily = Number(r.m0) / 30;
        const ro = reorder(daily, Number(r.explanation?.sigma ?? 0), Number(r.lead_time), Number(st?.service_level ?? 0.95), Number(r.available), Number(r.on_order));
        return { ...r, label: METHOD_LABEL[r.method], mape: r.explanation?.mape ?? null, days_of_cover: daily > 0 ? Math.round(Number(r.available) / daily) : null, reorder: ro, explanation: undefined };
      });
      if (q.filter === 'reorder') items = items.filter((i: any) => i.reorder.suggested > 0);
      if (q.filter === 'seasonal') items = items.filter((i: any) => i.is_seasonal);
      if (q.filter === 'insufficient') items = items.filter((i: any) => i.sufficiency === 'insufficient' || i.sufficiency === 'limited');
      return { run: { id: run.id, finished_at: run.finished_at, metrics: run.backtest_metrics }, serviceLevel: Number(st?.service_level ?? 0.95), items };
    });
  });

  // تفاصيل دواء: السجل الشهري، التنبؤ بفترة الثقة، الطرق المرشحة، الموسمية، وحساب نقطة إعادة الطلب
  app.get('/api/forecast/medicine/:id', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ branchId: uuid.optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      const med = await tx.selectFrom('medicines').select(['id', 'name_ar', 'code', 'unit']).where('id', '=', id).executeTakeFirst();
      if (!med) throw NotFound('الدواء غير موجود');
      const run = await latestRun(tx);
      const branches = (await sql<any>`SELECT DISTINCT r.branch_id, b.name_ar FROM midad.forecast_results r JOIN midad.branches b ON b.id = r.branch_id WHERE r.run_id = ${run?.id ?? null} AND r.medicine_id = ${id}
        AND (${req.auth!.branchScope ?? null}::uuid[] IS NULL OR r.branch_id = ANY(${req.auth!.branchScope ?? null}::uuid[])) ORDER BY 2`.execute(tx)).rows;
      const branchId = q.branchId ?? branches[0]?.branch_id; if (branchId) pickBranch(req, branchId);
      const history = (await sql<any>`SELECT to_char(date_trunc('month', day), 'YYYY-MM') m, sum(qty) q, bool_or(source = 'ledger') ledger FROM midad.consumption_daily
        WHERE branch_id = ${branchId ?? null} AND medicine_id = ${id} AND day >= date_trunc('month', current_date) - interval '24 months' GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
      const fc = run ? await tx.selectFrom('forecast_results').selectAll().where('run_id', '=', run.id).where('medicine_id', '=', id).where('branch_id', '=', branchId ?? '00000000-0000-0000-0000-000000000000').orderBy('period_start').execute() : [];
      const sp = branchId ? await tx.selectFrom('seasonal_profiles').selectAll().where('branch_id', '=', branchId).where('medicine_id', '=', id).executeTakeFirst() : null;
      const st = await tx.selectFrom('institution_settings').selectAll().executeTakeFirst();
      const avail = (await sql<any>`SELECT coalesce(sum(qty_available),0) a FROM midad.v_branch_medicine_stock WHERE branch_id = ${branchId ?? null} AND medicine_id = ${id}`.execute(tx)).rows[0].a;
      const set = branchId ? await tx.selectFrom('branch_medicine_settings').selectAll().where('branch_id', '=', branchId).where('medicine_id', '=', id).executeTakeFirst() : null;
      const onOrder = (await sql<any>`SELECT coalesce(sum(i.qty_ordered - i.qty_received),0) q FROM midad.purchase_orders po JOIN midad.purchase_order_items i ON i.po_id = po.id
        WHERE po.branch_id = ${branchId ?? null} AND i.medicine_id = ${id} AND po.status IN ('new','under_review','approved','sent','partially_received')`.execute(tx)).rows[0].q;
      const anomalies = await tx.selectFrom('anomaly_alerts').selectAll().where('medicine_id', '=', id).where('branch_id', '=', branchId ?? '00000000-0000-0000-0000-000000000000').orderBy('window_start', 'desc').limit(10).execute();
      const ex = fc[0]?.explanation as any;
      const lead = Number(set?.lead_time_days ?? st?.default_lead_time_days ?? 14);
      const ro = fc[0] ? reorder(Number(fc[0].yhat) / 30, Number(ex?.sigma ?? 0), lead, Number(st?.service_level ?? 0.95), Number(avail), Number(onOrder)) : null;
      return { medicine: med, branches, branchId, run: run ? { id: run.id, finished_at: run.finished_at } : null, history, forecast: fc.map((f) => ({ period_start: f.period_start, yhat: f.yhat, lower: f.yhat_lower, upper: f.yhat_upper })),
        method: fc[0]?.method ?? null, label: fc[0] ? METHOD_LABEL[fc[0].method] : null, sufficiency: fc[0]?.sufficiency ?? null, dataDays: fc[0]?.data_points ?? 0, explanation: ex ?? null,
        seasonal: sp, available: Number(avail), onOrder: Number(onOrder), leadTime: lead, serviceLevel: Number(st?.service_level ?? 0.95), reorder: ro, anomalies,
        sources: ['سجل الاستهلاك اليومي (consumption_daily): بيانات تاريخية مستوردة + الصرف الفعلي من سجل الحركات', 'أرصدة المخزون الحالية', 'طلبات الشراء المفتوحة', 'إعدادات المؤسسة (مستوى الخدمة ومدة التوريد)'] };
    });
  });

  app.get('/api/forecast/anomalies', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const q = z.object({ status: z.enum(['new', 'acknowledged', 'dismissed', 'all']).default('new') }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      let b = tx.selectFrom('anomaly_alerts as a').innerJoin('medicines as m', 'm.id', 'a.medicine_id').innerJoin('branches as br', 'br.id', 'a.branch_id')
        .selectAll('a').select(['m.name_ar', 'br.name_ar as branch_name']).orderBy('a.window_start', 'desc').limit(100);
      if (q.status !== 'all') b = b.where('a.status', '=', q.status);
      if (req.auth!.branchScope) b = b.where('a.branch_id', 'in', req.auth!.branchScope);
      return { items: await b.execute() };
    });
  });
  app.post('/api/forecast/anomalies/:id', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { status } = z.object({ status: z.enum(['acknowledged', 'dismissed']) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.updateTable('anomaly_alerts').set({ status }).where('id', '=', id).executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw NotFound('التنبيه غير موجود');
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'anomaly_' + status, entityType: 'anomaly_alert', entityId: id });
      return { ok: true };
    });
  });

  // الهدر الفعلي (حركات التخلص والتلف وفقد التحويل وفروقات الجرد) والهدر المحتمل (كميات ستنتهي قبل استهلاكها)
  app.get('/api/waste', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const q = z.object({ branchId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    const from = q.from ?? ymd(new Date(Date.now() - 365 * 86400_000)), to = q.to ?? ymd(new Date());
    const sc = req.auth!.branchScope ?? null;
    return withTenant(tenant(req), async (tx) => {
      const actual = (await sql<any>`SELECT mv.movement_type kind, to_char(mv.performed_at, 'YYYY-MM') AS month, c.name_ar category, m.id medicine_id, m.name_ar, br.name_ar branch_name,
          sum(-mv.qty_delta) qty, sum(-mv.qty_delta * coalesce(mv.unit_cost, 0)) value
        FROM midad.stock_movements mv JOIN midad.medicines m ON m.id = mv.medicine_id LEFT JOIN midad.categories c ON c.id = m.category_id JOIN midad.branches br ON br.id = mv.branch_id
        WHERE (mv.movement_type IN ('disposal','damage','transfer_loss') OR (mv.movement_type = 'count_adjustment' AND mv.qty_delta < 0))
          AND mv.performed_at::date BETWEEN ${from}::date AND ${to}::date
          AND (${branchId ?? null}::uuid IS NULL OR mv.branch_id = ${branchId ?? null}) AND (${sc}::uuid[] IS NULL OR mv.branch_id = ANY(${sc}::uuid[]))
        GROUP BY 1,2,3,4,5,6`.execute(tx)).rows;
      const transit = (await sql<any>`SELECT to_char(t.received_at, 'YYYY-MM') AS month, m.name_ar, sum(i.qty_sent - i.qty_received) qty, sum((i.qty_sent - i.qty_received) * coalesce(b.unit_cost,0)) value
        FROM midad.transfer_items i JOIN midad.transfers t ON t.id = i.transfer_id JOIN midad.batches b ON b.id = i.batch_id JOIN midad.medicines m ON m.id = b.medicine_id
        WHERE i.qty_received < i.qty_sent AND t.received_at::date BETWEEN ${from}::date AND ${to}::date
          AND (${branchId ?? null}::uuid IS NULL OR t.to_branch_id = ${branchId ?? null}) AND (${sc}::uuid[] IS NULL OR t.to_branch_id = ANY(${sc}::uuid[])) GROUP BY 1,2`.execute(tx)).rows;
      const reasons = (await sql<any>`SELECT i.reason, sum(i.qty_received) qty, sum(i.qty_received * coalesce(i.unit_cost,0)) value FROM midad.disposal_report_items i JOIN midad.disposal_reports d ON d.id = i.report_id
        WHERE i.qty_received > 0 AND d.updated_at::date BETWEEN ${from}::date AND ${to}::date AND (${branchId ?? null}::uuid IS NULL OR d.branch_id = ${branchId ?? null})
          AND (${sc}::uuid[] IS NULL OR d.branch_id = ANY(${sc}::uuid[])) GROUP BY 1 ORDER BY 3 DESC`.execute(tx)).rows;
      const potential = await atRisk(tx, branchId, sc);
      const sum = (a: any[], k: string) => Math.round(a.reduce((s, x) => s + Number(x[k]), 0) * 1000) / 1000;
      const byMonth: Record<string, { qty: number; value: number }> = {};
      for (const r of [...actual, ...transit]) { byMonth[r.month] ??= { qty: 0, value: 0 }; byMonth[r.month].qty += Number(r.qty); byMonth[r.month].value += Number(r.value); }
      const byKind: Record<string, { qty: number; value: number }> = {};
      for (const r of actual) { byKind[r.kind] ??= { qty: 0, value: 0 }; byKind[r.kind].qty += Number(r.qty); byKind[r.kind].value += Number(r.value); }
      if (transit.length) byKind.transit_variance = { qty: sum(transit, 'qty'), value: sum(transit, 'value') };
      const topMap = new Map<string, any>();
      for (const r of actual) { const t = topMap.get(r.medicine_id) ?? { name_ar: r.name_ar, category: r.category, qty: 0, value: 0 }; t.qty += Number(r.qty); t.value += Number(r.value); topMap.set(r.medicine_id, t); }
      return { from, to, actual: { qty: sum(actual, 'qty') + sum(transit, 'qty'), value: Math.round((sum(actual, 'value') + sum(transit, 'value')) * 1000) / 1000, byKind, byMonth: Object.entries(byMonth).sort().map(([month, v]) => ({ month, ...v })),
        top: [...topMap.values()].sort((a, b) => b.value - a.value).slice(0, 10), reasons },
        potential: { qty: sum(potential, 'at_risk'), value: Math.round(potential.reduce((s, x) => s + x.at_risk * Number(x.unit_cost ?? 0), 0) * 1000) / 1000, items: potential.slice(0, 100) },
        method: 'الهدر المحتمل = لكل دفعة (بترتيب الأقرب انتهاءً) الكمية التي لن تُستهلك قبل تاريخ انتهائها بمعدل الاستهلاك اليومي الحالي' };
    });
  });

  // المخزون الراكد واقتراحات إعادة التوزيع بين الفروع
  app.get('/api/dead-stock', auth, async (req) => {
    requirePermission(req, 'forecast.view');
    const q = z.object({ branchId: uuid.optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      const st = await tx.selectFrom('institution_settings').selectAll().executeTakeFirst();
      const days = Number(st?.dead_stock_days ?? 90);
      const sc = req.auth!.branchScope ?? null;
      const dead = (await sql<any>`SELECT sb.branch_id, br.name_ar branch_name, m.id medicine_id, m.name_ar, m.unit, b.id batch_id, b.batch_no, b.exp_date, b.unit_cost, sum(sb.qty_on_hand) qty,
          (SELECT max(performed_at) FROM midad.stock_movements mv WHERE mv.branch_id = sb.branch_id AND mv.medicine_id = m.id AND mv.movement_type = 'dispense') last_dispense,
          (array_agg(sb.location_id ORDER BY sb.qty_on_hand DESC))[1] location_id
        FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id AND b.status = 'active' JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id
        WHERE sb.qty_on_hand > 0 AND b.exp_date > current_date AND coalesce(b.first_received_at, b.created_at) < now() - make_interval(days => ${days})
          AND NOT EXISTS (SELECT 1 FROM midad.stock_movements mv WHERE mv.branch_id = sb.branch_id AND mv.medicine_id = m.id AND mv.movement_type = 'dispense' AND mv.performed_at > now() - make_interval(days => ${days}))
          AND (${branchId ?? null}::uuid IS NULL OR sb.branch_id = ${branchId ?? null}) AND (${sc}::uuid[] IS NULL OR sb.branch_id = ANY(${sc}::uuid[]))
        GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY b.exp_date`.execute(tx)).rows;
      const risk = await atRisk(tx, branchId, sc);
      const candidates = [...risk.filter((r) => r.at_risk > 0).map((r) => ({ ...r, why: 'سينتهي قبل استهلاكه' })),
        ...dead.map((d: any) => ({ ...d, at_risk: Number(d.qty), why: `لم يُصرف منذ ${days} يوماً` }))];
      const suggestions = await redistribute(tx, candidates);
      return { deadStockDays: days, dead, suggestions };
    });
  });
}

// يحسب لكل دفعة الكمية المعرضة للانتهاء قبل الاستهلاك بترتيب FEFO
async function atRisk(tx: Transaction<any>, branchId: string | null | undefined, scope: string[] | null) {
  const rows = (await sql<any>`
    WITH rate AS (SELECT branch_id, medicine_id, sum(qty) / 90.0 daily FROM midad.consumption_daily WHERE day >= current_date - 90 GROUP BY 1,2)
    SELECT sb.branch_id, br.name_ar branch_name, m.id medicine_id, m.name_ar, m.unit, b.id batch_id, b.batch_no, b.exp_date, b.unit_cost,
           (b.exp_date - current_date) days_left, sum(sb.qty_on_hand - sb.qty_reserved) qty, coalesce(max(rate.daily), 0) daily,
           (array_agg(sb.location_id ORDER BY sb.qty_on_hand DESC))[1] location_id
      FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id AND b.status = 'active' JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id
      LEFT JOIN rate ON rate.branch_id = sb.branch_id AND rate.medicine_id = m.id
     WHERE sb.qty_on_hand - sb.qty_reserved > 0 AND b.exp_date >= current_date
       AND (${branchId ?? null}::uuid IS NULL OR sb.branch_id = ${branchId ?? null}) AND (${scope}::uuid[] IS NULL OR sb.branch_id = ANY(${scope}::uuid[]))
     GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY sb.branch_id, m.id, b.exp_date`.execute(tx)).rows;
  const out: any[] = []; let key = ''; let used = 0;
  for (const r of rows) {
    const k = r.branch_id + r.medicine_id; if (k !== key) { key = k; used = 0; }
    const capacity = Math.max(Number(r.daily) * Number(r.days_left) - used, 0);
    const consumed = Math.min(Number(r.qty), capacity); used += consumed;
    const at = Math.floor(Number(r.qty) - consumed);
    if (at > 0) out.push({ ...r, qty: Number(r.qty), daily: Math.round(Number(r.daily) * 100) / 100, at_risk: at });
  }
  return out.sort((a, b) => b.at_risk * Number(b.unit_cost ?? 0) - a.at_risk * Number(a.unit_cost ?? 0));
}

// لكل كمية معرضة: أفضل فرع آخر يستطيع استهلاكها قبل الانتهاء (معدل استهلاكه × الأيام المتبقية − رصيده الحالي)
async function redistribute(tx: Transaction<any>, items: any[]) {
  if (!items.length) return [];
  const meds = [...new Set(items.map((i) => i.medicine_id))];
  const others = (await sql<any>`WITH rate AS (SELECT branch_id, medicine_id, sum(qty) / 90.0 daily FROM midad.consumption_daily WHERE day >= current_date - 90 AND medicine_id = ANY(${meds}::uuid[]) GROUP BY 1,2),
      stock AS (SELECT branch_id, medicine_id, sum(qty_available) q FROM midad.v_branch_medicine_stock WHERE medicine_id = ANY(${meds}::uuid[]) GROUP BY 1,2)
    SELECT rate.branch_id, br.name_ar branch_name, rate.medicine_id, rate.daily, coalesce(stock.q, 0) stock FROM rate JOIN midad.branches br ON br.id = rate.branch_id AND br.is_active
      LEFT JOIN stock ON stock.branch_id = rate.branch_id AND stock.medicine_id = rate.medicine_id WHERE rate.daily > 0`.execute(tx)).rows;
  const used = new Map<string, number>(); const out: any[] = [];
  for (const it of items) {
    const days = Math.max(Math.round((new Date(String(it.exp_date).slice(0, 10)).getTime() - Date.now()) / 86400_000) - 14, 0); // 14 يوماً للنقل والصرف
    if (days < 14) continue;
    const best = others.filter((o) => o.medicine_id === it.medicine_id && o.branch_id !== it.branch_id)
      .map((o) => ({ ...o, cap: Math.floor(Number(o.daily) * days - Number(o.stock) - (used.get(o.branch_id + o.medicine_id) ?? 0)) })).filter((o) => o.cap >= 1).sort((a, b) => b.cap - a.cap)[0];
    if (!best) continue;
    const qty = Math.min(it.at_risk, best.cap);
    if (qty < 5) continue;
    used.set(best.branch_id + best.medicine_id, (used.get(best.branch_id + best.medicine_id) ?? 0) + qty);
    out.push({ medicine_id: it.medicine_id, name_ar: it.name_ar, unit: it.unit, batch_id: it.batch_id, batch_no: it.batch_no, exp_date: it.exp_date, location_id: it.location_id ?? null,
      from_branch_id: it.branch_id, from_branch: it.branch_name, to_branch_id: best.branch_id, to_branch: best.branch_name, qty, value: Math.round(qty * Number(it.unit_cost ?? 0) * 1000) / 1000,
      why: it.why, basis: `${best.branch_name} يستهلك ≈${Math.round(Number(best.daily) * 10) / 10} يومياً ولديه ${Number(best.stock)}؛ يمكنه استهلاك ${qty} قبل ${String(it.exp_date).slice(0, 10)}` });
  }
  return out;
}
