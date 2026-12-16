import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { process.env.SEED_DEMO = 'true'; app = await buildApp(); });
afterAll(async () => { delete process.env.SEED_DEMO; await app.close(); await pool.end(); });

describe('الدخول التجريبي السريع', () => {
  it('يعرض حسابات العرض فقط', async () => {
    const r = (await app.inject({ url: '/api/auth/demo-accounts' })).json();
    expect(r.enabled).toBe(true); expect(r.items.length).toBeGreaterThanOrEqual(7);
    expect(r.items.every((i: any) => i.email.endsWith('@demo.madad.om'))).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/password|hash/i);
  });
  it('يدخل حساب العرض بلا كلمة مرور', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/demo-login', headers: H, payload: { email: 'manager@demo.madad.om' } });
    expect(r.statusCode).toBe(200); expect(r.cookies.some((c) => c.name === 'madad_sid')).toBe(true);
  });
  it('يرفض الحسابات الحقيقية', async () => {
    const sys = (await login(app, 'sysadmin@demo.madad.om')).cookie;
    const roles = (await app.inject({ url: '/api/admin/users', headers: { ...H, cookie: sys } })).json().roles;
    const email = `real${Date.now()}@hospital.om`;
    await app.inject({ method: 'POST', url: '/api/admin/users', headers: { ...H, cookie: sys }, payload: { email, fullName: 'حساب حقيقي', roleId: roles[0].id } });
    expect((await app.inject({ method: 'POST', url: '/api/auth/demo-login', headers: H, payload: { email } })).statusCode).toBe(403);
  });
  it('معطّل خارج بيئة العرض', async () => {
    delete process.env.SEED_DEMO;
    expect((await app.inject({ method: 'POST', url: '/api/auth/demo-login', headers: H, payload: { email: 'manager@demo.madad.om' } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/auth/demo-accounts' })).json().enabled).toBe(false);
    process.env.SEED_DEMO = 'true';
  });
});
