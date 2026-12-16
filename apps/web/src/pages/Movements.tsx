import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Download, ArrowRight } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, Field, FormError, Modal, PageHeader, Pagination, Spinner, Table, Tabs, useApi, useBranches, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, download, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty, MOVE_LABEL, today } from '../lib/format';

export function Movements() {
  const { can } = useAuth(); const [tab, setTab] = useState<'log' | 'counts'>('log');
  return <div><PageHeader title="حركة الأدوية والجرد" subtitle="كل تغيير في الكميات مسجل هنا ولا يمكن تعديله أو حذفه" />
    <Tabs value={tab} onChange={setTab} items={[{ value: 'log', label: 'سجل الحركات' }, ...(can('counts.perform') ? [{ value: 'counts' as const, label: 'الجرد والتسويات' }] : [])]} />
    {tab === 'log' ? <MovementLog /> : <CountsList />}</div>;
}

function MovementLog() {
  const toast = useToast();
  const [branch, setBranch] = useState(''); const [type, setType] = useState(''); const [from, setFrom] = useState(today(-30)); const [to, setTo] = useState(today());
  const [search, setSearch] = useState(''); const [deb, setDeb] = useState(''); const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setDeb(search); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  const q = useApi<any>(['movements', branch, type, from, to, deb, page], `/api/movements${qs({ branchId: branch, type, from, to, search: deb, page, pageSize: 30 })}`);
  const exp = (format: string) => download(`/api/reports/movements${qs({ format, branchId: branch, from, to })}`).catch((e) => toast('err', e.message));
  return <>
    <div className="flex flex-wrap gap-2 mb-4 items-end">
      <input className="md-input flex-1 min-w-48" placeholder="بحث بالدواء أو التشغيلة" value={search} onChange={(e) => setSearch(e.target.value)} />
      <BranchSelect value={branch} onChange={(v) => { setBranch(v); setPage(1); }} />
      <select className="md-input w-auto" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} aria-label="نوع الحركة"><option value="">كل الأنواع</option>
        {['receipt', 'dispense', 'return_from_patient', 'damage', 'count_adjustment', 'correction', 'disposal'].map((t) => <option key={t} value={t}>{MOVE_LABEL[t]}</option>)}</select>
      <label className="text-xs text-slate">من<input type="date" className="md-input w-auto block" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
      <label className="text-xs text-slate">إلى<input type="date" className="md-input w-auto block" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
      <button className="md-btn-secondary" onClick={() => exp('xlsx')}><Download size={16} />Excel</button>
      <button className="md-btn-secondary" onClick={() => exp('csv')}>CSV</button>
    </div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : <>
      <Table head={['الوقت', 'النوع', 'الدواء', 'التشغيلة', 'الكمية', 'الرصيد بعد', 'الفرع / الموقع', 'المستخدم', 'السبب']}
        empty={!q.data.items.length && <Empty title="لا حركات في هذه الفترة" />}>
        {q.data.items.map((m: any) => <tr key={m.id}>
          <td className="px-3 py-2 text-xs text-slate whitespace-nowrap">{fmtDateTime(m.performed_at)}</td>
          <td className="px-3 py-2 whitespace-nowrap">{MOVE_LABEL[m.movement_type]}</td><td className="px-3 py-2">{m.medicine_name}</td>
          <td className="px-3 py-2" dir="ltr" style={{ textAlign: 'right' }}>{m.batch_no}</td>
          <td className={`px-3 py-2 font-medium whitespace-nowrap ${Number(m.qty_delta) < 0 ? 'text-red-700' : 'text-mint-700'}`} dir="ltr" style={{ textAlign: 'right' }}>{Number(m.qty_delta) > 0 ? '+' : ''}{fmtQty(m.qty_delta)}</td>
          <td className="px-3 py-2">{fmtQty(m.balance_after)}</td><td className="px-3 py-2 text-xs text-slate">{m.branch_name}<div>{m.location_name}</div></td>
          <td className="px-3 py-2 text-xs text-slate">{m.user_name}</td><td className="px-3 py-2 text-xs text-slate max-w-56">{m.reason}</td></tr>)}
      </Table><Pagination page={page} pageSize={30} total={q.data.total} onPage={setPage} /></>}
  </>;
}

