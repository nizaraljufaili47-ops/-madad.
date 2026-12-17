import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36).toUpperCase();
const day = (o: number) => new Date(Date.now() + o * 86400_000).toISOString().slice(0, 10);
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });
const stockAt = async (cookie: string, med: string, branch: string) => {
  const d = (await call(cookie, 'GET', `/api/medicines/${med}`)).json();
  return d.batches.filter((b: any) => b.branch_id === branch).reduce((s: number, b: any) => s + Number(b.qty_on_hand), 0);
};

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['adm', 'admin.inst'], ['br', 'branch'], ['proc', 'procurement'], ['sys', 'sysadmin']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
  const gov = (await call(S.mgr, 'GET', '/api/auth/me')).json().user.institution.id;
  await call(S.sys, 'POST', '/api/auth/switch-institution', { institutionId: gov });
  const branches = (await call(S.sys, 'GET', '/api/org/branches')).json().items;
  S.b1 = (await call(S.mgr, 'GET', '/api/org/branches')).json().items[0].id;
  S.b2 = (await call(S.br, 'GET', '/api/org/branches')).json().items[0].id;
  expect(S.b1).not.toBe(S.b2); expect(branches.length).toBeGreaterThan(1);
  const l1 = (await call(S.mgr, 'GET', `/api/org/locations?branchId=${S.b1}`)).json().items; S.shelf1 = l1.find((l: any) => l.kind === 'shelf').id;
  const l2 = (await call(S.br, 'GET', `/api/org/locations?branchId=${S.b2}`)).json().items; S.shelf2 = l2.find((l: any) => l.kind === 'shelf').id;
  S.med = (await call(S.mgr, 'POST', '/api/medicines', { code: `O-${tag}`, nameAr: 'دواء عمليات اختبار', dosageForm: 'أقراص', unit: 'علبة', rxClass: 'otc' })).json().id;
  S.batch = (await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S.med, branchId: S.b1, locationId: S.shelf1, batchNo: `OB${tag}`, expDate: day(300), qty: 100, unitCost: 1 })).json().batchId;
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('التحويل بين الفروع', () => {
  it('الطلب يحجز الكمية فلا تُصرف', async () => {
    const r = await call(S.ph, 'POST', '/api/transfers', { fromBranchId: S.b1, toBranchId: S.b2, reason: 'نقص', items: [{ batchId: S.batch, locationId: S.shelf1, qty: 95 }] });
    expect(r.statusCode).toBe(200); S.trf = r.json().id;
    const d = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.b1, qty: 10 });
    expect(d.statusCode).toBe(409);
  });
  it('مقدم الطلب لا يوافق على طلبه، والمدير يوافق', async () => {
    expect((await call(S.ph, 'POST', `/api/transfers/${S.trf}/action`, { action: 'approve' })).statusCode).toBe(403);
    expect((await call(S.mgr, 'POST', `/api/transfers/${S.trf}/action`, { action: 'approve' })).statusCode).toBe(200);
  });
  it('الإرسال يخصم من المصدر وفرع الوجهة يستلم مع سبب الفرق', async () => {
    const t = (await call(S.mgr, 'GET', `/api/transfers/${S.trf}`)).json();
    expect((await call(S.mgr, 'POST', `/api/transfers/${S.trf}/action`, { action: 'dispatch', lines: [{ itemId: t.items[0].id, qtySent: 90 }] })).statusCode).toBe(200);
    expect(await stockAt(S.mgr, S.med, S.b1)).toBe(10);
    // الكمية غير المرسلة (5) فُك حجزها
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.b1, qty: 5 })).statusCode).toBe(200);
    expect((await call(S.mgr, 'POST', `/api/transfers/${S.trf}/action`, { action: 'receive', lines: [{ itemId: t.items[0].id, qtyReceived: 90, toLocationId: S.shelf1 }] })).statusCode).toBe(403);
    expect((await call(S.br, 'POST', `/api/transfers/${S.trf}/action`, { action: 'receive', lines: [{ itemId: t.items[0].id, qtyReceived: 88, toLocationId: S.shelf2 }] })).statusCode).toBe(400);
    expect((await call(S.br, 'POST', `/api/transfers/${S.trf}/action`, { action: 'receive', lines: [{ itemId: t.items[0].id, qtyReceived: 88, toLocationId: S.shelf2, varianceReason: 'علبتان تالفتان' }] })).statusCode).toBe(200);
    expect(await stockAt(S.br, S.med, S.b2)).toBe(88);
    expect((await call(S.br, 'GET', `/api/transfers/${S.trf}`)).json().transfer.status).toBe('received');
  });
  it('الإلغاء يفك الحجز', async () => {
    const r = await call(S.ph, 'POST', '/api/transfers', { fromBranchId: S.b1, toBranchId: S.b2, items: [{ batchId: S.batch, locationId: S.shelf1, qty: 5 }] });
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.b1, qty: 1 })).statusCode).toBe(409);
    expect((await call(S.ph, 'POST', `/api/transfers/${r.json().id}/action`, { action: 'cancel' })).statusCode).toBe(200);
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.b1, qty: 1 })).statusCode).toBe(200);
  });
});

