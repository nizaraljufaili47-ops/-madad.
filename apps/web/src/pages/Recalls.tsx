import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, X } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, MedicinePicker, Modal, PageHeader, Pagination, Table, useApi, useToast, type MedOption } from '../components/ui';
import { Attachments, ConfirmDialog, Info, Section, StatusBadge, useAction } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, newKey, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty, today } from '../lib/format';
import { RECALL, RECALL_ACTION, RECALL_SEVERITY } from '../lib/labels';

export function RecallList() {
  const { can } = useAuth(); const nav = useNavigate();
  const [status, setStatus] = useState(''); const [search, setSearch] = useState(''); const [page, setPage] = useState(1); const [open, setOpen] = useState(false);
  const q = useApi<any>(['recalls', status, search, page], `/api/recalls${qs({ status, search, page, pageSize: 25 })}`);
  return <div>
    <PageHeader title="الأدوية المسحوبة والمسترجعة" subtitle="تسجيل إشعار السحب يوقف صرف الدفعات المطابقة في كل الفروع فوراً، ثم يُوثق الإجراء والكميات المسترجعة"
      actions={can('recalls.manage') && <button className="md-btn-primary" onClick={() => setOpen(true)}><Plus size={18} />تسجيل إشعار سحب</button>} />
    <div className="flex flex-wrap gap-2 mb-3"><select className="md-input w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة"><option value="">كل الحالات</option>{Object.entries(RECALL).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <input className="md-input flex-1 min-w-48" placeholder="ابحث برقم السحب أو الدواء أو رقم الإشعار" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الرقم', 'الدواء', 'التشغيلات', 'الخطورة', 'الإشعار', 'الحالة', 'المتبقي في المخزون', 'التاريخ']} empty={!q.data.items.length && <Empty title="لا توجد إشعارات سحب" />}>
        {q.data.items.map((r: any) => <tr key={r.id} className="hover:bg-sand/40 cursor-pointer" onClick={() => nav(`/recalls/${r.id}`)}>
          <td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{r.number}</td><td className="px-3 py-2.5">{r.name_ar}</td><td className="px-3 py-2.5 text-xs" dir="ltr" style={{ textAlign: 'right' }}>{r.batch_numbers.join(', ')}</td>
          <td className="px-3 py-2.5 text-xs">{RECALL_SEVERITY[r.severity]}</td><td className="px-3 py-2.5 text-xs text-slate">{r.notice_source} · {r.notice_ref}</td><td className="px-3 py-2.5"><StatusBadge map={RECALL} value={r.status} /></td>
          <td className={`px-3 py-2.5 ${Number(r.qty_remaining) > 0 ? 'text-red-700 font-medium' : ''}`}>{fmtQty(r.qty_remaining)}</td><td className="px-3 py-2.5 text-slate">{fmtDate(r.created_at)}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
    <NewRecall open={open} onClose={() => setOpen(false)} />
  </div>;
}

function NewRecall({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate(); const toast = useToast();
  const [med, setMed] = useState<MedOption | null>(null); const [batch, setBatch] = useState(''); const [batches, setBatches] = useState<string[]>([]);
  const [f, setF] = useState({ noticeRef: '', noticeSource: 'وزارة الصحة — المديرية العامة للصيدلة والرقابة الدوائية', noticeDate: today(), severity: 'class_2', instructions: '' });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [key] = useState(newKey());
  const addB = () => { const b = batch.trim(); if (b && !batches.includes(b)) setBatches([...batches, b]); setBatch(''); };
  const save = async () => { setErr(null); if (!med) return setErr('اختر الدواء'); const all = batch.trim() ? [...batches, batch.trim()] : batches; if (!all.length) return setErr('أدخل رقم تشغيلة واحداً على الأقل');
    setBusy(true); try { const r = await api<any>('/api/recalls', { method: 'POST', idempotencyKey: key, body: { medicineId: med.id, batchNumbers: all, ...f } });
      toast('ok', `سُجل ${r.number}: ${r.matchedBatches} دفعة مطابقة في ${r.branches} فرع أُوقف صرفها`); onClose(); nav(`/recalls/${r.id}`); } catch (e) { setErr(e instanceof ApiError ? e.message : 'تعذّر التسجيل'); } finally { setBusy(false); } };
  return <Modal open={open} onClose={onClose} title="تسجيل إشعار سحب دواء" wide>
    <div className="space-y-3">
      <Field label="الدواء" required><MedicinePicker value={med} onChange={setMed} /></Field>
      <Field label="أرقام التشغيلات المشمولة" required hint="اضغط Enter بعد كل رقم"><div className="flex flex-wrap gap-2 md-input py-1.5 items-center">{batches.map((b) => <span key={b} className="inline-flex items-center gap-1 rounded-full bg-ink-50 px-2 text-sm" dir="ltr">{b}<button onClick={() => setBatches(batches.filter((x) => x !== b))} aria-label={`حذف ${b}`}><X size={12} /></button></span>)}
        <input className="flex-1 min-w-32 outline-none" dir="ltr" value={batch} onChange={(e) => setBatch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addB(); } }} onBlur={addB} /></div></Field>
      <div className="grid sm:grid-cols-3 gap-3"><Field label="رقم الإشعار / التعميم" required><input className="md-input" value={f.noticeRef} onChange={(e) => setF({ ...f, noticeRef: e.target.value })} /></Field>
        <Field label="تاريخ الإشعار" required><input type="date" className="md-input" value={f.noticeDate} onChange={(e) => setF({ ...f, noticeDate: e.target.value })} /></Field>
        <Field label="فئة الخطورة"><select className="md-input" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>{Object.entries(RECALL_SEVERITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field></div>
      <Field label="جهة الإشعار" required><input className="md-input" value={f.noticeSource} onChange={(e) => setF({ ...f, noticeSource: e.target.value })} /></Field>
      <Field label="التعليمات"><textarea className="md-input min-h-20 py-2" value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="مثال: إيقاف الصرف وعزل الكمية وإعادتها للمورد خلال 7 أيام" /></Field>
      <FormError message={err} />
      <div className="flex justify-end gap-2"><button className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary" disabled={busy} onClick={save}>{busy ? 'جارٍ…' : 'تسجيل وإيقاف الصرف'}</button></div>
    </div></Modal>;
}

export function RecallDetail() {
  const { id } = useParams(); const q = useApi<any>(['recalls', id], `/api/recalls/${id}`);
  const act = useAction(`/api/recalls/${id}/actions`, [['recalls']], 'سُجل الإجراء');
  const close = useAction(`/api/recalls/${id}/close`, [['recalls']], 'أُغلق السحب');
  const [row, setRow] = useState<any>(null); const [f, setF] = useState({ action: 'returned_to_supplier', qtyFound: '', qtyReturned: '', notes: '' }); const [dlg, setDlg] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const r = q.data.recall;
  return <div className="space-y-4">
    <PageHeader title={`سحب ${r.number}: ${r.name_ar}`} subtitle={`${r.notice_source} · إشعار ${r.notice_ref} بتاريخ ${fmtDate(r.notice_date)}`} actions={<><StatusBadge map={RECALL} value={r.status} />
      {q.data.can.manage && <button className="md-btn-primary min-h-10 text-sm" onClick={() => setDlg(true)}>إغلاق السحب</button>}</>} />
    {q.data.pending > 0 && <div className="rounded-[12px] bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-800">ما زالت {q.data.pending} دفعة/موقع بها رصيد. الصرف موقوف عليها تلقائياً حتى توثيق الإجراء.</div>}
    <Section title="بيانات الإشعار"><Info items={[['الدواء', `${r.name_ar} (${r.code})`], ['التشغيلات', <span dir="ltr">{r.batch_numbers.join(', ')}</span>], ['الخطورة', RECALL_SEVERITY[r.severity]], ['سجّله', `${r.created_by_name} · ${fmtDateTime(r.created_at)}`], ['التعليمات', r.instructions], ['أُغلق', r.closed_at ? fmtDateTime(r.closed_at) : null]]} /></Section>
    <Section title="الكميات ومواقعها في الفروع"><Table head={['الفرع', 'الموقع', 'التشغيلة', 'الانتهاء', 'الرصيد الحالي', 'المستلم أصلاً', 'الحالة', '']} empty={!q.data.affected.length && <Empty title="لا توجد دفعات مطابقة في المخزون" hint="لم يُستلم أي من هذه التشغيلات في فروعك" />}>
      {q.data.affected.map((a: any) => <tr key={a.batch_id + a.location_id}><td className="px-3 py-2.5">{a.branch_name}</td><td className="px-3 py-2.5 text-slate">{a.location_name}</td><td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{a.batch_no}</td>
        <td className="px-3 py-2.5">{fmtDate(a.exp_date)}</td><td className={`px-3 py-2.5 ${Number(a.qty_on_hand) > 0 ? 'font-medium text-red-700' : 'text-mint-700'}`}>{fmtQty(a.qty_on_hand)}</td><td className="px-3 py-2.5 text-slate">{fmtQty(a.received)}</td>
        <td className="px-3 py-2.5">{a.status === 'recalled' ? <Badge tone="red">موقوف الصرف</Badge> : <Badge>{a.status}</Badge>}</td>
        <td className="px-3 py-2.5">{q.data.can.manage && <button className="md-btn-secondary min-h-9 text-sm" onClick={() => { setRow(a); setF({ action: Number(a.qty_on_hand) > 0 ? 'returned_to_supplier' : 'none_found', qtyFound: String(Number(a.qty_on_hand)), qtyReturned: String(Number(a.qty_on_hand)), notes: '' }); }}>توثيق إجراء</button>}</td></tr>)}</Table></Section>
    <div className="grid lg:grid-cols-2 gap-4">
      <Section title="الإجراءات الموثقة">{q.data.actions.length ? <ul className="divide-y divide-line text-sm">{q.data.actions.map((a: any) => <li key={a.id} className="py-2"><b>{RECALL_ACTION[a.action]}</b> — {a.branch_name} · التشغيلة {a.batch_no}: وُجد {fmtQty(a.qty_found)}، خرج {fmtQty(a.qty_returned)}
        <div className="text-xs text-slate">{a.performed_by_name} · {fmtDateTime(a.performed_at)}{a.notes ? ` · ${a.notes}` : ''}</div></li>)}</ul> : <p className="text-sm text-slate">لم يُوثق أي إجراء بعد.</p>}</Section>
      <Section title="المستندات"><Attachments ownerType="recall" ownerId={id!} canUpload={q.data.can.manage} labels={['إشعار السحب', 'إيصال الإعادة للمورد', 'محضر التسليم']} /></Section></div>
    <ConfirmDialog open={!!row} onClose={() => setRow(null)} title={`توثيق إجراء — ${row?.branch_name ?? ''} / ${row?.batch_no ?? ''}`} confirmLabel="حفظ الإجراء" text="الكمية التي خرجت من المخزون (أُعيدت أو سُلمت أو أُتلفت) تُخصم بحركة «إرجاع مسحوب»."
      onConfirm={() => act.mutateAsync({ batchId: row.batch_id, locationId: row.location_id, action: f.action, qtyFound: Number(f.qtyFound || 0), qtyReturned: ['quarantined', 'none_found'].includes(f.action) ? 0 : Number(f.qtyReturned || 0), notes: f.notes || null })}>
      <div className="space-y-3"><Field label="الإجراء"><select className="md-input" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>{Object.entries(RECALL_ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="الكمية الموجودة"><input className="md-input" inputMode="decimal" value={f.qtyFound} onChange={(e) => setF({ ...f, qtyFound: e.target.value })} /></Field>
          {!['quarantined', 'none_found'].includes(f.action) && <Field label="الكمية التي خرجت"><input className="md-input" inputMode="decimal" value={f.qtyReturned} onChange={(e) => setF({ ...f, qtyReturned: e.target.value })} /></Field>}</div>
        <Field label="ملاحظات"><input className="md-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div></ConfirmDialog>
    <ConfirmDialog open={dlg} onClose={() => setDlg(false)} title="إغلاق السحب" text={q.data.pending ? 'ما زالت كميات في المخزون؛ الإغلاق يتطلب ذكر السبب.' : 'تم توثيق كل الكميات.'} confirmLabel="إغلاق" comment={q.data.pending ? 'required' : 'optional'}
      onConfirm={(cm) => close.mutateAsync({ comment: cm || null, force: q.data.pending > 0 })} />
  </div>;
}
