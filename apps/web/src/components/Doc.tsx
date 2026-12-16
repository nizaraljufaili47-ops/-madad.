// مكونات مشتركة لصفحات المستندات (التقارير، التحويلات، الطلبات...)
import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Paperclip, FileText, Upload } from 'lucide-react';
import { api, ApiError, newKey } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { Badge, Field, FormError, Modal, useApi, useToast } from './ui';

export const StatusBadge = ({ map, value }: { map: Record<string, [string, any]>; value: string }) => { const [l, t] = map[value] ?? [value, 'gray']; return <Badge tone={t}>{l}</Badge>; };

export function Info({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-3 text-sm">
    {items.map(([k, v]) => <div key={k}><dt className="text-xs text-slate">{k}</dt><dd className="mt-0.5 font-medium break-words">{v ?? '—'}</dd></div>)}</dl>;
}

export function Timeline({ items }: { items: { id: string | number; title: ReactNode; by?: string; at: string; comment?: string | null; tone?: 'red' | 'mint' }[] }) {
  return <ol className="relative border-r-2 border-line mr-2 space-y-4">
    {items.map((h) => <li key={h.id} className="pr-5 relative">
      <span className={`absolute -right-[7px] top-1.5 size-3 rounded-full ring-4 ring-white ${h.tone === 'red' ? 'bg-red-500' : h.tone === 'mint' ? 'bg-mint-400' : 'bg-ink-600'}`} />
      <div className="text-sm font-medium">{h.title}</div>
      <div className="text-xs text-slate">{h.by} · {fmtDateTime(h.at)}</div>
      {h.comment && <p className="mt-1 text-sm bg-sand/60 rounded-[10px] px-3 py-2">{h.comment}</p>}</li>)}
  </ol>;
}

// إجراء على مستند مع مفتاح منع التكرار وتحديث البيانات
export function useAction(path: string, invalidate: unknown[][], ok?: string) {
  const qc = useQueryClient(); const toast = useToast();
  return useMutation({
    mutationFn: (body: any) => api<any>(path, { method: 'POST', body, idempotencyKey: newKey() }),
    onSuccess: () => { invalidate.forEach((k) => qc.invalidateQueries({ queryKey: k })); qc.invalidateQueries({ queryKey: ['tasks'] }); qc.invalidateQueries({ queryKey: ['notif'] }); if (ok) toast('ok', ok); },
  });
}

// نافذة تأكيد مع تعليق اختياري/إلزامي
export function ConfirmDialog({ open, onClose, title, text, confirmLabel, tone = 'primary', comment, onConfirm, children }: { open: boolean; onClose: () => void; title: string; text?: ReactNode;
  confirmLabel: string; tone?: 'primary' | 'confirm' | 'danger'; comment?: 'required' | 'optional'; onConfirm: (comment: string) => Promise<unknown>; children?: ReactNode }) {
  const [c, setC] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const cls = tone === 'danger' ? 'md-btn bg-red-600 text-white hover:bg-red-700' : tone === 'confirm' ? 'md-btn-confirm' : 'md-btn-primary';
  return <Modal open={open} onClose={() => { setErr(null); onClose(); }} title={title}>
    <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setErr(null);
      if (comment === 'required' && c.trim().length < 3) { setErr('اكتب السبب أو التعليق'); return; }
      setBusy(true); try { await onConfirm(c.trim()); setC(''); onClose(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
      {text && <p className="text-sm text-slate">{text}</p>}
      {children}
      {comment && <Field label={comment === 'required' ? 'السبب / التعليق' : 'تعليق (اختياري)'} required={comment === 'required'}>
        <textarea className="md-input min-h-24 py-2" value={c} onChange={(e) => setC(e.target.value)} maxLength={1000} autoFocus /></Field>}
      <FormError message={err} />
      <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={onClose}>تراجع</button><button className={cls} disabled={busy}>{busy ? 'جارٍ التنفيذ…' : confirmLabel}</button></div>
    </form></Modal>;
}

// مرفقات المستند (PDF أو صورة) مخزنة بأمان داخل قاعدة البيانات
export function Attachments({ ownerType, ownerId, canUpload, labels = [] }: { ownerType: string; ownerId: string; canUpload: boolean; labels?: string[] }) {
  const q = useApi<any>(['att', ownerType, ownerId], `/api/attachments?ownerType=${ownerType}&ownerId=${ownerId}`);
  const qc = useQueryClient(); const toast = useToast(); const ref = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState(labels[0] ?? ''); const [busy, setBusy] = useState(false);
  const upload = async (f: File) => {
    if (f.size > 3 * 1024 * 1024) { toast('err', 'حجم الملف يتجاوز 3 ميغابايت'); return; }
    setBusy(true);
    try {
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f); });
      await api('/api/attachments', { method: 'POST', body: { ownerType, ownerId, fileName: f.name, mimeType: f.type || 'application/octet-stream', contentBase64: b64, label: label || null } });
      qc.invalidateQueries({ queryKey: ['att', ownerType, ownerId] }); toast('ok', 'أُرفق الملف');
    } catch (e) { toast('err', e instanceof ApiError ? e.message : 'تعذّر رفع الملف'); } finally { setBusy(false); if (ref.current) ref.current.value = ''; }
  };
  return <div>
    {q.data?.items?.length ? <ul className="divide-y divide-line text-sm mb-3">{q.data.items.map((a: any) => <li key={a.id} className="py-2 flex flex-wrap items-center gap-2">
      <FileText size={16} className="text-slate shrink-0" /><a href={`/api/attachments/${a.id}/file`} target="_blank" rel="noreferrer" className="hover:underline truncate">{a.file_name}</a>
      {a.label && <Badge tone="ink">{a.label}</Badge>}<span className="text-xs text-slate mr-auto">{a.uploaded_by_name} · {fmtDateTime(a.uploaded_at)}</span></li>)}</ul>
      : <p className="text-sm text-slate mb-3">لا توجد مرفقات.</p>}
    {canUpload && <div className="flex flex-wrap gap-2 items-end">
      {labels.length > 0 && <select className="md-input w-auto" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="نوع المستند">
        {labels.map((l) => <option key={l} value={l}>{l}</option>)}<option value="">مرفق آخر</option></select>}
      <input ref={ref} type="file" className="hidden" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      <button type="button" className="md-btn-secondary" disabled={busy} onClick={() => ref.current?.click()}>{busy ? <Upload size={16} className="animate-pulse" /> : <Paperclip size={16} />}{busy ? 'جارٍ الرفع…' : 'إرفاق ملف (PDF أو صورة، حتى 3 ميغابايت)'}</button></div>}
  </div>;
}

export const Section = ({ title, actions, children, className = '' }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) =>
  <section className={`md-card p-5 min-w-0 ${className}`}><div className="flex flex-wrap items-center justify-between gap-2 mb-4"><h3 className="font-display font-semibold">{title}</h3>{actions}</div>{children}</section>;
