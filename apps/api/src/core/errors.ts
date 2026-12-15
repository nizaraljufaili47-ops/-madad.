export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const Forbidden = (msg = 'لا تملك صلاحية تنفيذ هذا الإجراء') => new AppError(403, 'forbidden', msg);
export const Unauthorized = (msg = 'يجب تسجيل الدخول') => new AppError(401, 'unauthorized', msg);
export const NotFound = (msg = 'العنصر غير موجود') => new AppError(404, 'not_found', msg);
export const BadRequest = (msg: string, details?: unknown) => new AppError(400, 'bad_request', msg, details);

// تحويل أخطاء قاعدة البيانات إلى رسائل عربية واضحة
export function mapDbError(e: any): AppError | null {
  if (!e || typeof e.code !== 'string') return null;
  const m = (e.message as string) ?? '';
  switch (e.code) {
    case 'P0001': return new AppError(409, 'immutable', m);
    case 'P0002': return new AppError(409, 'expired_batch', m);
    case 'P0003': return new AppError(409, 'batch_not_dispensable', m);
    case 'P0004': return new AppError(409, 'insufficient_stock', m);
    case '22023': return new AppError(400, 'invalid_quantity', m);
    case '23505': return new AppError(409, 'duplicate', 'العملية مسجلة مسبقاً أو القيمة مكررة');
    case '23514': return new AppError(400, 'constraint', 'البيانات المدخلة لا تستوفي قواعد التحقق');
    case '23503': return new AppError(400, 'reference', 'يوجد ربط بعنصر غير موجود أو غير مسموح');
    case '42501': return new AppError(403, 'forbidden', m.includes('row-level') ? 'لا يمكن الوصول إلى بيانات مؤسسة أخرى' : m);
    case '40001': case '40P01': return new AppError(409, 'conflict', 'تعارض مع عملية متزامنة؛ أعد المحاولة');
    default: return null;
  }
}
