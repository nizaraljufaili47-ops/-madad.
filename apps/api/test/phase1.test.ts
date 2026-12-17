import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36).toUpperCase();
const day = (o: number) => new Date(Date.now() + o * 86400_000).toISOString().slice(0, 10);
const call = (cookie: string, method: string, url: string, payload?: unknown, extra: Record<string, string> = {}) =>
  app.inject({ method: method as any, url, headers: { ...H, cookie, ...extra }, payload: payload as any });

beforeAll(async () => {
  app = await buildApp();
  S.mgr = (await login(app, 'manager@demo.madad.om')).cookie;
  S.ph = (await login(app, 'pharmacist@demo.madad.om')).cookie;
  S.prv = (await login(app, 'private@demo.madad.om')).cookie;
  S.branch = (await call(S.mgr, 'GET', '/api/org/branches')).json().items[0].id;
  const locs = (await call(S.mgr, 'GET', `/api/org/locations?branchId=${S.branch}`)).json().items;
  S.shelf = locs.find((l: any) => l.kind === 'shelf').id; S.fridge = locs.find((l: any) => l.kind === 'fridge').id;
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('الكتالوج', () => {
  it('إضافة دواء جديد', async () => {
    const r = await call(S.mgr, 'POST', '/api/medicines', { code: `T-${tag}`, nameAr: 'دواء اختبار', dosageForm: 'أقراص', unit: 'علبة', barcode: `TB${tag}`, rxClass: 'otc' });
    expect(r.statusCode).toBe(200); S.med = r.json().id;
    const c = await call(S.mgr, 'POST', '/api/medicines', { code: `TC-${tag}`, nameAr: 'دواء مبرد اختبار', dosageForm: 'حقن', unit: 'فيال', storageRequirement: 'fridge', rxClass: 'otc' });
    S.coldMed = c.json().id;
  });
  it('رفض رمز مكرر', async () => {
    const r = await call(S.mgr, 'POST', '/api/medicines', { code: `T-${tag}`, nameAr: 'مكرر', dosageForm: 'أقراص', unit: 'علبة' });
    expect(r.statusCode).toBe(400);
  });
  it('رفض مدخلات ناقصة برسالة عربية', async () => {
    const r = await call(S.mgr, 'POST', '/api/medicines', { code: '', nameAr: '', dosageForm: '', unit: '' });
    expect(r.statusCode).toBe(400); expect(r.json().error.message).toMatch(/مطلوب/);
  });
  it('مؤسسة أخرى لا ترى الدواء', async () => {
    expect((await call(S.prv, 'GET', `/api/medicines/${S.med}`)).statusCode).toBe(404);
  });
});

describe('الاستلام والصرف FEFO', () => {
  it('رفض استلام دواء مبرد على رف عادي', async () => {
    const r = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.coldMed, branchId: S.branch, locationId: S.shelf, batchNo: 'C1', expDate: day(200), qty: 5 });
    expect(r.statusCode).toBe(400); expect(r.json().error.message).toMatch(/مبرد/);
  });
  it('رفض استلام دفعة منتهية', async () => {
    const r = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: 'X', expDate: day(-1), qty: 5 });
    expect(r.statusCode).toBe(400);
  });
  it('استلام دفعتين بتاريخين مختلفين', async () => {
    const a = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: `NEAR${tag}`, expDate: day(40), qty: 10, unitCost: 1 });
    const b = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: `FAR${tag}`, expDate: day(400), qty: 50, unitCost: 1 });
    expect(a.statusCode).toBe(200); expect(b.statusCode).toBe(200); S.near = a.json().batchId; S.far = b.json().batchId;
  });
  it('نفس رقم التشغيلة بتاريخ انتهاء مختلف يُرفض', async () => {
    const r = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: `NEAR${tag}`, expDate: day(41), qty: 1 });
    expect(r.statusCode).toBe(400);
  });
  it('الصرف يبدأ من الأقرب انتهاءً ويكمل من التالية', async () => {
    const r = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 15 });
    expect(r.statusCode).toBe(200);
    expect(r.json().allocations).toEqual([{ batchNo: `NEAR${tag}`, qty: 10 }, { batchNo: `FAR${tag}`, qty: 5 }]);
  });
  it('رفض صرف أكثر من المتاح', async () => {
    const r = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 1000 });
    expect(r.statusCode).toBe(409);
  });
  it('مفتاح عدم التكرار: إعادة الطلب نفسه لا تصرف مرتين', async () => {
    const key = randomUUID();
    const a = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 2 }, { 'idempotency-key': key });
    const b = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 2 }, { 'idempotency-key': key });
    expect(a.json().reference).toBe(b.json().reference);
    const d = (await call(S.mgr, 'GET', `/api/medicines/${S.med}`)).json();
    expect(Number(d.batches.find((x: any) => x.batch_id === S.far).qty_on_hand)).toBe(43);
  });
  it('تجاوز FEFO: الصيدلي ممنوع، والمسؤول يحتاج سبباً', async () => {
    await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: `NEAR2${tag}`, expDate: day(30), qty: 5 });
    const ph = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 1, batchId: S.far });
    expect(ph.statusCode).toBe(403);
    const noReason = await call(S.mgr, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 1, batchId: S.far });
    expect(noReason.statusCode).toBe(400);
    const ok = await call(S.mgr, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 1, batchId: S.far, overrideReason: 'طلب المريض عبوة محددة' });
    expect(ok.statusCode).toBe(200); expect(ok.json().fefoOverride).toBe(true);
  });
  it('الصيدلي لا يستطيع العمل على فرع خارج نطاقه', async () => {
    const all = (await call(S.mgr, 'GET', '/api/org/branches')).json().items;
    const { res } = await login(app, 'admin.inst@demo.madad.om');
    const other = (await call((await login(app, 'admin.inst@demo.madad.om')).cookie, 'GET', '/api/org/branches')).json().items.find((b: any) => !all.some((a: any) => a.id === b.id));
    expect(res.statusCode).toBe(200);
    const r = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: other.id, qty: 1 });
    expect(r.statusCode).toBe(403);
  });
  it('تسجيل تالف يتطلب سبباً ويخصم من الرصيد', async () => {
    const bad = await call(S.ph, 'POST', '/api/stock/adjust', { batchId: S.far, locationId: S.shelf, type: 'damage', qty: 1, reason: 'x' });
    expect(bad.statusCode).toBe(400);
    const ok = await call(S.ph, 'POST', '/api/stock/adjust', { batchId: S.far, locationId: S.shelf, type: 'damage', qty: 1, reason: 'عبوة مكسورة أثناء الترتيب' });
    expect(ok.statusCode).toBe(200);
  });
});

