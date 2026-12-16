export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: { path: string; message: string }[]) { super(message); }
}
export async function api<T>(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET', credentials: 'same-origin',
      headers: { 'x-madad-client': 'web', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.idempotencyKey ? { 'idempotency-key': init.idempotencyKey } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'تعذّر الاتصال بالخادم. تحقق من الاتصال ثم أعد المحاولة؛ لم تُنفَّذ العملية.');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? 'حدث خطأ غير متوقع', data?.error?.fields);
  return data as T;
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
export function qs(params: Record<string, unknown>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString(); return s ? `?${s}` : '';
}
// تنزيل ملف من الخادم مع الكوكي (Excel/CSV)
export async function download(path: string) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { 'x-madad-client': 'web' } });
  if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(res.status, 'error', d?.error?.message ?? 'تعذّر تنزيل الملف'); }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'madad-report';
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
