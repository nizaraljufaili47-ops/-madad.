import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Thermometer, AlertTriangle, CheckCircle2, History } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, Modal, PageHeader, Spinner, Table, Tabs, useApi, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError } from '../lib/api';
import { fmtDateTime, fmtQty } from '../lib/format';

const EX_STATUS: Record<string, [string, any]> = { open: ['مستمر', 'red'], under_assessment: ['بانتظار التقييم', 'amber'], closed: ['مغلق', 'mint'] };
export function Storage() {
  const [tab, setTab] = useState<'locations' | 'excursions'>('locations');
  const ex = useApi<any>(['excursions'], '/api/storage/excursions');
  const pending = ex.data?.items.filter((e: any) => e.status !== 'closed').length ?? 0;
  return <div><PageHeader title="ظروف التخزين" subtitle="سجّل الحرارة لكل ثلاجة وموقع. القراءة خارج المدى تعزل الدفعات تلقائياً حتى يقيّمها المختص" />
    <Tabs value={tab} onChange={setTab} items={[{ value: 'locations', label: 'المواقع والقراءات' }, { value: 'excursions', label: <>الانحرافات {pending > 0 && <Badge tone="red">{pending}</Badge>}</> }]} />
    {tab === 'locations' ? <Locations /> : <Excursions q={ex} />}</div>;
}

