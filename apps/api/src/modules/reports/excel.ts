// ربط التقارير بـ Excel:
// 1) مصنّف واحد يجمع كل التقارير المسموح بها (ورقة لكل تقرير + فهرس بروابط داخلية)
// 2) رابط مباشر لتقرير يُضاف في Excel (البيانات ← من ويب) ويتحدّث بزر «تحديث الكل».
//    الرابط يحمل رمزاً سرياً يُحفظ مشفّراً ويُلغى في أي وقت، وتُعاد صلاحيات صاحبه في كل طلب.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { authenticate, loadSessionUser, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, Forbidden, NotFound, Unauthorized } from '../../core/errors.js';
import { assertBranch, isoDate, pickBranch, uuid } from '../../core/helpers.js';
import { db, sql, withTenant } from '../../db.js';
import { REPORTS } from './catalog.js';
import { send } from './routes.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const NAVY = 'FF1B1E4B';
const num = (v: unknown) => (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);

function sheetName(title: string, used: Set<string>) {
  let n = title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim(), k = 2;
  while (used.has(n)) n = `${title.slice(0, 25)} ${k++}`;
  used.add(n); return n;
}

export async function excelRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  // مصنّف Excel شامل
  app.get('/api/reports/workbook', auth, async (req, reply) => {
    requirePermission(req, 'reports.view');
    const q = z.object({ branchId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const from = q.from ?? daysAgo(90), to = q.to ?? today();
    if (from > to) throw BadRequest('تاريخ البداية بعد تاريخ النهاية');
    const b = pickBranch(req, q.branchId); const scope = b ? [b] : req.auth!.branchScope;
    const defs = REPORTS.filter((r) => r.perms.every((x) => req.auth!.permissions.has(x)));
    const { results, inst, branch } = await withTenant(tenant(req), async (tx) => {
      const results: { def: typeof REPORTS[number]; rows: any[] }[] = [];
      for (const def of defs) results.push({ def, rows: await def.run(tx, { scope, from, to, req }) });
      const inst = await tx.selectFrom('institutions').select('name_ar').where('id', '=', req.auth!.institutionId!).executeTakeFirst();
      const branch = b ? await tx.selectFrom('branches').select('name_ar').where('id', '=', b).executeTakeFirst() : null;
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'report_export', entityType: 'report', entityId: 'workbook', after: { from, to, branchId: b, reports: defs.length } });
      return { results, inst, branch };
    });
    const wb = new ExcelJS.Workbook(); wb.creator = 'MADAD'; wb.created = new Date();
    const used = new Set<string>(['الفهرس']);
    const idx = wb.addWorksheet('الفهرس', { views: [{ rightToLeft: true }] });
    idx.columns = [{ width: 6 }, { width: 38 }, { width: 18 }, { width: 12 }, { width: 60 }];
    idx.mergeCells(1, 1, 1, 5); idx.getCell(1, 1).value = `مَدَد — مصنّف التقارير الشامل · ${inst?.name_ar ?? ''}`; idx.getCell(1, 1).font = { bold: true, size: 15, color: { argb: NAVY } };
    idx.mergeCells(2, 1, 2, 5); idx.getCell(2, 1).value = `النطاق: ${branch?.name_ar ?? (scope ? 'فروعك' : 'كل الفروع')} · الفترة ${from} إلى ${to} · أُصدر ${new Date().toLocaleString('ar-OM', { timeZone: 'Asia/Muscat' })}`;
    idx.getCell(2, 1).font = { size: 10, color: { argb: 'FF5E6382' } };
    const hr = idx.getRow(4); ['#', 'التقرير', 'المجموعة', 'عدد الصفوف', 'الوصف'].forEach((h, i) => { const c = hr.getCell(i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; });
    results.forEach(({ def, rows }, i) => {
      const name = sheetName(def.title, used);
      const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }] });
      ws.mergeCells(1, 1, 1, def.cols.length); ws.getCell(1, 1).value = `${def.title}`; ws.getCell(1, 1).font = { bold: true, size: 13, color: { argb: NAVY } };
      ws.getCell(2, 1).value = { text: '← العودة إلى الفهرس', hyperlink: "#'الفهرس'!A1" }; ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF1E7A55' }, underline: true };
      ws.columns = def.cols.map((c) => ({ key: c.key, width: c.width ?? 16 }));
      const h = ws.getRow(3); def.cols.forEach((c, j) => { const cell = h.getCell(j + 1); cell.value = c.header; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; });
      rows.forEach((r) => ws.addRow(def.cols.map((c) => num(r[c.key]))));
      if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: def.cols.length } };
      const row = idx.addRow([i + 1, { text: def.title, hyperlink: `#'${name}'!A1` }, def.group, rows.length, def.desc]);
      row.getCell(2).font = { color: { argb: 'FF1E7A55' }, underline: true };
    });
    const buf = await wb.xlsx.writeBuffer();
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="madad-reports-${today()}.xlsx"`);
    return reply.send(Buffer.from(buf));
  });

  // روابط Excel المباشرة
  app.get('/api/reports/excel-links', auth, async (req) => {
    requirePermission(req, 'reports.view');
    return withTenant(tenant(req), async (tx) => ({
      items: (await tx.selectFrom('report_feed_tokens as t').leftJoin('branches as b', 'b.id', 't.branch_id')
        .select(['t.id', 't.report_key', 't.label', 't.period_days', 't.created_at', 't.expires_at', 't.last_used_at', 't.use_count', 't.revoked_at', 'b.name_ar as branch_name'])
        .where('t.user_id', '=', req.auth!.userId).orderBy('t.created_at', 'desc').limit(50).execute())
        .map((r: any) => ({ ...r, title: REPORTS.find((d) => d.key === r.report_key)?.title ?? r.report_key, active: !r.revoked_at && new Date(r.expires_at) > new Date() })),
    }));
  });
  app.post('/api/reports/excel-links', auth, async (req) => {
    requirePermission(req, 'reports.view');
    const b = z.object({ reportKey: z.string().max(40), branchId: uuid.optional().nullable(), periodDays: z.coerce.number().int().min(1).max(730).default(90),
      label: z.string().trim().max(80).optional() }).parse(req.body);
    const def = REPORTS.find((r) => r.key === b.reportKey); if (!def) throw NotFound('التقرير غير موجود');
    if (!def.perms.every((x) => req.auth!.permissions.has(x))) throw Forbidden();
    if (b.branchId) assertBranch(req, b.branchId);
    const token = randomBytes(32).toString('base64url');
    return withTenant(tenant(req), async (tx) => {
      const n = (await tx.selectFrom('report_feed_tokens').select(sql<number>`count(*)::int`.as('n')).where('user_id', '=', req.auth!.userId)
        .where('revoked_at', 'is', null).where('expires_at', '>', new Date()).executeTakeFirstOrThrow()).n;
      if (n >= 20) throw new AppError(409, 'too_many_links', 'وصلت إلى 20 رابطاً فعالاً. ألغِ رابطاً قديماً أولاً');
      const r = await tx.insertInto('report_feed_tokens').values({ institution_id: req.auth!.institutionId, user_id: req.auth!.userId, token_hash: sha(token),
        report_key: def.key, branch_id: b.branchId ?? null, period_days: b.periodDays, label: b.label || def.title }).returning(['id', 'expires_at']).executeTakeFirstOrThrow();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'excel_link_create', entityType: 'report', entityId: def.key, after: { linkId: r.id, branchId: b.branchId ?? null, periodDays: b.periodDays } });
      // الرمز يُعرض مرة واحدة فقط ولا يُحفظ إلا مشفّراً
      return { id: r.id, path: `/api/reports/feed/${token}.csv`, expiresAt: r.expires_at, title: def.title };
    });
  });
  app.delete('/api/reports/excel-links/:id', auth, async (req) => {
    requirePermission(req, 'reports.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.updateTable('report_feed_tokens').set({ revoked_at: new Date() }).where('id', '=', id).where('user_id', '=', req.auth!.userId)
        .where('revoked_at', 'is', null).returning('id').executeTakeFirst();
      if (!r) throw NotFound('الرابط غير موجود أو ملغى');
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'excel_link_revoke', entityType: 'report', entityId: id });
      return { ok: true };
    });
  });

  // ما يطلبه Excel: بلا جلسة، بالرمز فقط
  app.get('/api/reports/feed/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,60}(\.(csv|xlsx))?$/, 'رابط غير صالح') }).parse(req.params);
    const [raw, ext = 'csv'] = token.split('.');
    const t = (await sql<any>`SELECT * FROM midad.use_report_feed_token(${sha(raw)})`.execute(db)).rows[0];
    if (!t) throw Unauthorized('الرابط غير صالح أو انتهى أو أُلغي');
    const loaded = await loadSessionUser(t.user_id, t.institution_id);
    if (!loaded || !loaded.user.memberships.some((m) => m.institutionId === t.institution_id)) throw Unauthorized('صاحب الرابط لم يعد يملك وصولاً');
    const def = REPORTS.find((r) => r.key === t.report_key); if (!def) throw NotFound('التقرير غير موجود');
    if (!def.perms.every((x) => loaded.perms.has(x))) throw Forbidden('صاحب الرابط لم يعد يملك صلاحية هذا التقرير');
    if (t.branch_id && loaded.scope && !loaded.scope.includes(t.branch_id)) throw Forbidden('لا صلاحية على هذا الفرع');
    const scope = t.branch_id ? [t.branch_id] : loaded.scope;
    const from = daysAgo(Number(t.period_days)), to = today();
    const fakeReq: any = { auth: { userId: t.user_id, institutionId: t.institution_id, permissions: loaded.perms, branchScope: loaded.scope, user: loaded.user } };
    const rows = await withTenant({ userId: t.user_id, institutionId: t.institution_id }, (tx) => def.run(tx, { scope, from, to, req: fakeReq }));
    reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
    return send(reply, ext, `madad-${def.key}`, def.title, def.cols, rows);
  });
}