describe('المشتريات', () => {
  it('مورد جديد ثم طلب شراء ودورة اعتماد واستلام جزئي', async () => {
    const s = await call(S.proc, 'POST', '/api/suppliers', { nameAr: `مورد اختبار ${tag}`, phone: '24000000' });
    expect(s.statusCode).toBe(200); S.sup = s.json().id;
    expect((await call(S.proc, 'PUT', `/api/suppliers/${S.sup}`, { nameAr: `مورد اختبار ${tag}`, defaultLeadTimeDays: 5 })).statusCode).toBe(200);
    const po = await call(S.ph, 'POST', '/api/purchase-orders', { branchId: S.b1, supplierId: S.sup, items: [{ medicineId: S.med, qty: 40, unitPrice: 1.25 }] });
    expect(po.statusCode).toBe(200); S.po = po.json().id;
    expect((await call(S.ph, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'submit' })).statusCode).toBe(200);
    expect((await call(S.ph, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'approve' })).statusCode).toBe(403);
    expect((await call(S.proc, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'approve' })).statusCode).toBe(200);
    expect((await call(S.proc, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'send' })).statusCode).toBe(200);
    const d = (await call(S.proc, 'GET', `/api/purchase-orders/${S.po}`)).json();
    const before = await stockAt(S.mgr, S.med, S.b1);
    const r = await call(S.proc, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'receive', receipt: { supplierInvoiceNo: 'INV-1', lines: [{ poItemId: d.items[0].id, batchNo: `PO${tag}`, expDate: day(500), locationId: S.shelf1, qty: 25, rejectedQty: 2, rejectionNote: 'كرتون تالف' }] } });
    expect(r.statusCode).toBe(200);
    expect(await stockAt(S.mgr, S.med, S.b1)).toBe(before + 25);
    const d2 = (await call(S.proc, 'GET', `/api/purchase-orders/${S.po}`)).json();
    expect(d2.po.status).toBe('partially_received'); expect(d2.receipts[0].lines[0].rejected_qty).toBe('2.000');
    expect((await call(S.proc, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'receive', receipt: { lines: [{ poItemId: d.items[0].id, batchNo: `PO${tag}`, expDate: day(500), locationId: S.shelf1, qty: 20 }] } })).statusCode).toBe(400);
    expect((await call(S.proc, 'POST', `/api/purchase-orders/${S.po}/action`, { action: 'receive', receipt: { lines: [{ poItemId: d.items[0].id, batchNo: `PO${tag}`, expDate: day(500), locationId: S.shelf1, qty: 15 }] } })).statusCode).toBe(200);
    expect((await call(S.proc, 'GET', `/api/purchase-orders/${S.po}`)).json().po.status).toBe('completed');
    expect((await call(S.proc, 'GET', `/api/suppliers/${S.sup}`)).json().performance.orders).toBe(1);
  });
  it('اقتراحات الشراء تعمل', async () => {
    const r = await call(S.ph, 'GET', '/api/procurement/suggestions');
    expect(r.statusCode).toBe(200); expect(Array.isArray(r.json().items)).toBe(true);
  });
});