function Locations() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useApi<any>(['storage-locations'], '/api/storage/locations', { refetchInterval: 60_000 });
  const [loc, setLoc] = useState<any>(null); const [hist, setHist] = useState<any>(null);
  const [f, setF] = useState({ tempC: '', humidity: '', notes: '' });
  const m = useMutation({ mutationFn: () => api<any>('/api/storage/readings', { method: 'POST', body: { locationId: loc.id, tempC: Number(f.tempC), humidity: f.humidity === '' ? null : Number(f.humidity), notes: f.notes || null } }),
    onSuccess: (r) => { r.outOfRange ? toast('err', `القراءة خارج المدى المسموح. عُزلت ${r.quarantined} دفعة وفُتح انحراف للتقييم.`) : toast('ok', 'تم تسجيل القراءة');
      setLoc(null); setF({ tempC: '', humidity: '', notes: '' }); qc.invalidateQueries(); } });
  const h = useApi<any>(['readings', hist?.id], hist ? `/api/storage/readings?locationId=${hist.id}&days=7` : null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  return <>
    <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{q.data.items.map((l: any) => { const r = l.last_reading; const ex = l.open_excursion;
      const stale = !r || Date.now() - new Date(r.measured_at).getTime() > 12 * 3600_000;
      return <div key={l.id} className={`md-card p-4 ${ex ? 'border-red-300' : ''}`}>
        <div className="flex justify-between items-start"><div><div className="font-display font-semibold">{l.name_ar}</div><div className="text-xs text-slate">{l.branch_name} · المدى {fmtQty(l.min_temp_c)}–{fmtQty(l.max_temp_c)}°م</div></div>
          {ex ? <Badge tone="red">{EX_STATUS[ex.status][0]}</Badge> : r ? <Badge tone="mint">ضمن المدى</Badge> : <Badge>لا قراءات</Badge>}</div>
        <div className="flex items-end gap-2 my-3"><Thermometer className={r?.is_out_of_range ? 'text-red-600' : 'text-ink-400'} />
          <span className={`font-display text-3xl font-semibold ${r?.is_out_of_range ? 'text-red-700' : ''}`} dir="ltr">{r ? `${fmtQty(r.temp_c)}°` : '—'}</span>
          {r?.humidity != null && <span className="text-sm text-slate mb-1">رطوبة {fmtQty(r.humidity)}%</span>}</div>
        <div className={`text-xs ${stale ? 'text-amber-700' : 'text-slate'}`}>{r ? `آخر قراءة ${fmtDateTime(r.measured_at)}` : 'لم تُسجَّل أي قراءة'}{stale && r ? ' · مضى أكثر من 12 ساعة' : ''}</div>
        {l.quarantined_batches > 0 && <div className="text-xs text-red-700 mt-1">{l.quarantined_batches} دفعة معزولة في هذا الموقع</div>}
        <div className="flex gap-2 mt-3"><button className="md-btn-primary min-h-9 text-sm flex-1" onClick={() => setLoc(l)}>تسجيل قراءة</button>
          <button className="md-btn-secondary min-h-9 text-sm" onClick={() => setHist(l)} aria-label="السجل"><History size={16} /></button></div>
      </div>; })}</div>
    <Modal open={!!loc} onClose={() => setLoc(null)} title={`تسجيل قراءة — ${loc?.name_ar ?? ''}`}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
        <p className="text-sm text-slate">المدى المسموح: {fmtQty(loc?.min_temp_c)} إلى {fmtQty(loc?.max_temp_c)} درجة مئوية.</p>
        <div className="grid grid-cols-2 gap-3"><Field label="الحرارة (°م)" required><input className="md-input" type="number" step="0.1" min="-80" max="80" value={f.tempC} onChange={(e) => setF({ ...f, tempC: e.target.value })} required autoFocus /></Field>
          <Field label="الرطوبة (%)"><input className="md-input" type="number" step="1" min="0" max="100" value={f.humidity} onChange={(e) => setF({ ...f, humidity: e.target.value })} /></Field></div>
        {f.tempC !== '' && loc && (Number(f.tempC) < Number(loc.min_temp_c) || Number(f.tempC) > Number(loc.max_temp_c)) &&
          <div className="flex gap-2 text-sm bg-red-50 border border-red-200 rounded-[12px] p-3 text-red-800"><AlertTriangle size={18} className="shrink-0" />هذه القيمة خارج المدى. عند الحفظ ستُعزل كل الدفعات في هذا الموقع ويُفتح انحراف يحتاج تقييم المختص.</div>}
        <Field label="ملاحظة"><input className="md-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="مثال: انقطاع كهرباء" /></Field>
        <FormError message={m.error ? (m.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setLoc(null)}>إلغاء</button>
          <button className="md-btn-primary" disabled={m.isPending}>{m.isPending && <Spinner />}حفظ القراءة</button></div></form></Modal>
    <Modal open={!!hist} onClose={() => setHist(null)} title={`سجل القراءات — ${hist?.name_ar ?? ''}`} wide>
      {h.isLoading ? <Loading /> : h.data?.items.length ? <>
        <div className="flex items-end gap-[2px] h-28 mb-4" role="img" aria-label="رسم القراءات">{[...h.data.items].reverse().map((r: any) => {
          const lo = Number(hist.min_temp_c) - 4, hi = Number(hist.max_temp_c) + 6; const pct = Math.max(4, Math.min(100, ((Number(r.temp_c) - lo) / (hi - lo)) * 100));
          return <div key={r.id} title={`${fmtDateTime(r.measured_at)}: ${r.temp_c}°`} className={`flex-1 rounded-t-[2px] ${r.is_out_of_range ? 'bg-red-500' : 'bg-ink-300'}`} style={{ height: `${pct}%` }} />; })}</div>
        <Table head={['الوقت', 'الحرارة', 'الرطوبة', 'سجّلها', 'ملاحظة']}>{h.data.items.map((r: any) => <tr key={r.id} className={r.is_out_of_range ? 'bg-red-50' : ''}>
          <td className="px-3 py-1.5 text-xs">{fmtDateTime(r.measured_at)}</td><td className={`px-3 py-1.5 font-medium ${r.is_out_of_range ? 'text-red-700' : ''}`} dir="ltr" style={{ textAlign: 'right' }}>{r.temp_c}°</td>
          <td className="px-3 py-1.5 text-slate">{r.humidity ?? '—'}</td><td className="px-3 py-1.5 text-xs text-slate">{r.recorded_by_name}</td><td className="px-3 py-1.5 text-xs text-slate">{r.notes}</td></tr>)}</Table></>
        : <Empty title="لا قراءات خلال 7 أيام" />}</Modal>
  </>;
}

function Excursions({ q }: { q: any }) {
  const { can } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const [ex, setEx] = useState<any>(null); const [f, setF] = useState({ assessment: '', actionTaken: '' }); const [dec, setDec] = useState<Record<string, string>>({});
  const m = useMutation({ mutationFn: () => api(`/api/storage/excursions/${ex.id}/assess`, { method: 'POST', body: { ...f, decisions: Object.entries(dec).map(([batchId, decision]) => ({ batchId, decision })) } }),
    onSuccess: () => { toast('ok', 'تم حفظ التقييم وإغلاق الانحراف'); setEx(null); qc.invalidateQueries(); } });
  if (q.isLoading) return <Loading />;
  if (!q.data?.items.length) return <Empty title="لا انحرافات مسجلة" hint="أي قراءة خارج المدى تظهر هنا تلقائياً." />;
  return <>
    <div className="space-y-3">{q.data.items.map((e: any) => <div key={e.id} className="md-card p-4">
      <div className="flex flex-wrap justify-between gap-2"><div><div className="font-medium">{e.location_name} · {e.branch_name}</div>
        <div className="text-xs text-slate">بدأ {fmtDateTime(e.started_at)}{e.ended_at ? ` · انتهى ${fmtDateTime(e.ended_at)} (${e.duration_minutes} دقيقة)` : ' · مستمر'} · أعلى قراءة {e.max_temp_c}° · المدى {fmtQty(e.range_min)}–{fmtQty(e.range_max)}°</div></div>
        <Badge tone={EX_STATUS[e.status][1]}>{EX_STATUS[e.status][0]}</Badge></div>
      {e.batches.length > 0 && <div className="flex flex-wrap gap-1.5 mt-3">{e.batches.map((b: any) => <span key={b.batch_id} className="text-xs bg-sand rounded-full px-2.5 py-1">{b.medicine_name} <b dir="ltr">{b.batch_no}</b>
        {b.decision !== 'pending' && ` · ${b.decision === 'released' ? 'أُفرج عنها' : b.decision === 'dispose' ? 'للتخلص' : 'إرجاع للمورد'}`}</span>)}</div>}
      {e.status === 'closed' ? <p className="text-sm mt-3 text-slate"><CheckCircle2 size={14} className="inline text-mint-500" /> قيّمه {e.assessed_by_name}: {e.assessment} — الإجراء: {e.action_taken}</p>
        : e.status === 'open' ? <p className="text-sm text-red-700 mt-3">الحرارة ما زالت خارج المدى. سجّل قراءة جديدة بعد معالجة المشكلة.</p>
        : can('storage.assess') ? <button className="md-btn-primary mt-3 min-h-9 text-sm" onClick={() => { setEx(e); setDec(Object.fromEntries(e.batches.map((b: any) => [b.batch_id, 'released']))); setF({ assessment: '', actionTaken: '' }); }}>تقييم واتخاذ قرار</button>
        : <p className="text-sm text-slate mt-3">بانتظار تقييم مسؤول الصيدلية.</p>}
    </div>)}</div>
    <Modal open={!!ex} onClose={() => setEx(null)} title="تقييم الانحراف الحراري" wide>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
        <p className="text-sm text-slate">حدّد قراراً لكل دفعة بناءً على مدة التجاوز وتعليمات ثبات المنتج من الشركة المصنعة.</p>
        <ul className="divide-y divide-line border border-line rounded-[12px]">{ex?.batches.map((b: any) => <li key={b.batch_id} className="px-3 py-2 flex flex-wrap justify-between gap-2 items-center text-sm">
          <span>{b.medicine_name} <b dir="ltr">{b.batch_no}</b> <span className="text-xs text-slate">({fmtQty(b.qty_at_time)})</span></span>
          <select className="md-input w-auto min-h-9" value={dec[b.batch_id]} onChange={(e) => setDec({ ...dec, [b.batch_id]: e.target.value })}>
            <option value="released">صالحة — فك العزل</option><option value="dispose">غير صالحة — للتخلص</option><option value="return_to_supplier">إرجاع للمورد</option></select></li>)}</ul>
        <Field label="التقييم" required><textarea className="md-input min-h-20 py-2" value={f.assessment} onChange={(e) => setF({ ...f, assessment: e.target.value })} minLength={10} required /></Field>
        <Field label="الإجراء المتخذ" required><input className="md-input" value={f.actionTaken} onChange={(e) => setF({ ...f, actionTaken: e.target.value })} required minLength={3} placeholder="مثال: صيانة الثلاجة ونقل الأدوية مؤقتاً" /></Field>
        <FormError message={m.error ? (m.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setEx(null)}>إلغاء</button>
          <button className="md-btn-primary" disabled={m.isPending}>{m.isPending && <Spinner />}حفظ وإغلاق</button></div></form></Modal>
  </>;
}
