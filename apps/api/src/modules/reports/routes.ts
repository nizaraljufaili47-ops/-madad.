import type { FastifyInstance, FastifyReply } from 'fastify';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest } from '../../core/errors.js';
import { isoDate, pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

type Col = { key: string; header: string; width?: number };
const MOVE: Record<string, string> = { opening_balance: 'رصيد افتتاحي', receipt: 'استلام', dispense: 'صرف', return_from_patient: 'إرجاع من مريض', transfer_out: 'تحويل صادر',
  transfer_in: 'تحويل وارد', transfer_loss: 'فرق تحويل', disposal: 'تخلص', recall_return: 'إرجاع مسحوب', count_adjustment: 'تسوية جرد', damage: 'تالف', correction: 'تصحيح' };
const BUCKET: Record<string, string> = { expired: 'منتهٍ', within_30: 'خلال 30 يوماً', within_60: 'خلال 60 يوماً', within_90: 'خلال 90 يوماً', safe: 'آمن' };

export async function send(reply: FastifyReply, format: string, name: string, title: string, cols: Col[], rows: any[]) {
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const body = '﻿' + [cols.map((c) => esc(c.header)).join(','), ...rows.map((r) => cols.map((c) => esc(r[c.key])).join(','))].join('\r\n');
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}-${stamp}.csv"`);
    return reply.send(body);
  }
  const wb = new ExcelJS.Workbook(); wb.creator = 'MADAD';
  const ws = wb.addWorksheet(title.slice(0, 30), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }] });
  ws.mergeCells(1, 1, 1, cols.length); ws.getCell(1, 1).value = `مَدَد — ${title}`; ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF1B1E4B' } };
  ws.getCell(2, 1).value = `تاريخ الإصدار: ${new Date().toLocaleString('ar-OM', { timeZone: 'Asia/Muscat' })}`; ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF5E6382' } };
  ws.columns = cols.map((c) => ({ key: c.key, width: c.width ?? 16 }));
  const h = ws.getRow(3); cols.forEach((c, i) => { const cell = h.getCell(i + 1); cell.value = c.header; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B1E4B' } }; });
  rows.forEach((r) => ws.addRow(cols.map((c) => { const v = r[c.key]; return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v; })));
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cols.length } };
  const buf = await wb.xlsx.writeBuffer();
  reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="${name}-${stamp}.xlsx"`);
  return reply.send(Buffer.from(buf));
}

const IMPORT_COLS = ['code', 'name_ar', 'name_en', 'generic_name', 'category', 'dosage_form', 'strength', 'unit', 'storage', 'barcode'];
const STORAGE: Record<string, string> = { room: 'room', cool: 'cool', fridge: 'fridge', freezer: 'freezer', 'حرارة الغرفة': 'room', 'بارد': 'cool', 'ثلاجة': 'fridge', 'مجمد': 'freezer' };

export async function reportRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const fmt = z.enum(['csv', 'xlsx']).default('xlsx');

  app.get('/api/reports/inventory', auth, async (req, reply) => {
    requirePermission(req, 'reports.view');
    const q = z.object({ format: fmt, branchId: uuid.optional() }).parse(req.query);
    const b = pickBranch(req, q.branchId); const scope = b ? [b] : req.auth!.branchScope;
    const rows = await withTenant(tenant(req), async (tx) => (await sql<any>`
      SELECT m.code, m.name_ar, m.dosage_form, m.strength, m.unit, c.name_ar category, br.name_ar branch, b.batch_no, b.exp_date::text exp_date,
             l.name_ar location, sb.qty_on_hand, sb.qty_reserved, b.unit_cost, round(sb.qty_on_hand * coalesce(b.unit_cost,0), 3) AS value,
             CASE b.status WHEN 'active' THEN 'نشطة' WHEN 'quarantined' THEN 'معزولة' WHEN 'recalled' THEN 'مسحوبة' ELSE b.status END status
        FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id
        LEFT JOIN midad.categories c ON c.id = m.category_id JOIN midad.branches br ON br.id = sb.branch_id JOIN midad.storage_locations l ON l.id = sb.location_id
       WHERE sb.qty_on_hand > 0 AND ${scope ? sql`sb.branch_id = ANY(${scope}::uuid[])` : sql`true`}
       ORDER BY m.name_ar, b.exp_date`.execute(tx)).rows);
    return send(reply, q.format, 'madad-inventory', 'تقرير المخزون', [
      { key: 'code', header: 'الرمز', width: 12 }, { key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'dosage_form', header: 'الشكل' }, { key: 'strength', header: 'التركيز' },
      { key: 'category', header: 'التصنيف' }, { key: 'branch', header: 'الفرع', width: 22 }, { key: 'location', header: 'الموقع' }, { key: 'batch_no', header: 'التشغيلة' },
      { key: 'exp_date', header: 'الانتهاء', width: 12 }, { key: 'qty_on_hand', header: 'الكمية', width: 10 }, { key: 'unit', header: 'الوحدة', width: 10 },
      { key: 'qty_reserved', header: 'محجوز', width: 10 }, { key: 'unit_cost', header: 'تكلفة الوحدة (ر.ع)', width: 14 }, { key: 'value', header: 'القيمة (ر.ع)', width: 12 },
      { key: 'status', header: 'الحالة', width: 10 }], rows);
  });

  app.get('/api/reports/expiry', auth, async (req, reply) => {
    requirePermission(req, 'reports.view');
    const q = z.object({ format: fmt, branchId: uuid.optional(), bucket: z.enum(['all', 'expired', 'within_30', 'within_60', 'within_90']).default('all') }).parse(req.query);
    const b = pickBranch(req, q.branchId); const scope = b ? [b] : req.auth!.branchScope;
    const rows = await withTenant(tenant(req), async (tx) => (await sql<any>`
      SELECT * FROM (SELECT m.code, m.name_ar, br.name_ar branch, b.batch_no, b.exp_date::text exp_date, (b.exp_date - current_date) days_left, sb.qty_on_hand, m.unit,
             round(sb.qty_on_hand * coalesce(b.unit_cost,0),3) value,
             CASE WHEN b.exp_date < current_date THEN 'expired' WHEN b.exp_date <= current_date + 30 THEN 'within_30'
                  WHEN b.exp_date <= current_date + 60 THEN 'within_60' WHEN b.exp_date <= current_date + 90 THEN 'within_90' ELSE 'safe' END bucket
        FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id JOIN midad.branches br ON br.id = sb.branch_id
       WHERE sb.qty_on_hand > 0 AND ${scope ? sql`sb.branch_id = ANY(${scope}::uuid[])` : sql`true`}) x
       WHERE x.bucket <> 'safe' AND (${q.bucket} = 'all' OR x.bucket = ${q.bucket}) ORDER BY x.exp_date`.execute(tx)).rows.map((r) => ({ ...r, bucket: BUCKET[r.bucket] })));
    return send(reply, q.format, 'madad-expiry', 'تقرير الصلاحية', [
      { key: 'code', header: 'الرمز', width: 12 }, { key: 'name_ar', header: 'الدواء', width: 30 }, { key: 'branch', header: 'الفرع', width: 22 }, { key: 'batch_no', header: 'التشغيلة' },
      { key: 'exp_date', header: 'الانتهاء', width: 12 }, { key: 'days_left', header: 'الأيام المتبقية', width: 12 }, { key: 'bucket', header: 'التصنيف', width: 14 },
      { key: 'qty_on_hand', header: 'الكمية', width: 10 }, { key: 'unit', header: 'الوحدة', width: 10 }, { key: 'value', header: 'القيمة (ر.ع)', width: 12 }], rows);
  });

  app.get('/api/reports/movements', auth, async (req, reply) => {
    requirePermission(req, 'reports.view');
    const q = z.object({ format: fmt, branchId: uuid.optional(), from: isoDate, to: isoDate }).parse(req.query);
    if (q.from > q.to) throw BadRequest('تاريخ البداية بعد تاريخ النهاية');
    const b = pickBranch(req, q.branchId); const scope = b ? [b] : req.auth!.branchScope;
    const rows = await withTenant(tenant(req), async (tx) => (await sql<any>`
      SELECT to_char(mv.performed_at AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD HH24:MI') at, mv.movement_type, m.name_ar, b.batch_no, br.name_ar branch,
             mv.qty_delta, mv.balance_after, m.unit, mv.reason, u.full_name_ar user_name
        FROM midad.stock_movements mv JOIN midad.medicines m ON m.id = mv.medicine_id JOIN midad.batches b ON b.id = mv.batch_id
        JOIN midad.branches br ON br.id = mv.branch_id JOIN midad.users u ON u.id = mv.performed_by
       WHERE (mv.performed_at AT TIME ZONE 'Asia/Muscat')::date BETWEEN ${q.from}::date AND ${q.to}::date
         AND ${scope ? sql`mv.branch_id = ANY(${scope}::uuid[])` : sql`true`}
       ORDER BY mv.performed_at DESC LIMIT 50000`.execute(tx)).rows.map((r) => ({ ...r, movement_type: MOVE[r.movement_type] ?? r.movement_type })));
    return send(reply, q.format, 'madad-movements', 'سجل الحركات', [
      { key: 'at', header: 'الوقت', width: 17 }, { key: 'movement_type', header: 'النوع', width: 12 }, { key: 'name_ar', header: 'الدواء', width: 30 },
      { key: 'batch_no', header: 'التشغيلة' }, { key: 'branch', header: 'الفرع', width: 22 }, { key: 'qty_delta', header: 'الكمية', width: 10 },
      { key: 'balance_after', header: 'الرصيد بعد', width: 11 }, { key: 'unit', header: 'الوحدة', width: 10 }, { key: 'reason', header: 'السبب', width: 30 },
      { key: 'user_name', header: 'المستخدم', width: 18 }], rows);
  });

  app.get('/api/import/medicines/template', auth, async (req, reply) => {
    requirePermission(req, 'inventory.import_export');
    return send(reply, 'xlsx', 'madad-medicines-template', 'قالب استيراد الأدوية', IMPORT_COLS.map((k) => ({ key: k, header: k, width: 18 })), [
      { code: 'MED-001', name_ar: 'باراسيتامول 500 ملغ', name_en: 'Paracetamol 500mg', generic_name: 'Paracetamol', category: 'مسكنات', dosage_form: 'أقراص', strength: '500 mg', unit: 'علبة', storage: 'room', barcode: '' }]);
  });

  // استيراد الأدوية: تحقق سطراً بسطر؛ إما يُستورد الكل أو لا شيء، مع تقرير بالأخطاء
  app.post('/api/import/medicines', auth, async (req) => {
    requirePermission(req, 'inventory.import_export');
    const b = z.object({ fileName: z.string().max(200), contentBase64: z.string().max(7_000_000), dryRun: z.boolean().default(true) }).parse(req.body);
    const buf = Buffer.from(b.contentBase64, 'base64');
    let table: string[][] = [];
    if (/\.csv$/i.test(b.fileName)) {
      const text = buf.toString('utf8').replace(/^﻿/, '');
      table = text.split(/\r?\n/).filter((l) => l.trim()).map((line) => { const out: string[] = []; let cur = '', q = false;
        for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
          else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); });
    } else if (/\.xlsx$/i.test(b.fileName)) {
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
      const ws = wb.worksheets[0];
      ws.eachRow((row) => { table.push((row.values as any[]).slice(1).map((v) => (v == null ? '' : typeof v === 'object' && 'text' in v ? String(v.text) : String(v)).trim())); });
    } else throw BadRequest('صيغة الملف غير مدعومة؛ استخدم CSV أو XLSX');
    const hi = table.findIndex((r) => r.includes('code') && r.includes('name_ar'));
    if (hi === -1) throw BadRequest('لم يُعثر على صف العناوين (code, name_ar …). استخدم القالب');
    const header = table[hi]; const idx = (k: string) => header.indexOf(k);
    const data = table.slice(hi + 1).filter((r) => r.some((c) => c));
    if (data.length > 5000) throw BadRequest('الحد الأقصى 5000 صف في الملف الواحد');
    return withTenant(tenant(req), async (tx) => {
      const existing = new Set((await tx.selectFrom('medicines').select('code').execute()).map((r) => r.code));
      const barcodes = new Set((await tx.selectFrom('medicine_barcodes').select('barcode').execute()).map((r) => r.barcode));
      const cats = new Map((await tx.selectFrom('categories').select(['id', 'name_ar']).execute()).map((c) => [c.name_ar, c.id]));
      const seen = new Set<string>(); const errors: { row: number; message: string }[] = []; const valid: any[] = [];
      data.forEach((r, i) => {
        const rowNo = hi + i + 2; const g = (k: string) => (idx(k) >= 0 ? r[idx(k)] ?? '' : '');
        const e: string[] = [];
        const code = g('code'), name = g('name_ar'), form = g('dosage_form'), unit = g('unit'), storage = STORAGE[g('storage') || 'room'], barcode = g('barcode');
        if (!code) e.push('الرمز مفقود'); else if (existing.has(code)) e.push(`الرمز ${code} موجود مسبقاً`); else if (seen.has(code)) e.push(`الرمز ${code} مكرر في الملف`);
        if (name.length < 2) e.push('اسم الدواء مفقود'); if (!form) e.push('الشكل الدوائي مفقود'); if (!unit) e.push('الوحدة مفقودة');
        if (!storage) e.push(`قيمة التخزين «${g('storage')}» غير معروفة (room/cool/fridge/freezer)`);
        if (barcode && barcodes.has(barcode)) e.push(`الباركود ${barcode} مستخدم مسبقاً`);
        seen.add(code);
        if (e.length) errors.push({ row: rowNo, message: e.join('، ') });
        else valid.push({ code, name, nameEn: g('name_en') || null, generic: g('generic_name') || null, category: g('category') || null, form, strength: g('strength') || null, unit, storage, barcode: barcode || null });
      });
      if (b.dryRun || errors.length) return { dryRun: b.dryRun, total: data.length, valid: valid.length, errors, imported: 0 };
      for (const v of valid) {
        let catId = v.category ? cats.get(v.category) : null;
        if (v.category && !catId) { catId = (await tx.insertInto('categories').values({ institution_id: req.auth!.institutionId, name_ar: v.category }).returning('id').executeTakeFirstOrThrow()).id; cats.set(v.category, catId!); }
        const m = await tx.insertInto('medicines').values({ institution_id: req.auth!.institutionId, code: v.code, name_ar: v.name, name_en: v.nameEn, generic_name: v.generic,
          category_id: catId ?? null, dosage_form: v.form, strength: v.strength, unit: v.unit, storage_requirement: v.storage }).returning('id').executeTakeFirstOrThrow();
        if (v.barcode) await tx.insertInto('medicine_barcodes').values({ institution_id: req.auth!.institutionId, medicine_id: m.id, barcode: v.barcode }).execute();
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'import_medicines', entityType: 'medicine', after: { file: b.fileName, count: valid.length } });
      return { dryRun: false, total: data.length, valid: valid.length, errors: [], imported: valid.length };
    });
  });
}
