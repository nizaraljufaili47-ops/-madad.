import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FilePlus2, Printer, Send, Download, Search } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, Field, FormError, Modal, PageHeader, Pagination, Table, Tabs, expiryTone, useApi, useBranches, useToast } from '../components/ui';
import { Attachments, ConfirmDialog, Info, Section, StatusBadge, Timeline, useAction } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { Logo } from '../components/Logo';
import { api, ApiError, download, newKey, qs } from '../lib/api';
import { daysLabel, fmtDate, fmtDateTime, fmtOMR, fmtQty, today } from '../lib/format';
import { DISPOSAL, DISPOSAL_ACTION, DISPOSAL_REASON } from '../lib/labels';

const TABS = [{ value: 'open', label: 'المفتوحة' }, { value: 'draft', label: 'مسودات' }, { value: 'returned', label: 'معادة' }, { value: 'submitted', label: 'بانتظار المراجعة' },
  { value: 'under_review', label: 'قيد المراجعة' }, { value: 'approved', label: 'معتمدة' }, { value: 'awaiting_pickup', label: 'بانتظار الاستلام' }, { value: 'completed', label: 'الأرشيف' }, { value: '', label: 'الكل' }];

export function DisposalList() {
  const { can } = useAuth(); const nav = useNavigate(); const toast = useToast();
  const [sp, setSp] = useSearchParams(); const status = sp.get('status') ?? 'open';
  const [branch, setBranch] = useState(''); const [search, setSearch] = useState(''); const [deb, setDeb] = useState(''); const [page, setPage] = useState(1);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  useEffect(() => { const t = setTimeout(() => { setDeb(search); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  const q = useApi<any>(['disposal', status, branch, deb, page, from, to], `/api/disposal${qs({ status, branchId: branch, search: deb, page, pageSize: 25, from, to })}`);
  const counts = Object.fromEntries((q.data?.counts ?? []).map((c: any) => [c.status, c.n]));
  return <div>
    <PageHeader title="تقارير التخلص" subtitle="إعداد التقرير ومراجعته واعتماده وإحالته واستلامه وأرشفته. لا يُخصم المخزون إلا عند الاستلام الفعلي"
      actions={<>{can('reports.view') && <button className="md-btn-secondary" onClick={() => download(`/api/reports/center/disposed${qs({ format: 'xlsx' })}`).catch((e) => toast('err', e.message))}><Download size={16} />المتخلص منه (Excel)</button>}
        {can('disposal.create') && <button className="md-btn-primary" onClick={() => nav('/disposal/new')}><FilePlus2 size={18} />تقرير جديد</button>}</>} />
    <Tabs value={status} onChange={(v) => { setSp(v === 'open' ? {} : { status: v }); setPage(1); }} items={TABS.map((t) => ({ value: t.value, label: <>{t.label}{counts[t.value] ? <span className="mr-1 text-xs text-slate">({counts[t.value]})</span> : null}</> }))} />
    <div className="flex flex-wrap gap-2 mb-4">
      <div className="relative flex-1 min-w-52"><Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate" /><input className="md-input pr-9" placeholder="ابحث برقم التقرير أو اسم الدواء أو التشغيلة" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <input type="date" className="md-input w-auto" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="من تاريخ" />
      <input type="date" className="md-input w-auto" value={to} onChange={(e) => setTo(e.target.value)} aria-label="إلى تاريخ" />
      <BranchSelect value={branch} onChange={(v) => { setBranch(v); setPage(1); }} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : <>
      <Table head={['الرقم', 'الحالة', 'الفرع', 'المعد', 'البنود', 'القيمة', 'التاريخ', 'آخر تحديث']} empty={!q.data.items.length && <Empty title="لا توجد تقارير" hint={can('disposal.create') ? 'أنشئ تقريراً جديداً للأدوية المنتهية أو التالفة' : undefined} />}>
        {q.data.items.map((r: any) => <tr key={r.id} className="hover:bg-sand/40 cursor-pointer" onClick={() => nav(`/disposal/${r.id}`)}>
          <td className="px-3 py-2.5 font-medium"><Link to={`/disposal/${r.id}`} className="hover:underline" dir="ltr">{r.number}</Link></td>
          <td className="px-3 py-2.5"><StatusBadge map={DISPOSAL} value={r.status} /></td>
          <td className="px-3 py-2.5 text-slate">{r.branch_name}</td><td className="px-3 py-2.5 text-slate">{r.prepared_by_name}</td>
          <td className="px-3 py-2.5">{r.items}</td><td className="px-3 py-2.5 whitespace-nowrap">{fmtOMR(r.value)}</td>
          <td className="px-3 py-2.5 text-slate">{fmtDate(r.prepared_at)}</td><td className="px-3 py-2.5 text-slate whitespace-nowrap">{fmtDateTime(r.updated_at)}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
  </div>;
}

type Line = { batchId: string; locationId: string; qty: string; reason: string; reasonNote: string; info: any };
// إنشاء أو تعديل تقرير: اختيار الدفعات من المخزون تملأ البيانات تلقائياً
export function DisposalEditor() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast();
  const existing = useApi<any>(['disposal', id], id ? `/api/disposal/${id}` : null);
  const { data: br } = useBranches();
  const [branch, setBranch] = useState(''); const [search, setSearch] = useState(''); const [deb, setDeb] = useState('');
  const [lines, setLines] = useState<Line[]>([]); const [notes, setNotes] = useState(''); const [summary, setSummary] = useState('');
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [key] = useState(newKey());
  useEffect(() => { if (!branch && br?.items.length && !id) setBranch(br.items[0].id); }, [br, branch, id]);
  useEffect(() => { const t = setTimeout(() => setDeb(search), 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { const d = existing.data; if (!d) return; setBranch(d.report.branch_id); setNotes(d.report.notes ?? ''); setSummary(d.report.reason_summary ?? '');
    setLines(d.items.map((i: any) => ({ batchId: i.batch_id, locationId: i.location_id, qty: String(Number(i.qty)), reason: i.reason, reasonNote: i.reason_note ?? '', info: { name_ar: i.medicine_name, batch_no: i.batch_no, exp_date: i.exp_date, unit: i.unit, qty_on_hand: null } }))); }, [existing.data]);
  const cand = useApi<any>(['disp-cand', branch, deb], branch ? `/api/disposal/candidates${qs({ branchId: branch, search: deb })}` : null);
  const add = (c: any) => { if (lines.some((l) => l.batchId === c.batch_id && l.locationId === c.location_id)) return;
    const reason = c.days_left < 0 ? 'expired' : c.status === 'recalled' ? 'recalled' : c.status === 'quarantined' ? 'temperature_excursion' : 'damaged';
    setLines([...lines, { batchId: c.batch_id, locationId: c.location_id, qty: String(Number(c.qty_on_hand) - Number(c.in_open_reports)), reason, reasonNote: '', info: c }]); };
  const upd = (i: number, k: keyof Line, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const total = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.info.unit_cost ?? 0), 0);
  const save = async (submit: boolean) => {
    setErr(null);
    if (!lines.length) { setErr('أضف دواءً واحداً على الأقل من قائمة الدفعات'); return; }
    for (const l of lines) { if (!(Number(l.qty) > 0)) { setErr(`أدخل كمية صحيحة لـ ${l.info.name_ar}`); return; } if (l.info.qty_on_hand !== null && Number(l.qty) > Number(l.info.qty_on_hand)) { setErr(`الكمية أكبر من رصيد التشغيلة ${l.info.batch_no}`); return; } }
    const items = lines.map((l) => ({ batchId: l.batchId, locationId: l.locationId, qty: Number(l.qty), reason: l.reason, reasonNote: l.reasonNote || null }));
    setBusy(true);
    try {
      if (id) {
        await api(`/api/disposal/${id}`, { method: 'PUT', body: { notes: notes || null, reasonSummary: summary || null, items, rowVersion: existing.data.report.row_version } });
        if (submit) await api(`/api/disposal/${id}/action`, { method: 'POST', body: { action: 'submit' }, idempotencyKey: newKey() });
        toast('ok', submit ? 'أُرسل التقرير للمراجعة' : 'حُفظت التعديلات'); nav(`/disposal/${id}`);
      } else {
        const r = await api<{ id: string; number: string }>('/api/disposal', { method: 'POST', idempotencyKey: key, body: { branchId: branch, notes: notes || null, reasonSummary: summary || null, items, submit } });
        toast('ok', submit ? `أُنشئ التقرير ${r.number} وأُرسل للمراجعة` : `حُفظ التقرير ${r.number} كمسودة`); nav(`/disposal/${r.id}`);
      }
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'تعذّر الحفظ'); } finally { setBusy(false); }
  };
  if (id && existing.isLoading) return <Loading />;
  return <div className="space-y-4">
    <PageHeader title={id ? `تعديل التقرير ${existing.data?.report.number ?? ''}` : 'تقرير تخلص جديد'} subtitle="اختر الدفعات من المخزون؛ تُملأ بيانات الدواء والتشغيلة والصلاحية تلقائياً. لا يُخصم المخزون الآن" />
    <div className="grid xl:grid-cols-[1fr_1.15fr] gap-4">
      <Section title="الدفعات المرشحة" actions={!id && <BranchSelect value={branch} onChange={(v) => { setBranch(v); setLines([]); }} allowAll={false} />}>
        <input className="md-input mb-3" placeholder="المنتهية والمعزولة تظهر تلقائياً؛ ابحث عن غيرها بالاسم أو التشغيلة" value={search} onChange={(e) => setSearch(e.target.value)} />
        {cand.isLoading ? <Loading /> : <div className="max-h-[480px] overflow-y-auto divide-y divide-line">
          {(cand.data?.items ?? []).map((c: any) => { const added = lines.some((l) => l.batchId === c.batch_id && l.locationId === c.location_id); const free = Number(c.qty_on_hand) - Number(c.in_open_reports);
            return <div key={c.batch_id + c.location_id} className="py-2.5 flex items-center gap-3">
              <div className="flex-1 min-w-0"><div className="font-medium truncate">{c.name_ar}</div>
                <div className="text-xs text-slate">التشغيلة <span dir="ltr">{c.batch_no}</span> · {c.location_name} · الرصيد {fmtQty(c.qty_on_hand)} {c.unit}{Number(c.in_open_reports) > 0 && ` · ${fmtQty(c.in_open_reports)} في تقارير مفتوحة`}</div></div>
              <Badge tone={expiryTone(c.days_left)}>{daysLabel(c.days_left)}</Badge>{c.status !== 'active' && <Badge tone="red">{c.status === 'recalled' ? 'مسحوبة' : 'معزولة'}</Badge>}
              <button type="button" className="md-btn-secondary min-h-9 px-3 text-sm" disabled={added || free <= 0} onClick={() => add(c)}>{added ? 'مضاف' : 'إضافة'}</button></div>; })}
          {!cand.data?.items?.length && <Empty title="لا توجد دفعات منتهية أو معزولة" hint="ابحث باسم الدواء لإضافة دفعة تالفة" />}</div>}
      </Section>
      <Section title={`بنود التقرير (${lines.length})`} actions={<span className="text-sm text-slate">القيمة التقديرية {fmtOMR(total)}</span>}>
        {!lines.length ? <Empty title="لم تُضف أدوية بعد" /> : <div className="space-y-3">{lines.map((l, i) => <div key={l.batchId + l.locationId} className="rounded-[12px] border border-line p-3">
          <div className="flex justify-between gap-2"><div><div className="font-medium">{l.info.name_ar}</div><div className="text-xs text-slate">التشغيلة <span dir="ltr">{l.info.batch_no}</span> · تنتهي {fmtDate(l.info.exp_date)}{l.info.qty_on_hand !== null && ` · الرصيد ${fmtQty(l.info.qty_on_hand)}`}</div></div>
            <button type="button" className="text-sm text-red-700 hover:underline" onClick={() => setLines(lines.filter((_, j) => j !== i))}>حذف</button></div>
          <div className="grid grid-cols-2 sm:grid-cols-[100px_1fr_1.3fr] gap-2 mt-2">
            <input className="md-input" inputMode="decimal" value={l.qty} onChange={(e) => upd(i, 'qty', e.target.value)} aria-label="الكمية" />
            <select className="md-input" value={l.reason} onChange={(e) => upd(i, 'reason', e.target.value)} aria-label="السبب">{Object.entries(DISPOSAL_REASON).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input className="md-input col-span-2 sm:col-span-1" placeholder="ملاحظة (اختياري)" value={l.reasonNote} onChange={(e) => upd(i, 'reasonNote', e.target.value)} maxLength={300} /></div></div>)}</div>}
        <div className="grid sm:grid-cols-2 gap-3 mt-4">
          <Field label="ملخص السبب"><input className="md-input" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={300} placeholder="مثال: أدوية منتهية للربع الرابع" /></Field>
          <Field label="ملاحظات"><input className="md-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field></div>
        <div className="mt-4 space-y-3"><FormError message={err} />
          <div className="flex flex-wrap gap-2 justify-end"><button className="md-btn-secondary" onClick={() => nav(-1)}>إلغاء</button>
            <button className="md-btn-secondary" disabled={busy} onClick={() => save(false)}>حفظ كمسودة</button>
            <button className="md-btn-primary" disabled={busy} onClick={() => save(true)}><Send size={16} className="-scale-x-100" />حفظ وإرسال للمراجعة</button></div></div>
      </Section>
    </div>
  </div>;
}

export function DisposalDetail() {
  const { id } = useParams(); const nav = useNavigate(); const { user } = useAuth();
  const q = useApi<any>(['disposal', id], `/api/disposal/${id}`);
  const act = useAction(`/api/disposal/${id}/action`, [['disposal']]);
  const [dlg, setDlg] = useState<string>(''); const [referTo, setReferTo] = useState('وحدة إدارة النفايات الطبية'); const [pickup, setPickup] = useState(`${today(1)}T09:00`);
  const [rcv, setRcv] = useState<{ org: string; name: string; doc: string; lines: Record<string, string> }>({ org: '', name: '', doc: '', lines: {} });
  const d = q.data;
  useEffect(() => { if (d) setRcv((r) => ({ ...r, lines: Object.fromEntries(d.items.map((i: any) => [i.id, String(Number(i.qty) - Number(i.qty_received))])) })); }, [d?.items?.length]); // eslint-disable-line
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const r = d.report; const c = d.can;
  const run = (body: any) => act.mutateAsync(body);
  const total = d.items.reduce((s: number, i: any) => s + Number(i.qty) * Number(i.unit_cost ?? 0), 0);
  const step = d.steps.find((s: any) => s.status_on_enter === r.status);
  const reqDocs = d.steps.flatMap((s: any) => s.required_documents ?? []);
  const btn = 'min-h-10 text-sm';
  return <div className="space-y-4">
    <div className="print-only mb-4"><div className="flex items-center justify-between border-b-2 border-ink-800 pb-3"><Logo className="h-12" />
      <div className="text-left text-sm"><div className="font-display font-semibold text-base">{r.institution_name}</div><div>{r.branch_name}{r.department_name ? ` — ${r.department_name}` : ''}</div></div></div>
      <h2 className="font-display text-xl font-semibold text-center mt-4">تقرير التخلص من أدوية غير صالحة للاستخدام</h2></div>
    <PageHeader title={`تقرير التخلص ${r.number}`} subtitle={`${r.branch_name} · أعدّه ${r.prepared_by_name} في ${fmtDate(r.prepared_at)}`}
      actions={<div className="no-print flex flex-wrap gap-2"><StatusBadge map={DISPOSAL} value={r.status} />
        <button className={`md-btn-secondary ${btn}`} onClick={() => window.print()}><Printer size={16} />طباعة / PDF</button>
        {c.edit && <button className={`md-btn-secondary ${btn}`} onClick={() => nav(`/disposal/${id}/edit`)}>تعديل</button>}
        {c.edit && <button className={`md-btn-primary ${btn}`} onClick={() => setDlg('submit')}>إرسال للمراجعة</button>}
        {r.status === 'submitted' && c.review && <button className={`md-btn-primary ${btn}`} onClick={() => run({ action: 'start_review' })}>بدء المراجعة</button>}
        {r.status === 'under_review' && c.approve && r.prepared_by !== user!.id && <button className={`md-btn-confirm ${btn}`} onClick={() => setDlg('approve')}>اعتماد</button>}
        {['submitted', 'under_review'].includes(r.status) && (c.review || c.approve) && <><button className={`md-btn-secondary ${btn}`} onClick={() => setDlg('return')}>إعادة للتعديل</button>
          <button className={`md-btn-secondary ${btn} text-red-700`} onClick={() => setDlg('reject')}>رفض</button></>}
        {r.status === 'approved' && c.refer && <button className={`md-btn-primary ${btn}`} onClick={() => setDlg('refer')}>إحالة</button>}
        {['referred', 'awaiting_pickup'].includes(r.status) && c.schedule_pickup && <button className={`md-btn-secondary ${btn}`} onClick={() => setDlg('pickup')}>{r.pickup_scheduled_at ? 'تعديل الموعد' : 'تحديد موعد الاستلام'}</button>}
        {r.status === 'awaiting_pickup' && c.receive && <button className={`md-btn-confirm ${btn}`} onClick={() => setDlg('receive')}>توثيق الاستلام</button>}
        {r.status === 'received' && c.close && <button className={`md-btn-primary ${btn}`} onClick={() => setDlg('close')}>إغلاق وأرشفة</button>}
        {c.edit && <button className={`md-btn-secondary ${btn}`} onClick={() => setDlg('cancel')}>إلغاء التقرير</button>}</div>} />
    {act.error && <div className="no-print"><FormError message={(act.error as Error).message} /></div>}
    {step && !['completed', 'rejected', 'cancelled'].includes(r.status) && <div className="no-print rounded-[12px] bg-amber-50 border border-amber-200 px-4 py-2.5 text-sm text-amber-800">بانتظار: <b>{step.name_ar}</b>{step.sla_hours ? ` · المدة المحددة ${step.sla_hours} ساعة` : ''}</div>}
    {r.status === 'returned' && <div className="rounded-[12px] bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-800">أُعيد التقرير للتعديل: {d.history.filter((h: any) => h.action === 'return').at(-1)?.comment}</div>}
    {r.status === 'rejected' && <div className="rounded-[12px] bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-800">سبب الرفض: {r.rejection_reason}</div>}
    <Section title="بيانات التقرير"><Info items={[['المؤسسة', r.institution_name], ['الصيدلية / القسم', `${r.branch_name}${r.department_name ? ' — ' + r.department_name : ''}`], ['معد التقرير', r.prepared_by_name], ['تاريخ الإعداد', fmtDateTime(r.prepared_at)],
      ['المراجع', r.reviewed_by_name], ['المعتمد', r.approved_by_name ? `${r.approved_by_name} · ${fmtDate(r.approved_at)}` : null], ['الإحالة', r.referred_to ? `${r.referred_to} · ${fmtDate(r.referred_at)}` : null],
      ['موعد الاستلام', r.pickup_scheduled_at ? fmtDateTime(r.pickup_scheduled_at) : null], ['ملخص السبب', r.reason_summary], ['ملاحظات', r.notes], ['القيمة التقديرية', fmtOMR(total)], ['الحالة', DISPOSAL[r.status]?.[0]]]} /></Section>
    <Section title={`الأدوية (${d.items.length})`}>
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="bg-sand/60 text-slate text-xs"><tr>{['الدواء', 'التصنيف', 'الشكل / التركيز', 'التشغيلة', 'الإنتاج', 'الانتهاء', 'الكمية', 'المستلم فعلياً', 'السبب', 'القيمة'].map((h) => <th key={h} className="text-right font-medium px-2 py-2 whitespace-nowrap">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">{d.items.map((i: any) => <tr key={i.id}><td className="px-2 py-2 font-medium">{i.medicine_name}</td><td className="px-2 py-2 text-slate">{i.category_name ?? '—'}</td>
          <td className="px-2 py-2 text-slate">{i.dosage_form}{i.strength ? ` · ${i.strength}` : ''}</td><td className="px-2 py-2" dir="ltr" style={{ textAlign: 'right' }}>{i.batch_no}</td>
          <td className="px-2 py-2 text-slate">{fmtDate(i.mfg_date)}</td><td className="px-2 py-2">{fmtDate(i.exp_date)}</td><td className="px-2 py-2">{fmtQty(i.qty)} {i.unit}</td>
          <td className="px-2 py-2">{Number(i.qty_received) > 0 ? <Badge tone={Number(i.qty_received) >= Number(i.qty) ? 'mint' : 'amber'}>{fmtQty(i.qty_received)}</Badge> : '—'}</td>
          <td className="px-2 py-2">{DISPOSAL_REASON[i.reason]}{i.reason_note && <div className="text-xs text-slate">{i.reason_note}</div>}</td><td className="px-2 py-2 whitespace-nowrap">{fmtOMR(Number(i.qty) * Number(i.unit_cost ?? 0))}</td></tr>)}</tbody></table></div>
    </Section>
    {d.receipts.length > 0 && <Section title="محاضر الاستلام"><ul className="space-y-2 text-sm">{d.receipts.map((x: any) => <li key={x.id} className="rounded-[10px] bg-sand/50 px-3 py-2">
      استلمها <b>{x.receiver_name}</b> ({x.receiver_org}) في {fmtDateTime(x.received_at)}{x.handover_doc_no ? ` · رقم المحضر ${x.handover_doc_no}` : ''} · سجّلها {x.recorded_by_name}{x.notes && <div className="text-slate">{x.notes}</div>}</li>)}</ul></Section>}
    <div className="grid lg:grid-cols-2 gap-4">
      <Section title="سجل الإجراءات"><Timeline items={d.history.map((h: any) => ({ id: h.id, title: DISPOSAL_ACTION[h.action] ?? h.action, by: h.actor_name, at: h.acted_at, comment: h.comment, tone: ['reject', 'return'].includes(h.action) ? 'red' : ['approve', 'receive', 'close'].includes(h.action) ? 'mint' : undefined }))} /></Section>
      <Section title="المرفقات" className="no-print"><Attachments ownerType="disposal_report" ownerId={id!} canUpload={!['completed', 'rejected', 'cancelled'].includes(r.status)} labels={reqDocs} />
        {reqDocs.length > 0 && <p className="text-xs text-slate mt-3">مستندات مطلوبة قبل الإغلاق: {reqDocs.join('، ')}</p>}</Section>
    </div>
    <div className="print-only mt-10"><div className="grid grid-cols-3 gap-6 text-sm text-center">{['معد التقرير', 'المعتمد', 'المستلم'].map((s) => <div key={s}><div className="border-b border-ink-800 h-12" /><div className="mt-1">{s}</div></div>)}</div>
      <p className="text-[10px] text-slate mt-6">صدر من منصة مَدَد بتاريخ {fmtDateTime(new Date().toISOString())} — رقم التقرير {r.number}</p></div>

    <ConfirmDialog open={dlg === 'submit'} onClose={() => setDlg('')} title="إرسال للمراجعة" text="بعد الإرسال لا يمكن التعديل إلا إذا أُعيد التقرير إليك." confirmLabel="إرسال" onConfirm={() => run({ action: 'submit' })} />
    <ConfirmDialog open={dlg === 'approve'} onClose={() => setDlg('')} title="اعتماد التقرير" text="سيُقفل التقرير بعد الاعتماد ولا يمكن تعديله." confirmLabel="اعتماد" tone="confirm" comment="optional" onConfirm={(cm) => run({ action: 'approve', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'return'} onClose={() => setDlg('')} title="إعادة للتعديل" text="اذكر التعديل المطلوب؛ سيصل إشعار لمعد التقرير." confirmLabel="إعادة" comment="required" onConfirm={(cm) => run({ action: 'return', comment: cm })} />
    <ConfirmDialog open={dlg === 'reject'} onClose={() => setDlg('')} title="رفض التقرير" confirmLabel="رفض" tone="danger" comment="required" onConfirm={(cm) => run({ action: 'reject', comment: cm })} />
    <ConfirmDialog open={dlg === 'cancel'} onClose={() => setDlg('')} title="إلغاء التقرير" confirmLabel="إلغاء التقرير" tone="danger" comment="optional" onConfirm={(cm) => run({ action: 'cancel', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'close'} onClose={() => setDlg('')} title="إغلاق التقرير وأرشفته" text={reqDocs.length ? `تأكد من إرفاق: ${reqDocs.join('، ')}` : undefined} confirmLabel="إغلاق" comment="optional" onConfirm={(cm) => run({ action: 'close', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'refer'} onClose={() => setDlg('')} title="إحالة التقرير" confirmLabel="إحالة" comment="optional" onConfirm={(cm) => run({ action: 'refer', referredTo: referTo, comment: cm || null })}>
      <Field label="الجهة المحال إليها" required><input className="md-input" value={referTo} onChange={(e) => setReferTo(e.target.value)} /></Field></ConfirmDialog>
    <ConfirmDialog open={dlg === 'pickup'} onClose={() => setDlg('')} title="موعد الاستلام" confirmLabel="حفظ الموعد" comment="optional" onConfirm={(cm) => run({ action: 'schedule_pickup', pickupAt: new Date(pickup).toISOString(), comment: cm || null })}>
      <Field label="التاريخ والوقت" required><input type="datetime-local" className="md-input" value={pickup} onChange={(e) => setPickup(e.target.value)} /></Field></ConfirmDialog>
    <Modal open={dlg === 'receive'} onClose={() => setDlg('')} title="توثيق استلام الأدوية" wide>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); try { await run({ action: 'receive', receipt: { receiverOrg: rcv.org, receiverName: rcv.name, handoverDocNo: rcv.doc || null,
          lines: d.items.map((i: any) => ({ itemId: i.id, qty: Number(rcv.lines[i.id] || 0) })) } }); setDlg(''); } catch { /* يظهر الخطأ */ } }}>
        <p className="text-sm text-slate">سجّل الكمية المستلمة فعلياً لكل بند. الاستلام الجزئي مسموح ويبقى التقرير بانتظار الباقي. تُخصم الكميات من المخزون الآن.</p>
        <div className="grid sm:grid-cols-3 gap-3"><Field label="الجهة المستلمة" required><input className="md-input" value={rcv.org} onChange={(e) => setRcv({ ...rcv, org: e.target.value })} /></Field>
          <Field label="اسم المستلم" required><input className="md-input" value={rcv.name} onChange={(e) => setRcv({ ...rcv, name: e.target.value })} /></Field>
          <Field label="رقم محضر التسليم"><input className="md-input" value={rcv.doc} onChange={(e) => setRcv({ ...rcv, doc: e.target.value })} /></Field></div>
        <div className="divide-y divide-line">{d.items.map((i: any) => { const left = Number(i.qty) - Number(i.qty_received); return <div key={i.id} className="py-2 flex items-center gap-3">
          <div className="flex-1"><div className="font-medium text-sm">{i.medicine_name}</div><div className="text-xs text-slate">التشغيلة {i.batch_no} · المتبقي {fmtQty(left)} {i.unit}</div></div>
          <input className="md-input w-28" inputMode="decimal" disabled={left <= 0} value={rcv.lines[i.id] ?? ''} onChange={(e) => setRcv({ ...rcv, lines: { ...rcv.lines, [i.id]: e.target.value } })} aria-label={`الكمية المستلمة من ${i.medicine_name}`} /></div>; })}</div>
        <FormError message={act.error ? (act.error as Error).message : null} />
        <div className="flex justify-end gap-2"><button type="button" className="md-btn-secondary" onClick={() => setDlg('')}>تراجع</button><button className="md-btn-confirm" disabled={act.isPending}>{act.isPending ? 'جارٍ…' : 'تسجيل الاستلام'}</button></div>
      </form></Modal>
  </div>;
}
