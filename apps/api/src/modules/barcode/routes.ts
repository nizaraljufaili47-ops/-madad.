import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest } from '../../core/errors.js';
import { uuid } from '../../core/helpers.js';
import { withTenant } from '../../db.js';

// تحليل GS1: يدعم (01)…(17)…(10)… والصيغة الخام مع فاصل GS (\x1d). لا يُفترض وجود أي حقل غير مشفّر فعلاً.
export function parseGs1(raw: string) {
  const s = raw.trim().replace(/^\]d2|^\]C1|^\]Q3/, '');
  const out: { gtin?: string; expiry?: string; batch?: string; serial?: string; isGs1: boolean } = { isGs1: false };
  if (/^\(\d{2}\)/.test(s)) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]+)/g)) assign(m[1], m[2]);
  } else if (/^01\d{14}/.test(s) && s.length > 16) {
    let i = 0;
    while (i < s.length) {
      const ai = s.slice(i, i + 2);
      if (ai === '01') { assign('01', s.slice(i + 2, i + 16)); i += 16; }
      else if (ai === '17' || ai === '11') { assign(ai, s.slice(i + 2, i + 8)); i += 8; }
      else if (ai === '10' || ai === '21') { const end = s.indexOf('\x1d', i + 2); const v = end === -1 ? s.slice(i + 2) : s.slice(i + 2, end); assign(ai, v); i = end === -1 ? s.length : end + 1; }
      else break;
    }
  }
  function assign(ai: string, v: string) {
    out.isGs1 = true;
    if (ai === '01') out.gtin = v;
    if (ai === '17' && /^\d{6}$/.test(v)) { const yy = +v.slice(0, 2), mm = v.slice(2, 4), dd = v.slice(4, 6);
      const year = 2000 + yy; const day = dd === '00' ? String(new Date(year, +mm, 0).getDate()).padStart(2, '0') : dd; out.expiry = `${year}-${mm}-${day}`; }
    if (ai === '10') out.batch = v.trim();
    if (ai === '21') out.serial = v.trim();
  }
  return out;
}

export async function barcodeRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  app.get('/api/barcode/lookup', auth, async (req) => {
    requirePermission(req, 'barcode.use');
    const { code } = z.object({ code: z.string().min(3, 'الرمز قصير جداً').max(200) }).parse(req.query);
    const parsed = parseGs1(code);
    const keys = [code.trim(), parsed.gtin, parsed.gtin?.replace(/^0/, '')].filter(Boolean) as string[];
    return withTenant({ userId: req.auth!.userId, institutionId: req.auth!.institutionId }, async (tx) => {
      const bc = await tx.selectFrom('medicine_barcodes as mb').innerJoin('medicines as m', 'm.id', 'mb.medicine_id')
        .select(['m.id', 'm.code', 'm.name_ar', 'm.dosage_form', 'm.strength', 'm.unit', 'm.storage_requirement'])
        .where((eb) => eb.or([eb('mb.barcode', 'in', keys), eb('mb.gtin', 'in', keys)])).executeTakeFirst();
      const medicine = bc ?? await tx.selectFrom('medicines').select(['id', 'code', 'name_ar', 'dosage_form', 'strength', 'unit', 'storage_requirement']).where('code', '=', code.trim()).executeTakeFirst() ?? null;
      let batches: any[] = [];
      if (medicine) {
        let q = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('branches as br', 'br.id', 'sb.branch_id')
          .innerJoin('storage_locations as l', 'l.id', 'sb.location_id')
          .select(['b.id as batch_id', 'b.batch_no', 'b.exp_date', 'b.status', 'sb.qty_on_hand', 'sb.branch_id', 'br.name_ar as branch_name', 'sb.location_id', 'l.name_ar as location_name'])
          .where('b.medicine_id', '=', medicine.id).where('sb.qty_on_hand', '>', 0).orderBy('b.exp_date');
        if (req.auth!.branchScope) q = q.where('sb.branch_id', 'in', req.auth!.branchScope);
        batches = await q.execute();
      }
      const matchedBatch = parsed.batch ? batches.find((b) => b.batch_no === parsed.batch) ?? null : null;
      return { code, parsed, medicine, batches, matchedBatch };
    });
  });

  app.post('/api/barcode/link', auth, async (req) => {
    requirePermission(req, 'barcode.manage');
    const b = z.object({ medicineId: uuid, barcode: z.string().trim().min(3).max(200) }).parse(req.body);
    const parsed = parseGs1(b.barcode);
    const value = parsed.gtin ?? b.barcode;
    return withTenant({ userId: req.auth!.userId, institutionId: req.auth!.institutionId }, async (tx) => {
      const exists = await tx.selectFrom('medicine_barcodes as mb').innerJoin('medicines as m', 'm.id', 'mb.medicine_id').select('m.name_ar')
        .where('mb.barcode', '=', value).executeTakeFirst();
      if (exists) throw BadRequest(`هذا الباركود مربوط مسبقاً بـ «${exists.name_ar}»`);
      const symbology = parsed.gtin ? 'gs1_datamatrix' : /^\d{13}$/.test(value) ? 'ean13' : /^\d{8}$/.test(value) ? 'ean8' : /^\d{12}$/.test(value) ? 'upca' : 'unknown';
      await tx.insertInto('medicine_barcodes').values({ institution_id: req.auth!.institutionId, medicine_id: b.medicineId, barcode: value, gtin: parsed.gtin ?? null, symbology }).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'barcode_link', entityType: 'medicine', entityId: b.medicineId, after: { barcode: value } });
      return { ok: true, barcode: value };
    });
  });
}