const COUNT_STATUS: Record<string, [string, any]> = { in_progress: ['قيد العد', 'ink'], submitted: ['بانتظار الاعتماد', 'amber'], posted: ['معتمد ومرحّل', 'mint'], cancelled: ['ملغى', 'gray'] };
function CountsList() {
  const toast = useToast(); const qc = useQueryClient(); const nav = useNavigate();
  const [open, setOpen] = useState(false); const [branch, setBranch] = useState(''); const [blind, setBlind] = useState(true);
  const branches = useBranches();
  useEffect(() => { if (!branch && branches.data?.items.length) setBranch(branches.data.items[0].id); }, [branches.data, branch]);
  const q = useApi<any>(['counts'], '/api/counts');
  const start = useMutation({ mutationFn: () => api<any>('/api/counts', { method: 'POST', body: { branchId: branch, isBlind: blind } }),
    onSuccess: (r) => { toast('ok', `بدأ الجرد ${r.number} (${r.lines} بنداً)`); qc.invalidateQueries({ queryKey: ['counts'] }); setOpen(false); nav(`/movements/counts/${r.id}`); } });
  return <>
    <div className="flex justify-end mb-3"><button className="md-btn-primary" onClick={() => setOpen(true)}><ClipboardList size={18} />بدء جرد</button></div>
    {q.isLoading ? <Loading /> : <Table head={['الرقم', 'الفرع', 'الحالة', 'التقدم', 'الفروقات', 'بدأه', 'التاريخ', '']} empty={!q.data?.items.length && <Empty title="لا توجد جلسات جرد" hint="ابدأ جرداً لمطابقة الكميات الفعلية مع النظام." />}>
      {q.data?.items.map((c: any) => <tr key={c.id}><td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{c.number}</td><td className="px-3 py-2.5">{c.branch_name}</td>
        <td className="px-3 py-2.5"><Badge tone={COUNT_STATUS[c.status][1]}>{COUNT_STATUS[c.status][0]}</Badge></td>
        <td className="px-3 py-2.5 text-slate">{c.counted} / {c.lines}</td><td className="px-3 py-2.5">{c.status === 'in_progress' ? '—' : c.variances}</td>
        <td className="px-3 py-2.5 text-xs text-slate">{c.started_by_name}</td><td className="px-3 py-2.5 text-xs text-slate">{fmtDateTime(c.started_at)}</td>
        <td className="px-3 py-2.5"><Link to={`/movements/counts/${c.id}`} className="text-sm text-ink-500 hover:underline">فتح</Link></td></tr>)}</Table>}
    <Modal open={open} onClose={() => setOpen(false)} title="بدء جلسة جرد">
      <form onSubmit={(e) => { e.preventDefault(); start.mutate(); }} className="space-y-4">
        <p className="text-sm text-slate">تُلتقط الكميات النظامية لكل الدفعات التي لها رصيد في الفرع لحظة البدء.</p>
        {(branches.data?.items.length ?? 0) > 1 && <Field label="الفرع"><select className="md-input" value={branch} onChange={(e) => setBranch(e.target.value)}>
          {branches.data?.items.map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} />جرد أعمى (إخفاء الكمية النظامية عن العادّ)</label>
        <FormError message={start.error ? (start.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setOpen(false)}>إلغاء</button>
          <button className="md-btn-primary" disabled={start.isPending}>{start.isPending && <Spinner />}بدء</button></div></form></Modal>
  </>;
}

export function CountSheet() {
  const { id } = useParams(); const { can } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const q = useApi<any>(['count', id], `/api/counts/${id}`);
  const [vals, setVals] = useState<Record<string, { qty: string; reason: string }>>({}); const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => { if (q.data) setVals(Object.fromEntries(q.data.lines.map((l: any) => [l.id, { qty: l.counted_qty ?? '', reason: l.variance_reason ?? '' }]))); }, [q.data]);
  const act = useMutation({ mutationFn: (a: string) => api<any>(`/api/counts/${id}/${a}`, { method: 'POST', body: {} }),
    onSuccess: (r, a) => { toast('ok', a === 'approve' ? `تم الاعتماد وترحيل ${r.adjustments} تسوية` : a === 'submit' ? 'أُرسل الجرد للاعتماد' : a === 'cancel' ? 'أُلغي الجرد' : 'أُعيد الجرد للعد'); qc.invalidateQueries(); } });
  const save = async (lineId: string) => {
    const v = vals[lineId]; if (v.qty === '') return; setSaving(lineId);
    try { await api(`/api/counts/${id}/lines/${lineId}`, { method: 'PATCH', body: { countedQty: Number(v.qty), varianceReason: v.reason || null } }); await q.refetch(); }
    catch (e) { toast('err', (e as Error).message); } finally { setSaving(null); }
  };
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const { count: c, lines, showSystem } = q.data; const editable = c.status === 'in_progress';
  const done = lines.filter((l: any) => l.counted_qty !== null).length;
  return <div className="space-y-4">
    <Link to="/movements" className="inline-flex items-center gap-1 text-sm text-slate hover:text-ink-800"><ArrowRight size={16} />الجرد</Link>
    <PageHeader title={`جرد ${c.number}`} subtitle={`${COUNT_STATUS[c.status][0]} · ${done} من ${lines.length} بنداً معدوداً${c.is_blind ? ' · جرد أعمى' : ''}`}
      actions={<>
        {editable && <button className="md-btn-primary" disabled={act.isPending} onClick={() => act.mutate('submit')}>إرسال للاعتماد</button>}
        {c.status === 'submitted' && can('counts.approve') && <><button className="md-btn-confirm" disabled={act.isPending} onClick={() => act.mutate('approve')}>اعتماد وترحيل الفروقات</button>
          <button className="md-btn-secondary" onClick={() => act.mutate('return')}>إعادة للعد</button></>}
        {['in_progress', 'submitted'].includes(c.status) && <button className="md-btn-secondary text-red-700" onClick={() => confirm('إلغاء جلسة الجرد؟') && act.mutate('cancel')}>إلغاء</button>}</>} />
    <FormError message={act.error ? (act.error as ApiError).message : null} />
    <div className="h-2 bg-sand rounded-full overflow-hidden"><div className="h-full bg-mint-400" style={{ width: `${(done / Math.max(1, lines.length)) * 100}%` }} /></div>
    <Table head={['الدواء', 'التشغيلة', 'الموقع', ...(showSystem ? ['النظامي'] : []), 'المعدود', ...(showSystem ? ['الفرق'] : []), 'سبب الفرق']}>
      {lines.map((l: any) => { const v = vals[l.id] ?? { qty: '', reason: '' }; const variance = showSystem && v.qty !== '' ? Number(v.qty) - Number(l.system_qty) : null;
        return <tr key={l.id} className={l.counted_qty === null ? '' : 'bg-mint-50/30'}>
          <td className="px-3 py-2">{l.medicine_name}<div className="text-xs text-slate">{l.unit}</div></td>
          <td className="px-3 py-2" dir="ltr" style={{ textAlign: 'right' }}>{l.batch_no}<div className="text-xs text-slate">{fmtDate(l.exp_date)}</div></td>
          <td className="px-3 py-2 text-xs text-slate">{l.location_name}</td>
          {showSystem && <td className="px-3 py-2">{fmtQty(l.system_qty)}</td>}
          <td className="px-3 py-2">{editable ? <input className="md-input w-24 min-h-9" type="number" min="0" step="any" value={v.qty} aria-label="الكمية المعدودة"
            onChange={(e) => setVals({ ...vals, [l.id]: { ...v, qty: e.target.value } })} onBlur={() => save(l.id)} /> : fmtQty(l.counted_qty)}
            {saving === l.id && <Spinner />}</td>
          {showSystem && <td className={`px-3 py-2 font-medium ${variance ? (variance < 0 ? 'text-red-700' : 'text-amber-700') : 'text-slate'}`} dir="ltr" style={{ textAlign: 'right' }}>{variance === null ? '—' : (variance > 0 ? '+' : '') + fmtQty(variance)}</td>}
          <td className="px-3 py-2">{editable ? <input className="md-input min-h-9 min-w-40" value={v.reason} placeholder={variance ? 'مطلوب عند وجود فرق' : ''}
            onChange={(e) => setVals({ ...vals, [l.id]: { ...v, reason: e.target.value } })} onBlur={() => save(l.id)} /> : <span className="text-xs text-slate">{l.variance_reason}</span>}</td></tr>; })}
    </Table>
    {editable && <p className="text-xs text-slate">يُحفظ كل بند تلقائياً عند الانتقال للحقل التالي.</p>}
  </div>;
}
