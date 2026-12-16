export const fmtQty = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 3 }) : '—'; };
export const fmtOMR = (v: unknown) => `${Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ر.ع`;
export const fmtDate = (v?: string | null) => { if (!v) return '—'; const [y, m, d] = String(v).slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
export const fmtDateTime = (v?: string | null) => v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Asia/Muscat', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const today = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Muscat' });
export const MOVE_LABEL: Record<string, string> = { opening_balance: 'رصيد افتتاحي', receipt: 'استلام', dispense: 'صرف', return_from_patient: 'إرجاع من مريض',
  transfer_out: 'تحويل صادر', transfer_in: 'تحويل وارد', transfer_loss: 'فرق تحويل', disposal: 'تخلص', recall_return: 'إرجاع مسحوب', count_adjustment: 'تسوية جرد',
  damage: 'تالف', correction: 'تصحيح', relocation_out: 'نقل داخلي', relocation_in: 'نقل داخلي' };
export const STORAGE_LABEL: Record<string, string> = { room: 'حرارة الغرفة', cool: 'مكان بارد', fridge: 'ثلاجة 2–8°م', freezer: 'مجمد' };
export const BUCKET_LABEL: Record<string, string> = { expired: 'منتهية', within_30: 'خلال 30 يوماً', within_60: 'خلال 60 يوماً', within_90: 'خلال 90 يوماً', safe: 'آمنة' };
export const daysLabel = (d: number) => d < 0 ? `منتهٍ منذ ${-d} يوماً` : d === 0 ? 'ينتهي اليوم' : `${d} يوماً`;
