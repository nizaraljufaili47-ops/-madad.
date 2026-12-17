import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X, CheckCircle2, AlertCircle, ChevronRight, ChevronLeft, Search, Loader2 } from 'lucide-react';
import { api, qs } from '../lib/api';
import { fmtQty } from '../lib/format';

// ——— إشعارات سريعة ———
type Toast = { id: number; kind: 'ok' | 'err'; text: string };
const ToastCtx = createContext<(kind: Toast['kind'], text: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random(); setItems((x) => [...x, { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'err' ? 7000 : 4000);
  }, []);
  return <ToastCtx.Provider value={push}>{children}
    <div className="fixed bottom-4 left-4 right-4 sm:right-auto z-[60] space-y-2 sm:w-96" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} role={t.kind === 'err' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-[12px] px-4 py-3 shadow-lg text-sm border ${t.kind === 'ok' ? 'bg-white border-mint-300 text-ink-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
          {t.kind === 'ok' ? <CheckCircle2 size={18} className="text-mint-500 shrink-0 mt-0.5" /> : <AlertCircle size={18} className="text-red-600 shrink-0 mt-0.5" />}<span>{t.text}</span>
        </div>))}
    </div></ToastCtx.Provider>;
}
export const useToast = () => useContext(ToastCtx);

// ——— نافذة حوار ———
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => { if (!open) return; const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal aria-label={title}>
      <div className="absolute inset-0 bg-ink-900/40" onClick={onClose} />
      <div className={`relative bg-white w-full ${wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'} max-h-[92dvh] overflow-y-auto rounded-t-[16px] sm:rounded-[16px] shadow-xl`}>
        <div className="sticky top-0 bg-white flex items-center justify-between border-b border-line px-5 h-14 z-10">
          <h3 className="font-display font-semibold text-lg">{title}</h3>
          <button onClick={onClose} className="p-2 -ml-2 rounded-[10px] hover:bg-sand" aria-label="إغلاق"><X size={20} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>);
}

export function Field({ label, error, hint, children, required }: { label: string; error?: string; hint?: string; children: ReactNode; required?: boolean }) {
  return <label className="block"><span className="md-label">{label}{required && <span className="text-red-600"> *</span>}</span>{children}
    {hint && !error && <span className="block text-xs text-slate mt-1">{hint}</span>}{error && <span className="block text-xs text-red-700 mt-1">{error}</span>}</label>;
}
export const FormError = ({ message }: { message?: string | null }) => message ? <div role="alert" className="rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{message}</div> : null;
export const Spinner = () => <Loader2 size={18} className="animate-spin" />;

const BADGE: Record<string, string> = { mint: 'bg-mint-50 text-mint-700 border-mint-200', amber: 'bg-amber-50 text-amber-700 border-amber-200',
  red: 'bg-red-50 text-red-700 border-red-200', ink: 'bg-ink-50 text-ink-700 border-ink-100', gray: 'bg-sand text-slate border-line' };
