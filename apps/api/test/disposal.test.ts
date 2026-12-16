import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36).toUpperCase();
const day = (o: number) => new Date(Date.now() + o * 86400_000).toISOString().slice(0, 10);
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });
const PDF = Buffer.from('%PDF-1.4\n% test\n').toString('base64');

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['adm', 'admin.inst'], ['rcv', 'receiver'], ['prv', 'private']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
  S.branch = (await call(S.ph, 'GET', '/api/org/branches')).json().items[0].id;
  S.shelf = (await call(S.ph, 'GET', `/api/org/locations?branchId=${S.branch}`)).json().items.find((l: any) => l.kind === 'shelf').id;
  const m = await call(S.mgr, 'POST', '/api/medicines', { code: `D-${tag}`, nameAr: 'دواء تخلص اختبار', dosageForm: 'أقراص', unit: 'علبة' });
  S.med = m.json().id;
  const r = await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.branch, locationId: S.shelf, batchNo: `DB${tag}`, expDate: day(20), qty: 30, unitCost: 2 });
  S.batch = r.json().batchId;
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('تقارير التخلص', () => {
  it('رفض سبب "منتهي" لدفعة غير منتهية', async () => {
    const r = await call(S.ph, 'POST', '/api/disposal', { branchId: S.branch, items: [{ batchId: S.batch, locationId: S.shelf, qty: 5, reason: 'expired' }] });
    expect(r.statusCode).toBe(400);
  });
  it('رفض كمية أكبر من الرصيد', async () => {
    const r = await call(S.ph, 'POST', '/api/disposal', { branchId: S.branch, items: [{ batchId: S.batch, locationId: S.shelf, qty: 999, reason: 'damaged' }] });
    expect(r.statusCode).toBe(409);
  });
  it('إنشاء مسودة ولقطة بيانات تلقائية', async () => {
    const r = await call(S.ph, 'POST', '/api/disposal', { branchId: S.branch, items: [{ batchId: S.batch, locationId: S.shelf, qty: 10, reason: 'damaged', reasonNote: 'كسر' }] });
    expect(r.statusCode).toBe(200); S.id = r.json().id; expect(r.json().number).toMatch(/^DSP-/);
    const d = (await call(S.ph, 'GET', `/api/disposal/${S.id}`)).json();
    expect(d.items[0].batch_no).toBe(`DB${tag}`); expect(d.items[0].medicine_name).toBe('دواء تخلص اختبار'); expect(d.can.edit).toBe(true);
  });
  it('الصيدلي لا يستطيع المراجعة', async () => {
    await call(S.ph, 'POST', `/api/disposal/${S.id}/action`, { action: 'submit' });
    expect((await call(S.ph, 'POST', `/api/disposal/${S.id}/action`, { action: 'start_review' })).statusCode).toBe(403);
  });
  it('المدير يراجع ويعيد بتعليق، ثم يعدّل المعدّ ويعيد الإرسال', async () => {
    expect((await call(S.mgr, 'POST', `/api/disposal/${S.id}/action`, { action: 'start_review' })).statusCode).toBe(200);
    expect((await call(S.mgr, 'POST', `/api/disposal/${S.id}/action`, { action: 'return' })).statusCode).toBe(400);
    expect((await call(S.mgr, 'POST', `/api/disposal/${S.id}/action`, { action: 'return', comment: 'الكمية الفعلية 12' })).statusCode).toBe(200);
    const n = (await call(S.ph, 'GET', '/api/notifications')).json();
    expect(n.items.some((x: any) => x.kind === 'disposal_returned')).toBe(true);
    const d = (await call(S.ph, 'GET', `/api/disposal/${S.id}`)).json();
    const u = await call(S.ph, 'PUT', `/api/disposal/${S.id}`, { rowVersion: d.report.row_version, items: [{ batchId: S.batch, locationId: S.shelf, qty: 12, reason: 'damaged' }] });
    expect(u.statusCode).toBe(200);
    expect((await call(S.ph, 'PUT', `/api/disposal/${S.id}`, { rowVersion: d.report.row_version, items: [{ batchId: S.batch, locationId: S.shelf, qty: 11, reason: 'damaged' }] })).statusCode).toBe(409);
    expect((await call(S.ph, 'POST', `/api/disposal/${S.id}/action`, { action: 'submit' })).statusCode).toBe(200);
  });
  it('الاعتماد يقفل التقرير', async () => {
    await call(S.mgr, 'POST', `/api/disposal/${S.id}/action`, { action: 'start_review' });
    expect((await call(S.mgr, 'POST', `/api/disposal/${S.id}/action`, { action: 'approve' })).statusCode).toBe(200);
    const d = (await call(S.ph, 'GET', `/api/disposal/${S.id}`)).json();
    expect(d.report.is_locked).toBe(true); expect(d.can.edit).toBe(false);
    expect((await call(S.ph, 'PUT', `/api/disposal/${S.id}`, { rowVersion: d.report.row_version, items: [{ batchId: S.batch, locationId: S.shelf, qty: 1, reason: 'damaged' }] })).statusCode).toBe(400);
  });
  it('جهة الاستلام لا ترى التقرير قبل الإحالة', async () => {
    expect((await call(S.rcv, 'GET', `/api/disposal/${S.id}`)).statusCode).toBe(403);
  });
  it('الإحالة ثم الموعد ثم استلام جزئي لا يخصم إلا المستلم', async () => {
    expect((await call(S.adm, 'POST', `/api/disposal/${S.id}/action`, { action: 'refer', referredTo: 'وحدة إدارة النفايات الطبية' })).statusCode).toBe(200);
    expect((await call(S.rcv, 'POST', `/api/disposal/${S.id}/action`, { action: 'schedule_pickup', pickupAt: new Date(Date.now() + 86400_000).toISOString() })).statusCode).toBe(200);
    const before = (await call(S.ph, 'GET', `/api/medicines/${S.med}`)).json();
    const d = (await call(S.rcv, 'GET', `/api/disposal/${S.id}`)).json();
    const r = await call(S.rcv, 'POST', `/api/disposal/${S.id}/action`, { action: 'receive', receipt: { receiverOrg: 'شركة معالجة', receiverName: 'سعيد', lines: [{ itemId: d.items[0].id, qty: 5 }] } });
    expect(r.statusCode).toBe(200);
    const after = (await call(S.ph, 'GET', `/api/medicines/${S.med}`)).json();
    const q = (x: any) => x.batches.reduce((s: number, b: any) => s + Number(b.qty_on_hand), 0);
    expect(q(before) - q(after)).toBe(5);
    expect((await call(S.rcv, 'GET', `/api/disposal/${S.id}`)).json().report.status).toBe('awaiting_pickup');
    const r2 = await call(S.rcv, 'POST', `/api/disposal/${S.id}/action`, { action: 'receive', receipt: { receiverOrg: 'شركة معالجة', receiverName: 'سعيد', lines: [{ itemId: d.items[0].id, qty: 7 }] } });
    expect(r2.statusCode).toBe(200);
    expect((await call(S.rcv, 'GET', `/api/disposal/${S.id}`)).json().report.status).toBe('received');
  });
  it('الإغلاق يتطلب المستند المطلوب', async () => {
    expect((await call(S.adm, 'POST', `/api/disposal/${S.id}/action`, { action: 'close' })).statusCode).toBe(400);
    const bad = await call(S.rcv, 'POST', '/api/attachments', { ownerType: 'disposal_report', ownerId: S.id, fileName: 'x.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('hello').toString('base64') });
    expect(bad.statusCode).toBe(400);
    const a = await call(S.rcv, 'POST', '/api/attachments', { ownerType: 'disposal_report', ownerId: S.id, fileName: 'محضر.pdf', mimeType: 'application/pdf', contentBase64: PDF, label: 'محضر استلام موقّع' });
    expect(a.statusCode).toBe(200);
    expect((await call(S.adm, 'POST', `/api/disposal/${S.id}/action`, { action: 'close' })).statusCode).toBe(200);
    const d = (await call(S.adm, 'GET', `/api/disposal/${S.id}`)).json();
    expect(d.report.status).toBe('completed');
    expect(d.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['create', 'submit', 'return', 'approve', 'refer', 'schedule_pickup', 'partial_receive', 'receive', 'close']));
    const f = await call(S.adm, 'GET', `/api/attachments/${a.json().id}/file`); expect(f.statusCode).toBe(200);
  });
  it('مؤسسة أخرى لا ترى التقرير', async () => {
    expect((await call(S.prv, 'GET', `/api/disposal/${S.id}`)).statusCode).toBe(404);
  });
  it('مركز المهام يعرض المهام حسب الدور', async () => {
    const r = await call(S.ph, 'POST', '/api/disposal', { branchId: S.branch, submit: true, items: [{ batchId: S.batch, locationId: S.shelf, qty: 1, reason: 'damaged' }] });
    expect(r.statusCode).toBe(200);
    const t = (await call(S.mgr, 'GET', '/api/tasks')).json();
    expect(t.items.some((x: any) => x.ref === r.json().number)).toBe(true);
    await call(S.ph, 'POST', `/api/disposal/${r.json().id}/action`, { action: 'cancel' }).then((x) => expect(x.statusCode).toBe(400));
  });
});