describe('الجرد', () => {
  it('دورة كاملة: بدء ← عدّ ← إرسال ← اعتماد يرحّل الفرق', async () => {
    const st = await call(S.ph, 'POST', '/api/counts', { branchId: S.branch, medicineIds: [S.med] });
    expect(st.statusCode).toBe(200); S.count = st.json().id;
    const d = (await call(S.ph, 'GET', `/api/counts/${S.count}`)).json();
    expect(d.showSystem).toBe(false);                     // الجرد الأعمى يخفي الكمية عن الصيدلي
    for (const l of d.lines) await call(S.ph, 'PATCH', `/api/counts/${S.count}/lines/${l.id}`, { countedQty: 0 });
    const full = (await call(S.mgr, 'GET', `/api/counts/${S.count}`)).json();
    const far = full.lines.find((l: any) => l.batch_no === `FAR${tag}`);
    await call(S.ph, 'PATCH', `/api/counts/${S.count}/lines/${far.id}`, { countedQty: Number(far.system_qty) - 2 });
    const noReason = await call(S.ph, 'POST', `/api/counts/${S.count}/submit`);
    expect(noReason.statusCode).toBe(400);
    for (const l of full.lines) await call(S.ph, 'PATCH', `/api/counts/${S.count}/lines/${l.id}`,
      { countedQty: l.id === far.id ? Number(far.system_qty) - 2 : Number(l.system_qty), varianceReason: 'نقص عند العد الفعلي' });
    expect((await call(S.ph, 'POST', `/api/counts/${S.count}/submit`)).statusCode).toBe(200);
    expect((await call(S.ph, 'POST', `/api/counts/${S.count}/approve`)).statusCode).toBe(403);
    const ap = await call(S.mgr, 'POST', `/api/counts/${S.count}/approve`);
    expect(ap.statusCode).toBe(200); expect(ap.json().adjustments).toBe(1);
    const after = (await call(S.mgr, 'GET', `/api/medicines/${S.med}`)).json();
    expect(Number(after.batches.find((x: any) => x.batch_id === S.far).qty_on_hand)).toBe(Number(far.system_qty) - 2);
  });
  it('اعتماد جرد تغيّر رصيده بعد البدء يُرفض', async () => {
    const st = (await call(S.ph, 'POST', '/api/counts', { branchId: S.branch, medicineIds: [S.med] })).json();
    const d = (await call(S.mgr, 'GET', `/api/counts/${st.id}`)).json();
    for (const l of d.lines) await call(S.ph, 'PATCH', `/api/counts/${st.id}/lines/${l.id}`, { countedQty: Number(l.system_qty) + 1, varianceReason: 'زيادة عند العد' });
    await call(S.ph, 'POST', `/api/counts/${st.id}/submit`);
    await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.branch, qty: 1 });
    const ap = await call(S.mgr, 'POST', `/api/counts/${st.id}/approve`);
    expect(ap.statusCode).toBe(409);
    await call(S.mgr, 'POST', `/api/counts/${st.id}/cancel`);
  });
});

