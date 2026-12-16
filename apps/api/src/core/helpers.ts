import type { FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { sql } from '../db.js';
import { AppError, Forbidden } from './errors.js';

export const uuid = z.string().uuid('معرّف غير صالح');
export const qty = z.coerce.number({ message: 'الكمية يجب أن تكون رقماً' }).positive('الكمية يجب أن تكون أكبر من صفر').max(10_000_000, 'الكمية كبيرة جداً');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ يجب أن تكون YYYY-MM-DD');
export const optText = (max = 500) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

// الفروع المسموحة للمستخدم (null = كل فروع المؤسسة)
export const branchScope = (req: FastifyRequest) => req.auth!.branchScope;
export function assertBranch(req: FastifyRequest, branchId: string) {
  const s = branchScope(req);
  if (s && !s.includes(branchId)) throw Forbidden('لا تملك صلاحية على هذا الفرع');
}
// يحدد الفرع الافتراضي: المطلوب إن وُجد، أو الفرع الوحيد في نطاق المستخدم
export function pickBranch(req: FastifyRequest, branchId?: string | null): string | null {
  if (branchId) { assertBranch(req, branchId); return branchId; }
  const s = branchScope(req);
  return s && s.length === 1 ? s[0] : null;
}

// منع تكرار العملية نفسها (نقرتان، إعادة إرسال بعد انقطاع): المفتاح يُحفظ في نفس الـ Transaction
export async function idempotent<T>(tx: Transaction<any>, req: FastifyRequest, operation: string, fn: () => Promise<T>): Promise<T> {
  const key = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 100);
  if (!key) return fn();
  const prev = await tx.selectFrom('idempotency_keys').select(['response', 'operation']).where('key', '=', key).executeTakeFirst();
  if (prev) {
    if (prev.operation !== operation) throw new AppError(409, 'idempotency_conflict', 'مفتاح العملية مستخدم لعملية أخرى');
    return prev.response as T;
  }
  const result = await fn();
  await tx.insertInto('idempotency_keys').values({ institution_id: req.auth!.institutionId, key, operation, user_id: req.auth!.userId,
    response: JSON.stringify(result ?? null) }).execute();
  return result;
}

export async function nextNumber(tx: Transaction<any>, institutionId: string, docType: string, prefix: string) {
  const year = new Date().getFullYear();
  const r = await sql<{ last_value: number }>`
    INSERT INTO midad.document_counters (institution_id, doc_type, year, last_value) VALUES (${institutionId}, ${docType}, ${year}, 1)
    ON CONFLICT (institution_id, doc_type, year) DO UPDATE SET last_value = document_counters.last_value + 1
    RETURNING last_value`.execute(tx);
  return `${prefix}-${year}-${String(r.rows[0].last_value).padStart(5, '0')}`;
}

export const pageParams = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
