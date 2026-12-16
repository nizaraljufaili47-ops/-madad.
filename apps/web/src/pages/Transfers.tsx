import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, Modal, PageHeader, Pagination, Table, Tabs, useApi, useBranches, useToast } from '../components/ui';
import { ConfirmDialog, Info, Section, StatusBadge, useAction } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, newKey, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty } from '../lib/format';
import { TRANSFER } from '../lib/labels';

export function TransferList() {
  const { can } = useAuth(); const nav = useNavigate(); const [sp] = useSearchParams();
  const [status, setStatus] = useState('open'); const [dir, setDir] = useState('all'); const [page, setPage] = useState(1);
  const [open, setOpen] = useState(!!sp.get('new'));
  const q = useApi<any>(['transfers', status, dir, page], `/api/transfers${qs({ status, direction: dir, page, pageSize: 25 })}`);
  return <div>
    <PageHeader title="التحويل بين الفروع" subtitle="طلب، موافقة، إرسال، واستلام مع توثيق الفروقات. الكميات تُحجز فور الطلب حتى لا تُصرف"
      actions={can('transfers.request') && <button className="md-btn-primary" onClick={() => setOpen(true)}><Plus size={18} />طلب تحويل</button>} />
    <Tabs value={status} onChange={(v) => { setStatus(v); setPage(1); }} items={[{ value: 'open', label: 'المفتوحة' }, { value: 'pending_approval', label: 'بانتظار الموافقة' }, { value: 'dispatched', label: 'في الطريق' }, { value: 'received', label: 'المستلمة' }, { value: '', label: 'الكل' }]} />
    <div className="flex gap-2 mb-3">{[['all', 'الكل'], ['out', 'صادر من فروعي'], ['in', 'وارد إلى فروعي']].map(([v, l]) => <button key={v} onClick={() => setDir(v)} className={`md-btn min-h-9 text-sm border ${dir === v ? 'bg-ink-800 text-white border-ink-800' : 'bg-white border-line'}`}>{l}</button>)}</div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الرقم', 'من', '', 'إلى', 'الحالة', 'الأصناف', 'الكمية', 'الطالب', 'التاريخ']} empty={!q.data.items.length && <Empty title="لا توجد تحويلات" />}>
        {q.data.items.map((t: any) => <tr key={t.id} className="hover:bg-sand/40 cursor-pointer" onClick={() => nav(`/transfers/${t.id}`)}>
          <td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{t.number}</td><td className="px-3 py-2.5">{t.from_name}</td><td><ArrowLeft size={16} className="text-slate" /></td><td className="px-3 py-2.5">{t.to_name}</td>
          <td className="px-3 py-2.5"><StatusBadge map={TRANSFER} value={t.status} /></td><td className="px-3 py-2.5">{t.lines}</td><td className="px-3 py-2.5">{fmtQty(t.qty)}</td>
          <td className="px-3 py-2.5 text-slate">{t.requested_by_name}</td><td className="px-3 py-2.5 text-slate">{fmtDate(t.created_at)}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
    <NewTransfer open={open} onClose={() => setOpen(false)} prefill={sp.get('new') ? { from: sp.get('from') ?? '', to: sp.get('to') ?? '', batchId: sp.get('batch') ?? '', locationId: sp.get('loc') ?? '', qty: sp.get('qty') ?? '' } : undefined} />
  </div>;
}

function NewTransfer({ open, onClose, prefill }: { open: boolean; onClose: () => void; prefill?: { from: string; to: string; batchId: string; locationId: string; qty: string } }) {
  const nav = useNavigate(); const toast = useToast();
  // كل فروع المؤسسة (المصدر قد يكون خارج نطاق المستخدم عند طلب دواء من فرع آخر)
  const all = useQuery({ queryKey: ['all-branches'], enabled: open, queryFn: () => api<any>('/api/transfers/branches').catch(() => api<any>('/api/org/branches')) });
  const mine = useBranches();
  const [from, setFrom] = useState(prefill?.from ?? ''); const [to, setTo] = useState(prefill?.to ?? ''); const [reason, setReason] = useState('');
  const [search, setSearch] = useState(''); const [lines, setLines] = useState<{ batchId: string; locationId: string; qty: string; info: any }[]>([]);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [key, setKey] = useState(newKey());
  useEffect(() => { if (open) { setKey(newKey()); setErr(null); if (prefill) { setFrom(prefill.from); setTo(prefill.to); } } }, [open]); // eslint-disable-line
  const stock = useApi<any>(['src-stock', from, search], open && from ? `/api/transfers/source-stock${qs({ branchId: from, search })}` : null);
  useEffect(() => { if (prefill?.batchId && stock.data && !lines.length) { const s = stock.data.items.find((x: any) => x.batch_id === prefill.batchId && x.location_id === prefill.locationId) ?? stock.data.items.find((x: any) => x.batch_id === prefill.batchId);
    if (s) setLines([{ batchId: s.batch_id, locationId: s.location_id, qty: String(Math.min(Number(prefill.qty || 0) || Number(s.available), Number(s.available))), info: s }]); } }, [stock.data]); // eslint-disable-line
  const branches = all.data?.items ?? mine.data?.items ?? [];
  const submit = async () => {
    setErr(null); if (!from || !to) return setErr('اختر الفرع المرسل والمستلم'); if (from === to) return setErr('لا يمكن التحويل إلى الفرع نفسه'); if (!lines.length) return setErr('أضف صنفاً واحداً على الأقل');
    for (const l of lines) if (!(Number(l.qty) > 0) || Number(l.qty) > Number(l.info.available)) return setErr(`كمية غير صحيحة لـ ${l.info.name_ar} (المتاح ${fmtQty(l.info.available)})`);
    setBusy(true);
    try { const r = await api<any>('/api/transfers', { method: 'POST', idempotencyKey: key, body: { fromBranchId: from, toBranchId: to, reason: reason || null, items: lines.map((l) => ({ batchId: l.batchId, locationId: l.locationId, qty: Number(l.qty) })) } });
      toast('ok', `أُنشئ طلب التحويل ${r.number}`); onClose(); nav(`/transfers/${r.id}`); } catch (e) { setErr(e instanceof ApiError ? e.message : 'تعذّر الإنشاء'); } finally { setBusy(false); }
  };
  return <Modal open={open} onClose={onClose} title="طلب تحويل بين الفروع" wide>
    <div className="space-y-4">
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="من الفرع (المرسل)" required><select className="md-input" value={from} onChange={(e) => { setFrom(e.target.value); setLines([]); }}><option value="">اختر</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
        <Field label="إلى الفرع (المستلم)" required><select className="md-input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">اختر</option>{branches.filter((b: any) => b.id !== from).map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field></div>
      {from && <div><input className="md-input mb-2" placeholder="ابحث عن دواء في الفرع المرسل" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="max-h-56 overflow-y-auto divide-y divide-line border border-line rounded-[12px]">{(stock.data?.items ?? []).map((s: any) => { const added = lines.some((l) => l.batchId === s.batch_id && l.locationId === s.location_id);
          return <div key={s.batch_id + s.location_id} className="px-3 py-2 flex items-center gap-2 text-sm"><div className="flex-1"><b className="font-medium">{s.name_ar}</b><div className="text-xs text-slate">التشغيلة {s.batch_no} · تنتهي {fmtDate(s.exp_date)} · {s.location_name}</div></div>
            <span className="text-xs text-slate">متاح {fmtQty(s.available)}</span><button className="md-btn-secondary min-h-8 px-3 text-xs" disabled={added} onClick={() => setLines([...lines, { batchId: s.batch_id, locationId: s.location_id, qty: '', info: s }])}>{added ? 'مضاف' : 'إضافة'}</button></div>; })}
          {stock.data && !stock.data.items.length && <p className="p-3 text-sm text-slate">لا يوجد مخزون متاح مطابق.</p>}</div></div>}
      {lines.length > 0 && <div className="space-y-2">{lines.map((l, i) => <div key={i} className="flex items-center gap-2 text-sm rounded-[12px] bg-sand/50 px-3 py-2">
        <div className="flex-1">{l.info.name_ar} <span className="text-xs text-slate">· {l.info.batch_no}</span></div>
        <input className="md-input w-28" inputMode="decimal" placeholder="الكمية" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} aria-label="الكمية" />
        <span className="text-xs text-slate w-20">من {fmtQty(l.info.available)}</span><button className="text-red-700 text-xs" onClick={() => setLines(lines.filter((_, j) => j !== i))}>حذف</button></div>)}</div>}
      <Field label="سبب التحويل"><input className="md-input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="مثال: نقص في الفرع المستلم / إعادة توزيع قبل الانتهاء" /></Field>
      <FormError message={err} />
      <div className="flex justify-end gap-2"><button className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary" disabled={busy} onClick={submit}>{busy ? 'جارٍ…' : 'إرسال الطلب'}</button></div>
    </div></Modal>;
}

export function TransferDetail() {
  const { id } = useParams();
  const q = useApi<any>(['transfers', id], `/api/transfers/${id}`);
  const act = useAction(`/api/transfers/${id}/action`, [['transfers']], 'تم تنفيذ الإجراء');
  const [dlg, setDlg] = useState(''); const [sent, setSent] = useState<Record<string, string>>({});
  const [rcv, setRcv] = useState<Record<string, { qty: string; loc: string; reason: string }>>({});
  const t = q.data?.transfer;
  const locs = useApi<any>(['locations', t?.to_branch_id], t && dlg === 'receive' ? `/api/org/locations?branchId=${t.to_branch_id}` : null);
  useEffect(() => { if (q.data) { setSent(Object.fromEntries(q.data.items.map((i: any) => [i.id, String(Number(i.qty_requested))])));
    setRcv(Object.fromEntries(q.data.items.map((i: any) => [i.id, { qty: String(Number(i.qty_sent ?? 0)), loc: '', reason: '' }]))); } }, [q.data]);
  useEffect(() => { if (locs.data && q.data) setRcv((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => { const it = q.data.items.find((i: any) => i.id === k); const cold = ['fridge', 'freezer'].includes(it?.storage_requirement);
    const l = locs.data.items.find((x: any) => (cold ? ['fridge', 'freezer'].includes(x.kind) : x.kind === 'shelf')); return [k, { ...v, loc: v.loc || l?.id || '' }]; }))); }, [locs.data]); // eslint-disable-line
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const c = q.data.can; const items = q.data.items;
  return <div className="space-y-4">
    <PageHeader title={`تحويل ${t.number}`} subtitle={`${t.from_name} ← ${t.to_name}`} actions={<><StatusBadge map={TRANSFER} value={t.status} />
      {c.approve && <><button className="md-btn-confirm min-h-10 text-sm" onClick={() => setDlg('approve')}>موافقة</button><button className="md-btn-secondary min-h-10 text-sm text-red-700" onClick={() => setDlg('reject')}>رفض</button></>}
      {c.dispatch && <button className="md-btn-primary min-h-10 text-sm" onClick={() => setDlg('dispatch')}>تسجيل الإرسال</button>}
      {c.receive && <button className="md-btn-confirm min-h-10 text-sm" onClick={() => setDlg('receive')}>تأكيد الاستلام</button>}
      {c.cancel && <button className="md-btn-secondary min-h-10 text-sm" onClick={() => setDlg('cancel')}>إلغاء</button>}</>} />
    {act.error && <FormError message={(act.error as Error).message} />}
    {t.rejection_reason && <div className="rounded-[12px] bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-800">{t.status === 'rejected' ? 'سبب الرفض' : 'ملاحظة'}: {t.rejection_reason}</div>}
    <Section title="البيانات"><Info items={[['الفرع المرسل', t.from_name], ['الفرع المستلم', t.to_name], ['السبب', t.reason], ['طلبه', `${t.requested_by_name} · ${fmtDateTime(t.created_at)}`],
      ['وافق عليه', t.approved_by_name ? `${t.approved_by_name} · ${fmtDateTime(t.approved_at)}` : null], ['أرسله', t.dispatched_by_name ? `${t.dispatched_by_name} · ${fmtDateTime(t.dispatched_at)}` : null],
      ['استلمه', t.received_by_name ? `${t.received_by_name}${t.received_at ? ' · ' + fmtDateTime(t.received_at) : ''}` : null], ['الحالة', TRANSFER[t.status]?.[0]]]} /></Section>
    <Section title="الأصناف"><Table head={['الدواء', 'التشغيلة', 'الانتهاء', 'من موقع', 'المطلوب', 'المرسل', 'المستلم', 'إلى موقع', 'سبب الفرق']}>
      {items.map((i: any) => <tr key={i.id}><td className="px-3 py-2.5 font-medium">{i.name_ar}</td><td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{i.batch_no}</td><td className="px-3 py-2.5">{fmtDate(i.exp_date)}</td>
        <td className="px-3 py-2.5 text-slate">{i.from_location}</td><td className="px-3 py-2.5">{fmtQty(i.qty_requested)}</td><td className="px-3 py-2.5">{i.qty_sent === null ? '—' : fmtQty(i.qty_sent)}</td>
        <td className="px-3 py-2.5">{i.qty_received === null ? '—' : <Badge tone={Number(i.qty_received) === Number(i.qty_sent) ? 'mint' : 'amber'}>{fmtQty(i.qty_received)}</Badge>}</td>
        <td className="px-3 py-2.5 text-slate">{i.to_location ?? '—'}</td><td className="px-3 py-2.5 text-slate">{i.variance_reason ?? '—'}</td></tr>)}</Table></Section>
    <ConfirmDialog open={dlg === 'approve'} onClose={() => setDlg('')} title="الموافقة على التحويل" confirmLabel="موافقة" tone="confirm" comment="optional" onConfirm={(cm) => act.mutateAsync({ action: 'approve', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'reject'} onClose={() => setDlg('')} title="رفض التحويل" text="سيُفك حجز الكميات." confirmLabel="رفض" tone="danger" comment="required" onConfirm={(cm) => act.mutateAsync({ action: 'reject', comment: cm })} />
    <ConfirmDialog open={dlg === 'cancel'} onClose={() => setDlg('')} title="إلغاء التحويل" text="سيُفك حجز الكميات." confirmLabel="إلغاء التحويل" tone="danger" comment="optional" onConfirm={(cm) => act.mutateAsync({ action: 'cancel', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'dispatch'} onClose={() => setDlg('')} title="تسجيل الإرسال" text="تُخصم الكميات المرسلة من الفرع المرسل الآن، ويُفك حجز ما لم يُرسل." confirmLabel="تأكيد الإرسال" onConfirm={() => act.mutateAsync({ action: 'dispatch', lines: items.map((i: any) => ({ itemId: i.id, qtySent: Number(sent[i.id] || 0) })) })}>
      <div className="space-y-2">{items.map((i: any) => <div key={i.id} className="flex items-center gap-2 text-sm"><span className="flex-1">{i.name_ar} · {i.batch_no}</span>
        <input className="md-input w-28" inputMode="decimal" value={sent[i.id] ?? ''} onChange={(e) => setSent({ ...sent, [i.id]: e.target.value })} aria-label="الكمية المرسلة" /><span className="text-xs text-slate">من {fmtQty(i.qty_requested)}</span></div>)}</div></ConfirmDialog>
    <ConfirmDialog open={dlg === 'receive'} onClose={() => setDlg('')} title="تأكيد الاستلام" text="أدخل الكمية المستلمة فعلياً وموقع التخزين. أي فرق عن المرسل يحتاج سبباً." confirmLabel="تأكيد الاستلام" tone="confirm"
      onConfirm={() => act.mutateAsync({ action: 'receive', lines: items.filter((i: any) => i.qty_received === null && Number(i.qty_sent) > 0).map((i: any) => ({ itemId: i.id, qtyReceived: Number(rcv[i.id]?.qty || 0), toLocationId: rcv[i.id]?.loc, varianceReason: rcv[i.id]?.reason || null })) })}>
      <div className="space-y-3">{items.filter((i: any) => i.qty_received === null && Number(i.qty_sent) > 0).map((i: any) => <div key={i.id} className="rounded-[12px] border border-line p-3 text-sm">
        <div className="font-medium mb-2">{i.name_ar} · {i.batch_no} <span className="text-slate font-normal">(أُرسل {fmtQty(i.qty_sent)})</span></div>
        <div className="grid grid-cols-2 gap-2"><input className="md-input" inputMode="decimal" value={rcv[i.id]?.qty ?? ''} onChange={(e) => setRcv({ ...rcv, [i.id]: { ...rcv[i.id], qty: e.target.value } })} aria-label="المستلم" />
          <select className="md-input" value={rcv[i.id]?.loc ?? ''} onChange={(e) => setRcv({ ...rcv, [i.id]: { ...rcv[i.id], loc: e.target.value } })} aria-label="موقع التخزين">{(locs.data?.items ?? []).filter((l: any) => l.kind !== 'quarantine_area').map((l: any) => <option key={l.id} value={l.id}>{l.name_ar}</option>)}</select></div>
        {Number(rcv[i.id]?.qty) !== Number(i.qty_sent) && <input className="md-input mt-2" placeholder="سبب الفرق (تلف، نقص...)" value={rcv[i.id]?.reason ?? ''} onChange={(e) => setRcv({ ...rcv, [i.id]: { ...rcv[i.id], reason: e.target.value } })} />}</div>)}</div></ConfirmDialog>
  </div>;
}
