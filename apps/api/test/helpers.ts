import { buildApp } from '../src/app.js';
export const PW = process.env.DEMO_PASSWORD ?? 'Madad@Demo2026';
export const H = { 'x-madad-client': 'web', 'content-type': 'application/json' };
export async function login(app: Awaited<ReturnType<typeof buildApp>>, email: string, password = PW) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password } });
  const c = r.cookies.find((c) => c.name === 'madad_sid');
  return { res: r, cookie: c ? `madad_sid=${c.value}` : '' };
}
