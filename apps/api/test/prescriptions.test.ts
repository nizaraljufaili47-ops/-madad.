import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36).toUpperCase();
const day = (o: number) => new Date(Date.now() + o * 86400_000).toISOString().slice(0, 10);
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['prv', 'private'], ['rcv', 'receiver']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
  S.branch = (await call(S.ph, 'GET', '/api/org/branches')).json().items[0].id;
  S.shelf = (await call(S.ph, 'GET', `/api/org/locations?branchId=${S.branch}`)).json().items.find((l: any) => l.kind === 'shelf').id;
  for (const [k, rx] of [['rx', undefined], ['otc', 'otc'], ['ctl', 'controlled']] as const) {
    const m = await call(S.mgr, 'POST', '/api/medicines', { code: `RX-${k}-${tag}`, nameAr: `دواء ${k}`, dosageForm: 'أقراص', unit: 'علبة', ...(rx ? { rxClass: rx } : {}) });
    S[k] = m.json().id;
    await call(S.mgr, 'POST', '/api/stock/receive', { medicineId: S[k], branchId: S.branch, locationId: S.shelf, batchNo: `RXB${k}${tag}`, expDate: day(200), qty: 50 });
  }
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('الأدوية بوصفة وبدون وصفة', () => {
  it('الدواء الجديد يحتاج وصفة افتراضياً، والمراقب يضبط is_controlled', async () => {
    expect((await call(S.ph, 'GET', `/api/medicines/${S.rx}`)).json().medicine.rx_class).toBe('prescription');
    const c = (await call(S.ph, 'GET', `/api/medicines/${S.ctl}`)).json().medicine; expect(c.rx_class).toBe('controlled'); expect(c.is_controlled).toBe(true);
  });
  it('الدواء بدون وصفة يُصرف مباشرة', async () => {
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.otc, branchId: S.branch, qty: 2 })).statusCode).toBe(200);
  });
  it('الدواء بوصفة يُرفض بلا بيانات الوصفة ويُقبل معها ويُسجل', async () => {
    const r = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.rx, branchId: S.branch, qty: 2 });
    expect(r.statusCode).toBe(400); expect(r.json().error.code).toBe('prescription_required');
    const ok = await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.rx, branchId: S.branch, qty: 2, prescription: { rxNumber: `RX${tag}`, prescriber: 'د. سالم', issuer: 'مركز صحي' } });
    expect(ok.statusCode).toBe(200);
    const log = (await call(S.ph, 'GET', `/api/prescriptions/log?search=RX${tag}`)).json();
    expect(log.items.length).toBe(1); expect(log.items[0].prescriber).toBe('د. سالم');
  });
  it('المراقب يتطلب مرجع المريض', async () => {
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.ctl, branchId: S.branch, qty: 1, prescription: { rxNumber: 'C1', prescriber: 'د. منى' } })).json().error.code).toBe('patient_required');
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.ctl, branchId: S.branch, qty: 1, prescription: { rxNumber: 'C1', prescriber: 'د. منى', patientRef: '12345678' } })).statusCode).toBe(200);
  });
  it('التصنيف يعدّله من يملك صلاحية الكتالوج فقط ويظهر في القائمة', async () => {
    expect((await call(S.rcv, 'PUT', `/api/medicines/${S.rx}/rx-class`, { rxClass: 'otc' })).statusCode).toBe(403);
    expect((await call(S.mgr, 'PUT', `/api/medicines/${S.rx}/rx-class`, { rxClass: 'otc' })).statusCode).toBe(200);
    expect((await call(S.ph, 'POST', '/api/stock/dispense', { medicineId: S.rx, branchId: S.branch, qty: 1 })).statusCode).toBe(200);
    const otc = (await call(S.ph, 'GET', `/api/medicines?rxClass=otc&search=RX-rx-${tag}`)).json();
    expect(otc.items.length).toBe(1); expect(otc.items[0].rx_class).toBe('otc');
    const s = (await call(S.ph, 'GET', '/api/prescriptions/summary')).json();
    expect(s.counts.otc).toBeGreaterThan(0); expect(s.counts.prescription).toBeGreaterThan(0);
  });
  it('سجل الوصفات معزول بين المؤسسات', async () => {
    expect((await call(S.prv, 'GET', `/api/prescriptions/log?search=RX${tag}`)).json().items.length).toBe(0);
  });
  it('تصنيف أدوية العرض: الباراسيتامول بدون وصفة والمورفين مراقب', async () => {
    const p = (await call(S.ph, 'GET', '/api/medicines?search=PAR500')).json().items[0]; expect(p.rx_class).toBe('otc');
    const m = (await call(S.ph, 'GET', '/api/medicines?search=MOR10')).json().items[0]; expect(m.rx_class).toBe('controlled');
  });
});

describe('المساعد والتقارير', () => {
  it('المساعد يجيب عن حاجة الدواء لوصفة', async () => {
    const r = (await call(S.ph, 'POST', '/api/assistant/ask', { message: 'هل الباراسيتامول يحتاج وصفة؟' })).json();
    expect(r.tool).toBe('rx_class'); expect(r.text).toMatch(/بدون وصفة/);
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'ما الأدوية التي تحتاج وصفة' })).json().tool).toBe('rx_list');
  });
  it('تقرير الصرف بوصفة', async () => {
    const r = (await call(S.mgr, 'GET', '/api/reports/center/prescriptions')).json();
    expect(r.rows.some((x: any) => x.rx_number === `RX${tag}`)).toBe(true);
  });
});