describe('ظروف التخزين والعزل', () => {
  it('قراءة خارج المدى تعزل دفعات الثلاجة وتمنع صرفها', async () => {
    await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.coldMed, branchId: S.branch, locationId: S.fridge, batchNo: `COLD${tag}`, expDate: day(300), qty: 20 });
    const r = await call(S.ph, 'POST', '/api/storage/readings', { locationId: S.fridge, tempC: 12.5 });
    expect(r.json().outOfRange).toBe(true); expect(r.json().quarantined).toBeGreaterThan(0); S.ex = r.json().excursionId;
    const d = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.coldMed, branchId: S.branch, qty: 1 });
    expect(d.statusCode).toBe(409); expect(d.json().error.message).toMatch(/معزولة/);
  });
  it('لا يُقيَّم الانحراف قبل عودة الحرارة للمدى، ثم فك العزل بعد التقييم', async () => {
    const early = await call(S.mgr, 'POST', `/api/storage/excursions/${S.ex}/assess`, { assessment: 'تقييم مبكر غير مسموح', actionTaken: 'نقل', decisions: [] });
    expect(early.statusCode).toBe(400);
    await call(S.ph, 'POST', '/api/storage/readings', { locationId: S.fridge, tempC: 5 });
    const ex = (await call(S.mgr, 'GET', '/api/storage/excursions')).json().items.find((e: any) => e.id === S.ex);
    expect(ex.status).toBe('under_assessment');
    expect((await call(S.ph, 'POST', `/api/storage/excursions/${S.ex}/assess`, { assessment: 'x'.repeat(12), actionTaken: 'نقل', decisions: [] })).statusCode).toBe(403);
    const ok = await call(S.mgr, 'POST', `/api/storage/excursions/${S.ex}/assess`, { assessment: 'مدة التجاوز قصيرة وضمن حدود ثبات المنتج', actionTaken: 'فحص الثلاجة',
      decisions: ex.batches.map((b: any) => ({ batchId: b.batch_id, decision: 'released' })) });
    expect(ok.statusCode).toBe(200);
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.coldMed, branchId: S.branch, qty: 1 })).statusCode).toBe(200);
  });
});

describe('الباركود واللوحة والتقارير', () => {
  it('البحث بالباركود يعيد الدواء ودفعاته', async () => {
    const r = (await call(S.ph, 'GET', `/api/barcode/lookup?code=TB${tag}`)).json();
    expect(r.medicine.id).toBe(S.med); expect(r.batches.length).toBeGreaterThan(0);
  });
  it('قراءة GS1 تستخرج المنتج والتشغيلة والانتهاء', async () => {
    await call(S.mgr, 'POST', '/api/barcode/link', { medicineId: S.med, barcode: `(01)0629${tag.padStart(10, '0').slice(-10)}`.slice(0, 18) });
    const code = `(01)0629${tag.padStart(10, '0').slice(-10)}`.slice(0, 18) + `(17)${day(400).slice(2).replace(/-/g, '')}(10)FAR${tag}`;
    const r = (await call(S.ph, 'GET', `/api/barcode/lookup?code=${encodeURIComponent(code)}`)).json();
    expect(r.parsed.batch).toBe(`FAR${tag}`); expect(r.medicine?.id).toBe(S.med); expect(r.matchedBatch?.batch_no).toBe(`FAR${tag}`);
  });
  it('ربط باركود مستخدم يُرفض', async () => {
    expect((await call(S.mgr, 'POST', '/api/barcode/link', { medicineId: S.coldMed, barcode: `TB${tag}` })).statusCode).toBe(400);
  });
  it('لوحة التحكم تعيد مؤشرات من البيانات', async () => {
    const d = (await call(S.ph, 'GET', '/api/dashboard')).json();
    expect(d.kpis.medicines).toBeGreaterThan(0); expect(d.dailyDispense).toHaveLength(30);
  });
  it('تقرير Excel وCSV للمخزون', async () => {
    const x = await call(S.ph, 'GET', '/api/reports/inventory?format=xlsx');
    expect(x.headers['content-type']).toMatch(/spreadsheet/); expect(x.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const c = await call(S.ph, 'GET', '/api/reports/expiry?format=csv');
    expect(c.body.charCodeAt(0)).toBe(0xfeff); expect(c.body).toMatch(/الدواء/);
  });
  it('الاستيراد: تجربة تكشف الأخطاء ثم استيراد صحيح', async () => {
    const csv = `code,name_ar,dosage_form,unit,storage\nT-${tag},مكرر,أقراص,علبة,room\nI1-${tag},دواء مستورد,شراب,عبوة,fridge\nI2-${tag},,أقراص,علبة,room`;
    const r = (await call(S.mgr, 'POST', '/api/import/medicines', { fileName: 'm.csv', contentBase64: Buffer.from(csv).toString('base64'), dryRun: true })).json();
    expect(r.errors.map((e: any) => e.row)).toEqual([2, 4]);
    const ok = `code,name_ar,dosage_form,unit,storage\nI1-${tag},دواء مستورد,شراب,عبوة,ثلاجة`;
    const r2 = (await call(S.mgr, 'POST', '/api/import/medicines', { fileName: 'm.csv', contentBase64: Buffer.from(ok).toString('base64'), dryRun: false })).json();
    expect(r2.imported).toBe(1);
  });
});
