import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Plus, Send } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, Field, FormError, Modal, PageHeader, Pagination, Table, useApi, useBranches, useToast } from '../components/ui';
import { Info, Section, StatusBadge } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty, MOVE_LABEL } from '../lib/format';
import { ITEM_KIND, PRIORITY, SHIFT } from '../lib/labels';

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const REF_LINK: Record<string, string> = { medicine: '/inventory/', disposal_report: '/disposal/', transfer: '/transfers/', purchase_order: '/procurement/', stock_count: '/movements/counts/', temperature_excursion: '/storage?' };

export function ShiftList() {
  const nav = useNavigate(); const [branch, setBranch] = useState(''); const [mine, setMine] = useState(false); const [page, setPage] = useState(1); const [open, setOpen] = useState(false);
  const q = useApi<any>(['shifts', branch, mine, page], `/api/shifts${qs({ branchId: branch, mine: mine || undefined, page, pageSize: 25 })}`);
  return <div>
    <PageHeader title="تسليم المناوبات" subtitle="لقطة تلقائية لحالة الفرع + ملاحظات ومهام المسلِّم، مع تأكيد الاطلاع والاستلام والتعليق" actions={<button className="md-btn-primary" onClick={() => setOpen(true)}><Plus size={18} />تسليم مناوبة</button>} />
    <div className="flex flex-wrap gap-2 mb-3 items-center"><BranchSelect value={branch} onChange={setBranch} /><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={mine} onChange={(e) => setMine(e.target.checked)} />التي أنا طرف فيها</label></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['المناوبة', 'الفرع', 'المسلِّم', 'المستلم', 'الحالة', 'بنود مفتوحة', 'النهاية']} empty={!q.data.items.length && <Empty title="لا يوجد تسليم مناوبات" />}>
        {q.data.items.map((h: any) => <tr key={h.id} className="hover:bg-sand/40 cursor-pointer" onClick={() => nav(`/shifts/${h.id}`)}><td className="px-3 py-2.5 font-medium">{h.shift_label}</td><td className="px-3 py-2.5 text-slate">{h.branch_name}</td>
          <td className="px-3 py-2.5">{h.handed_by_name}</td><td className="px-3 py-2.5">{h.received_by_name ?? '—'}</td><td className="px-3 py-2.5"><StatusBadge map={SHIFT} value={h.status} /></td><td className="px-3 py-2.5">{h.open_items}</td><td className="px-3 py-2.5 text-slate whitespace-nowrap">{fmtDateTime(h.shift_end)}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
    <NewShift open={open} onClose={() => setOpen(false)} />
  </div>;
}

function NewShift({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate(); const toast = useToast(); const { data: br } = useBranches();
  const [f, setF] = useState({ branchId: '', shiftLabel: 'صباحية', start: local(new Date(Date.now() - 8 * 3600_000)), end: local(new Date()), receivedBy: '', summary: '' });
  const col = useApi<any>(['colleagues', f.branchId], open && f.branchId ? `/api/shifts/colleagues?branchId=${f.branchId}` : null);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!f.branchId && br?.items.length) setF((x) => ({ ...x, branchId: br.items[0].id })); }, [br, f.branchId]);
  const save = async () => { setErr(null); setBusy(true);
    try { const r = await api<any>('/api/shifts', { method: 'POST', body: { branchId: f.branchId, shiftLabel: f.shiftLabel, shiftStart: new Date(f.start).toISOString(), shiftEnd: new Date(f.end).toISOString(), receivedBy: f.receivedBy || null, summary: f.summary || null } });
      toast('ok', `أُنشئ التسليم مع ${r.autoItems} بنداً تلقائياً`); onClose(); nav(`/shifts/${r.id}`); } catch (e) { setErr(e instanceof ApiError ? e.message : 'تعذّر الإنشاء'); } finally { setBusy(false); } };
  return <Modal open={open} onClose={onClose} title="تسليم مناوبة">
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3"><Field label="الفرع" required><select className="md-input" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value, receivedBy: '' })}>{(br?.items ?? []).map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
        <Field label="المناوبة" required><select className="md-input" value={f.shiftLabel} onChange={(e) => setF({ ...f, shiftLabel: e.target.value })}>{['صباحية', 'مسائية', 'ليلية', 'نهاية الأسبوع'].map((x) => <option key={x}>{x}</option>)}</select></Field>
        <Field label="البداية" required><input type="datetime-local" className="md-input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label="النهاية" required><input type="datetime-local" className="md-input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field></div>
      <Field label="الزميل المستلم" hint="يمكن تحديده لاحقاً قبل الإرسال"><select className="md-input" value={f.receivedBy} onChange={(e) => setF({ ...f, receivedBy: e.target.value })}><option value="">—</option>{(col.data?.items ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.full_name_ar} · {u.role_name}</option>)}</select></Field>
      <Field label="ملخص المناوبة"><textarea className="md-input min-h-20 py-2" value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} maxLength={2000} /></Field>
      <p className="text-xs text-slate">سيُضاف تلقائياً: النواقص، الانحرافات الحرارية، التقارير والتحويلات والطلبات والجرد المفتوحة، وملخص الحركات خلال المناوبة.</p>
      <FormError message={err} /><div className="flex justify-end gap-2"><button className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary" disabled={busy} onClick={save}>إنشاء</button></div></div></Modal>;
}