export const Badge = ({ tone = 'gray', children }: { tone?: keyof typeof BADGE; children: ReactNode }) =>
  <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 text-xs leading-6 ${BADGE[tone]}`}>{children}</span>;

export function expiryTone(days: number): keyof typeof BADGE { return days < 0 ? 'red' : days <= 90 ? 'amber' : 'mint'; }
export function statusBadge(status: string) {
  if (status === 'quarantined') return <Badge tone="red">معزولة</Badge>;
  if (status === 'recalled') return <Badge tone="red">مسحوبة</Badge>;
  return null;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
    <div><h2 className="font-display text-2xl font-semibold">{title}</h2>{subtitle && <p className="text-sm text-slate mt-0.5">{subtitle}</p>}</div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}</div>;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line mb-4">
    {items.map((i) => <button key={i.value} role="tab" aria-selected={value === i.value} onClick={() => onChange(i.value)}
      className={`whitespace-nowrap px-4 min-h-11 border-b-2 -mb-px text-sm font-medium ${value === i.value ? 'border-ink-800 text-ink-800' : 'border-transparent text-slate hover:text-ink-800'}`}>{i.label}</button>)}
  </div>;
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return <p className="text-xs text-slate mt-3">{fmtQty(total)} نتيجة</p>;
  return <div className="flex items-center justify-between mt-3 text-sm">
    <span className="text-slate">{fmtQty(total)} نتيجة · صفحة {page} من {pages}</span>
    <div className="flex gap-1">
      <button className="md-btn-secondary min-h-9 px-2" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="السابق"><ChevronRight size={18} /></button>
      <button className="md-btn-secondary min-h-9 px-2" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="التالي"><ChevronLeft size={18} /></button>
    </div></div>;
}

export function StatCard({ label, value, hint, tone, onClick }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'amber' | 'red' | 'mint'; onClick?: () => void }) {
  const ring = tone === 'red' ? 'border-r-4 border-r-red-500' : tone === 'amber' ? 'border-r-4 border-r-amber-400' : tone === 'mint' ? 'border-r-4 border-r-mint-400' : '';
  const C: any = onClick ? 'button' : 'div';
  return <C onClick={onClick} className={`md-card p-4 text-right w-full ${ring} ${onClick ? 'hover:border-ink-200 transition-colors' : ''}`}>
    <div className="text-sm text-slate">{label}</div>
    <div className="font-display text-[26px] font-semibold mt-1 leading-tight">{value}</div>
    {hint && <div className="text-xs text-slate mt-1">{hint}</div>}</C>;
}

export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return <div className="md-card overflow-x-auto"><table className="w-full text-sm">
    <thead className="bg-sand/60 text-slate text-xs"><tr>{head.map((h, i) => <th key={i} className="text-right font-medium px-3 py-2.5 whitespace-nowrap">{h}</th>)}</tr></thead>
    <tbody className="divide-y divide-line">{children}</tbody></table>{empty}</div>;
}

// ——— اختيار الفرع (يختفي إذا كان للمستخدم فرع واحد) ———
export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => api<{ items: { id: string; name_ar: string; code: string }[] }>('/api/org/branches'), staleTime: 300_000 });
}
export function BranchSelect({ value, onChange, allowAll = true }: { value: string; onChange: (v: string) => void; allowAll?: boolean }) {
  const { data } = useBranches();
  const items = data?.items ?? [];
  useEffect(() => { if (!allowAll && !value && items.length) onChange(items[0].id); }, [items, value, allowAll, onChange]);
  if (items.length <= 1) return null;
  return <select className="md-input w-auto min-w-44" value={value} onChange={(e) => onChange(e.target.value)} aria-label="الفرع">
    {allowAll && <option value="">كل الفروع</option>}{items.map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select>;
}

// ——— البحث عن دواء بالاسم أو الرمز أو الباركود ———
export interface MedOption { id: string; code: string; name_ar: string; unit: string; strength?: string | null; dosage_form: string; storage_requirement: string; qty_available?: string; rx_class?: string }
export function MedicinePicker({ value, onChange, branchId, autoFocus }: { value: MedOption | null; onChange: (m: MedOption | null) => void; branchId?: string; autoFocus?: boolean }) {
  const [term, setTerm] = useState(''); const [open, setOpen] = useState(false); const [debounced, setDebounced] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const q = useQuery({ queryKey: ['med-search', debounced, branchId], enabled: debounced.length >= 1,
    queryFn: () => api<{ items: MedOption[] }>(`/api/medicines${qs({ search: debounced, pageSize: 8, branchId })}`) });
  if (value) return <div className="flex items-center justify-between gap-2 md-input bg-sand/50">
    <span className="truncate"><b className="font-medium">{value.name_ar}</b> <span className="text-xs text-slate">· {value.code} · {value.dosage_form}</span></span>
    <button type="button" className="text-sm text-ink-500 hover:underline shrink-0" onClick={() => onChange(null)}>تغيير</button></div>;
  return <div ref={box} className="relative">
    <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate pointer-events-none" />
    <input className="md-input pr-9" placeholder="ابحث بالاسم أو الرمز أو امسح الباركود" value={term} autoFocus={autoFocus}
      onChange={(e) => { setTerm(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const first = q.data?.items[0]; if (first) { onChange(first); setOpen(false); } } }} />
    {open && debounced && <div className="absolute z-20 mt-1 w-full bg-white border border-line rounded-[12px] shadow-lg max-h-72 overflow-y-auto">
      {q.isFetching && <div className="px-3 py-2 text-sm text-slate">جارٍ البحث…</div>}
      {!q.isFetching && !q.data?.items.length && <div className="px-3 py-2 text-sm text-slate">لا توجد نتائج</div>}
      {q.data?.items.map((m) => <button type="button" key={m.id} onClick={() => { onChange(m); setOpen(false); setTerm(''); }}
        className="w-full text-right px-3 py-2 hover:bg-sand flex justify-between gap-2"><span><span className="font-medium">{m.name_ar}</span>
        <span className="block text-xs text-slate">{m.code} · {m.dosage_form}{m.strength ? ` · ${m.strength}` : ''}</span></span>
        {m.qty_available !== undefined && <span className="text-xs text-slate whitespace-nowrap">متاح {fmtQty(m.qty_available)}</span>}</button>)}
    </div>}
  </div>;
}

// ——— جلب البيانات مع حالات التحميل والخطأ ———
export function useApi<T>(key: unknown[], path: string | null, opts: { refetchInterval?: number } = {}) {
  return useQuery({ queryKey: key, queryFn: () => api<T>(path!), enabled: !!path, ...opts });
}