describe('سحب الأدوية', () => {
  it('إشعار السحب يوقف الصرف في كل الفروع', async () => {
    const r = await call(S.mgr, 'POST', '/api/recalls', { medicineId: S.med, batchNumbers: [`OB${tag}`], severity: 'class_2', noticeSource: 'وزارة الصحة', noticeRef: `MOH-${tag}`, noticeDate: day(0) });
    expect(r.statusCode).toBe(200); S.rcl = r.json().id; expect(r.json().branches).toBe(2);
    const d = await call(S.br, 'POST', '/api/stock/dispense', { medicineId: S.med, branchId: S.b2, qty: 1, batchId: S.batch });
    expect(d.statusCode).not.toBe(200);
    expect((await call(S.br, 'GET', '/api/notifications')).json().items.some((n: any) => n.kind === 'recall')).toBe(true);
  });
  it('لا يُغلق مع وجود كمية، والإجراء يخصمها', async () => {
    expect((await call(S.mgr, 'POST', `/api/recalls/${S.rcl}/close`, {})).statusCode).toBe(400);
    const det = (await call(S.sys, 'GET', `/api/recalls/${S.rcl}`)).json();
    for (const a of det.affected.filter((x: any) => Number(x.qty_on_hand) > 0)) {
      const r = await call(S.sys, 'POST', `/api/recalls/${S.rcl}/actions`, { batchId: a.batch_id, locationId: a.location_id, action: 'returned_to_supplier', qtyFound: Number(a.qty_on_hand), qtyReturned: Number(a.qty_on_hand) });
      expect(r.statusCode).toBe(200);
    }
    expect((await call(S.mgr, 'POST', `/api/recalls/${S.rcl}/close`, {})).statusCode).toBe(200);
  });
});

describe('تسليم المناوبات', () => {
  it('لقطة تلقائية وتسليم واستلام', async () => {
    const col = (await call(S.ph, 'GET', `/api/shifts/colleagues?branchId=${S.b1}`)).json().items;
    const mgrId = col.find((c: any) => c.full_name_ar === 'أحمد الحارثي').id;
    const now = Date.now();
    const r = await call(S.ph, 'POST', '/api/shifts', { branchId: S.b1, shiftLabel: 'صباحية', shiftStart: new Date(now - 8 * 3600_000).toISOString(), shiftEnd: new Date(now).toISOString(), receivedBy: mgrId, summary: 'مناوبة هادئة' });
    expect(r.statusCode).toBe(200); const id = r.json().id;
    expect((await call(S.ph, 'POST', `/api/shifts/${id}/items`, { title: 'متابعة طلب مريض', priority: 'high' })).statusCode).toBe(200);
    expect((await call(S.mgr, 'POST', `/api/shifts/${id}/action`, { action: 'accept' })).statusCode).toBe(400);
    expect((await call(S.ph, 'POST', `/api/shifts/${id}/action`, { action: 'submit' })).statusCode).toBe(200);
    expect((await call(S.mgr, 'POST', `/api/shifts/${id}/comments`, { body: 'تم الاطلاع' })).statusCode).toBe(200);
    expect((await call(S.mgr, 'POST', `/api/shifts/${id}/action`, { action: 'accept' })).statusCode).toBe(200);
    const d = (await call(S.ph, 'GET', `/api/shifts/${id}`)).json();
    expect(d.handover.status).toBe('accepted'); expect(d.handover.auto_snapshot.taken_at).toBeTruthy(); expect(d.comments.length).toBe(1);
  });
});