export function ShiftDetail() {
  const { id } = useParams(); const qc = useQueryClient(); const toast = useToast();
  const q = useApi<any>(['shifts', id], `/api/shifts/${id}`);
  const call = useMutation({ mutationFn: ({ path, method = 'POST', body }: any) => api(`/api/shifts/${id}${path}`, { method, body }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['shifts'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); }, onError: (e) => toast('err', (e as Error).message) });
  const [comment, setComment] = useState(''); const [item, setItem] = useState({ title: '', priority: 'normal', details: '' });
  const col = useApi<any>(['colleagues', q.data?.handover.branch_id], q.data?.can.edit ? `/api/shifts/colleagues?branchId=${q.data.handover.branch_id}` : null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const h = q.data.handover; const c = q.data.can; const s = h.auto_snapshot ?? {};
  return <div className="space-y-4">
    <PageHeader title={`مناوبة ${h.shift_label} — ${h.branch_name}`} subtitle={`${fmtDateTime(h.shift_start)} ← ${fmtDateTime(h.shift_end)}`} actions={<><StatusBadge map={SHIFT} value={h.status} />
      {c.submit && <button className="md-btn-primary min-h-10 text-sm" onClick={() => call.mutate({ path: '/action', body: { action: 'submit' } })}><Send size={16} className="-scale-x-100" />إرسال للمستلم</button>}
      {c.acknowledge && <button className="md-btn-secondary min-h-10 text-sm" onClick={() => call.mutate({ path: '/action', body: { action: 'acknowledge' } })}>تأكيد الاطلاع</button>}
      {c.accept && <button className="md-btn-confirm min-h-10 text-sm" onClick={() => call.mutate({ path: '/action', body: { action: 'accept' } })}>استلام المناوبة</button>}</>} />
    <Section title="البيانات"><Info items={[['المسلِّم', h.handed_by_name], ['المستلم', c.edit ? <select className="md-input min-h-9 text-sm" value={h.received_by ?? ''} onChange={(e) => call.mutate({ path: '', method: 'PATCH', body: { summary: h.summary, receivedBy: e.target.value || null } })}>
      <option value="">اختر</option>{(col.data?.items ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.full_name_ar}</option>)}</select> : h.received_by_name], ['أُرسل', h.submitted_at ? fmtDateTime(h.submitted_at) : null], ['اطّلع', h.acknowledged_at ? fmtDateTime(h.acknowledged_at) : null], ['استُلم', h.accepted_at ? fmtDateTime(h.accepted_at) : null], ['الملخص', h.summary]]} /></Section>
    <div className="grid lg:grid-cols-[1.3fr_1fr] gap-4">
      <Section title={`البنود (${q.data.items.length})`}>
        <ul className="divide-y divide-line">{q.data.items.map((i: any) => <li key={i.id} className="py-2.5 flex items-start gap-3">
          <select className="md-input w-auto min-h-9 text-sm" value={i.status} disabled={!c.updateItems} onChange={(e) => call.mutate({ path: `/items/${i.id}`, method: 'PATCH', body: { status: e.target.value } })} aria-label="حالة البند">
            <option value="open">مفتوح</option><option value="in_progress">جارٍ</option><option value="done">منجز</option></select>
          <div className="flex-1 min-w-0"><div className={`font-medium ${i.status === 'done' ? 'line-through text-slate' : ''}`}>{i.ref_type && REF_LINK[i.ref_type] ? <Link to={i.ref_type === 'temperature_excursion' ? '/storage' : REF_LINK[i.ref_type] + i.ref_id} className="hover:underline">{i.title}</Link> : i.title}</div>
            <div className="text-xs text-slate">{ITEM_KIND[i.kind]}{i.details ? ` · ${i.details}` : ''}{i.updated_by_name ? ` · ${i.updated_by_name}` : ''}</div></div>
          <StatusBadge map={PRIORITY} value={i.priority} /></li>)}</ul>
        {c.updateItems && h.status !== 'accepted' && <form className="grid sm:grid-cols-[1fr_120px_auto] gap-2 mt-3" onSubmit={(e) => { e.preventDefault(); if (item.title.trim().length < 2) return; call.mutate({ path: '/items', body: { title: item.title, priority: item.priority, details: item.details || null, kind: 'task' } }); setItem({ title: '', priority: 'normal', details: '' }); }}>
          <input className="md-input" placeholder="أضف مهمة أو ملاحظة للمستلم" value={item.title} onChange={(e) => setItem({ ...item, title: e.target.value })} />
          <select className="md-input" value={item.priority} onChange={(e) => setItem({ ...item, priority: e.target.value })} aria-label="الأولوية">{Object.entries(PRIORITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select><button className="md-btn-secondary">إضافة</button></form>}
      </Section>
      <Section title="لقطة الفرع عند التسليم">
        <div className="space-y-3 text-sm">
          <div><div className="text-xs text-slate mb-1">الحركات خلال المناوبة</div>{(s.activity ?? []).length ? <div className="flex flex-wrap gap-2">{s.activity.map((a: any) => <Badge key={a.movement_type} tone="ink">{MOVE_LABEL[a.movement_type] ?? a.movement_type}: {a.n} عملية ({fmtQty(a.qty)})</Badge>)}</div> : <span className="text-slate">لا حركات</span>}</div>
          <div><div className="text-xs text-slate mb-1">ينتهي خلال 14 يوماً</div>{(s.expiring ?? []).length ? <ul className="space-y-0.5">{s.expiring.map((e: any, i: number) => <li key={i}>{e.name_ar} · {e.batch_no} · {fmtDate(e.exp_date)} ({fmtQty(e.qty)})</li>)}</ul> : <span className="text-slate">لا شيء</span>}</div>
          <p className="text-xs text-slate">التُقطت {fmtDateTime(s.taken_at)}</p></div>
      </Section></div>
    <Section title="التعليقات">
      {q.data.comments.length ? <ul className="space-y-2 mb-3">{q.data.comments.map((x: any) => <li key={x.id} className="rounded-[12px] bg-sand/50 px-3 py-2 text-sm"><b>{x.author_name}</b> <span className="text-xs text-slate">{fmtDateTime(x.created_at)}</span><p>{x.body}</p></li>)}</ul> : <p className="text-sm text-slate mb-3">لا تعليقات.</p>}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!comment.trim()) return; call.mutate({ path: '/comments', body: { body: comment } }); setComment(''); }}><input className="md-input flex-1" placeholder="اكتب تعليقاً" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} /><button className="md-btn-secondary">إرسال</button></form>
    </Section>
  </div>;
}
