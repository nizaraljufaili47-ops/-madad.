import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { forecastSeries } from '../src/modules/forecast/engine.js';
import { norm } from '../src/modules/assistant/routes.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['adm', 'admin.inst'], ['rcv', 'receiver'], ['br', 'branch']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('محرك التنبؤ', () => {
  it('يختار الطريقة حسب كفاية البيانات', () => {
    expect(forecastSeries([10, 12], 0, 45).sufficiency).toBe('insufficient');
    expect(forecastSeries(Array(8).fill(50), 0, 250).sufficiency).toBe('limited');
    const W = [1.6, 1.45, 1.1, 0.85, 0.7, 0.6, 0.6, 0.65, 0.8, 1.05, 1.4, 1.7];
    const f = forecastSeries(Array.from({ length: 26 }, (_, i) => 200 * W[i % 12]), 0, 800);
    expect(f.sufficiency).toBe('strong'); expect(f.seasonal?.isSeasonal).toBe(true); expect(['seasonal_naive', 'holt_winters']).toContain(f.method);
    expect(f.lower[0]).toBeLessThanOrEqual(f.yhat[0]); expect(f.upper[0]).toBeGreaterThanOrEqual(f.yhat[0]);
  });
  it('الصيدلي لا يشغّل التنبؤ، والمدير يشغّله', async () => {
    expect((await call(S.ph, 'POST', '/api/forecast/run', {})).statusCode).toBe(403);
    const r = await call(S.mgr, 'POST', '/api/forecast/run', {});
    expect(r.statusCode).toBe(200); expect(r.json().pairs).toBeGreaterThan(10); expect(r.json().strong).toBeGreaterThan(0); expect(r.json().seasonal).toBeGreaterThan(0);
  });
  it('الملخص والتفاصيل والموسمية', async () => {
    const s = (await call(S.ph, 'GET', '/api/forecast')).json();
    expect(s.items.length).toBeGreaterThan(5);
    const sal = s.items.find((i: any) => i.code === 'SAL100'); expect(sal.is_seasonal).toBe(true);
    expect(s.items.some((i: any) => i.sufficiency === 'insufficient')).toBe(true);
    const d = (await call(S.ph, 'GET', `/api/forecast/medicine/${sal.medicine_id}`)).json();
    expect(d.history.length).toBeGreaterThan(12); expect(d.forecast.length).toBe(3); expect(d.explanation.candidates.length).toBeGreaterThan(1); expect(d.reorder.formula).toMatch(/مخزون الأمان/);
  });
  it('كشف الشذوذ', async () => {
    const a = (await call(S.mgr, 'GET', '/api/forecast/anomalies?status=all')).json();
    expect(a.items.length).toBeGreaterThan(0);
  });
  it('جهة الاستلام لا ترى التنبؤ', async () => {
    expect((await call(S.rcv, 'GET', '/api/forecast')).statusCode).toBe(403);
  });
});

describe('الهدر والراكد', () => {
  it('الهدر الفعلي والمحتمل', async () => {
    const w = await call(S.mgr, 'GET', '/api/waste'); expect(w.statusCode).toBe(200);
    expect(w.json().potential.qty).toBeGreaterThanOrEqual(0); expect(w.json().method).toBeTruthy();
  });
  it('الراكد واقتراحات التوزيع', async () => {
    const d = await call(S.mgr, 'GET', '/api/dead-stock'); expect(d.statusCode).toBe(200); expect(Array.isArray(d.json().suggestions)).toBe(true);
  });
});

describe('المساعد', () => {
  it('تطبيع النص العربي', () => { expect(norm('أنسولينٌ؟')).toBe('انسولين'); });
  it('سؤال الرصيد يعيد أرقاماً ومصادر', async () => {
    const r = (await call(S.ph, 'POST', '/api/assistant/ask', { message: 'كم رصيد باراسيتامول؟' })).json();
    expect(r.tool).toBe('stock'); expect(r.sources.length).toBeGreaterThan(0); expect(r.table.rows.length).toBeGreaterThan(0); S.conv = r.conversationId;
  });
  it('الصلاحية والنواقص والتنبؤ والمهام', async () => {
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'ما الذي ينتهي خلال 60 يوم', conversationId: S.conv })).json().tool).toBe('expiry');
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'وش النواقص' })).json().tool).toBe('low_stock');
    const f = (await call(S.ph, 'POST', '/api/assistant/ask', { message: 'توقع استهلاك سالبوتامول الشهر القادم' })).json();
    expect(f.tool).toBe('forecast'); expect(f.table.rows.length).toBeGreaterThan(0);
    expect((await call(S.mgr, 'POST', '/api/assistant/ask', { message: 'ما مهامي' })).json().tool).toBe('tasks');
  });
  it('يحترم الصلاحيات ونطاق الفروع', async () => {
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'هل يوجد انحراف حرارة' })).json().tool).toBe('storage');
    const r = (await call(S.br, 'POST', '/api/assistant/ask', { message: 'كم رصيد باراسيتامول' })).json();
    expect(r.table.rows.length).toBe(1);
  });
  it('المحادثة محفوظة وخاصة بصاحبها', async () => {
    expect((await call(S.ph, 'GET', `/api/assistant/conversations/${S.conv}`)).json().messages.length).toBe(4);
    expect((await call(S.mgr, 'GET', `/api/assistant/conversations/${S.conv}`)).statusCode).toBe(404);
  });
});
