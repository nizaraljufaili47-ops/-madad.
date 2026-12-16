import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Plus, ShoppingCart, Pencil } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, Field, FormError, MedicinePicker, Modal, PageHeader, Pagination, Table, Tabs, useApi, useBranches, useToast, type MedOption } from '../components/ui';
import { Attachments, ConfirmDialog, Info, Section, StatusBadge, useAction } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, newKey, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtOMR, fmtQty, today } from '../lib/format';
import { PO } from '../lib/labels';

export function Procurement() {
  const { can } = useAuth(); const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') ?? 'orders';
  const items = [{ value: 'orders', label: 'طلبات الشراء' }, ...(can('procurement.request') ? [{ value: 'suggest', label: 'اقتراحات إعادة الطلب' }] : []), { value: 'suppliers', label: 'الموردون' }];
  return <div><PageHeader title="الشراء والتوريد" subtitle="طلبات الشراء ودورة اعتمادها والاستلام الجزئي، واقتراحات الطلب من حدود المخزون والاستهلاك، وسجل الموردين" />
    <Tabs value={tab} onChange={(v) => setSp(v === 'orders' ? {} : { tab: v })} items={items} />
    {tab === 'orders' ? <Orders /> : tab === 'suggest' ? <Suggestions /> : <Suppliers />}</div>;
}

function Orders() {
  const { can } = useAuth(); const nav = useNavigate();
  const [status, setStatus] = useState('open'); const [branch, setBranch] = useState(''); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const q = useApi<any>(['po', status, branch, search, page], `/api/purchase-orders${qs({ status, branchId: branch, search, page, pageSize: 25 })}`);
  return <div>
    <div className="flex flex-wrap gap-2 mb-3"><select className="md-input w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="الحالة">
      <option value="open">المفتوحة</option>{Object.entries(PO).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}<option value="">الكل</option></select>
      <input className="md-input flex-1 min-w-48" placeholder="ابحث برقم الطلب أو المورد" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      <BranchSelect value={branch} onChange={setBranch} />{can('procurement.request') && <button className="md-btn-primary" onClick={() => setOpen(true)}><Plus size={18} />طلب شراء</button>}</div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الرقم', 'المورد', 'الفرع', 'الحالة', 'المصدر', 'الأصناف', 'القيمة', 'التوريد المتوقع', 'التاريخ']} empty={!q.data.items.length && <Empty title="لا توجد طلبات" />}>
        {q.data.items.map((p: any) => <tr key={p.id} className="hover:bg-sand/40 cursor-pointer" onClick={() => nav(`/procurement/${p.id}`)}>
          <td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{p.number}</td><td className="px-3 py-2.5">{p.supplier_name}</td><td className="px-3 py-2.5 text-slate">{p.branch_name}</td>
          <td className="px-3 py-2.5"><StatusBadge map={PO} value={p.status} /></td><td className="px-3 py-2.5 text-xs text-slate">{p.origin === 'manual' ? 'يدوي' : 'من الاقتراحات'}</td>
          <td className="px-3 py-2.5">{p.lines}</td><td className="px-3 py-2.5 whitespace-nowrap">{fmtOMR(p.value)}</td><td className="px-3 py-2.5 text-slate">{fmtDate(p.expected_at)}</td><td className="px-3 py-2.5 text-slate">{fmtDate(p.created_at)}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
    <PoEditor open={open} onClose={() => setOpen(false)} />
  </div>;
}

type PoLine = { medicineId: string; name: string; unit: string; qty: string; unitPrice: string; basis?: any };
export function PoEditor({ open, onClose, po, initial }: { open: boolean; onClose: () => void; po?: any; initial?: { branchId: string; supplierId?: string; lines: PoLine[]; origin: string } }) {
  const nav = useNavigate(); const toast = useToast(); const qc = useQueryClient(); const { data: br } = useBranches();
  const sup = useQuery({ queryKey: ['suppliers'], enabled: open, queryFn: () => api<any>('/api/suppliers') });
  const [branch, setBranch] = useState(''); const [supplier, setSupplier] = useState(''); const [expected, setExpected] = useState(today(14)); const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<PoLine[]>([]); const [pick, setPick] = useState<MedOption | null>(null);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [key, setKey] = useState(newKey());
  useEffect(() => { if (!open) return; setKey(newKey()); setErr(null);
    if (po) { setBranch(po.po.branch_id); setSupplier(po.po.supplier_id); setExpected(po.po.expected_at?.slice(0, 10) ?? ''); setNotes(po.po.notes ?? ''); setLines(po.items.map((i: any) => ({ medicineId: i.medicine_id, name: i.name_ar, unit: i.unit, qty: String(Number(i.qty_ordered)), unitPrice: String(Number(i.unit_price)), basis: i.suggestion_basis }))); }
    else if (initial) { setBranch(initial.branchId); setSupplier(initial.supplierId ?? ''); setLines(initial.lines); }
    else { setLines([]); setNotes(''); } }, [open]); // eslint-disable-line
  useEffect(() => { if (!branch && br?.items.length) setBranch(br.items[0].id); }, [br, branch]);
  useEffect(() => { if (pick) { if (!lines.some((l) => l.medicineId === pick.id)) setLines([...lines, { medicineId: pick.id, name: pick.name_ar, unit: pick.unit, qty: '', unitPrice: '' }]); setPick(null); } }, [pick]); // eslint-disable-line
  const total = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.unitPrice || 0), 0);
  const save = async () => {
    setErr(null); if (!supplier) return setErr('اختر المورد'); if (!lines.length) return setErr('أضف صنفاً واحداً على الأقل');
    for (const l of lines) if (!(Number(l.qty) > 0)) return setErr(`أدخل كمية لـ ${l.name}`);
    const body = { branchId: branch, supplierId: supplier, expectedAt: expected || null, notes: notes || null, origin: initial?.origin ?? 'manual', items: lines.map((l) => ({ medicineId: l.medicineId, qty: Number(l.qty), unitPrice: Number(l.unitPrice || 0), basis: l.basis ?? null })) };
    setBusy(true);
    try {
      if (po) { await api(`/api/purchase-orders/${po.po.id}`, { method: 'PUT', body }); qc.invalidateQueries({ queryKey: ['po'] }); toast('ok', 'حُفظ الطلب'); onClose(); }
      else { const r = await api<any>('/api/purchase-orders', { method: 'POST', idempotencyKey: key, body }); toast('ok', `أُنشئ طلب الشراء ${r.number}`); onClose(); nav(`/procurement/${r.id}`); }
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'تعذّر الحفظ'); } finally { setBusy(false); }
  };
  return <Modal open={open} onClose={onClose} title={po ? `تعديل ${po.po.number}` : 'طلب شراء جديد'} wide>
    <div className="space-y-4">
      <div className="grid sm:grid-cols-3 gap-3">
        <Field label="الفرع" required><select className="md-input" value={branch} disabled={!!po} onChange={(e) => setBranch(e.target.value)}>{(br?.items ?? []).map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
        <Field label="المورد" required><select className="md-input" value={supplier} onChange={(e) => setSupplier(e.target.value)}><option value="">اختر المورد</option>{(sup.data?.items ?? []).filter((s: any) => s.is_active).map((s: any) => <option key={s.id} value={s.id}>{s.name_ar}</option>)}</select></Field>
        <Field label="التوريد المتوقع"><input type="date" className="md-input" value={expected} onChange={(e) => setExpected(e.target.value)} /></Field></div>
      <Field label="إضافة صنف"><MedicinePicker value={null} onChange={setPick} branchId={branch} /></Field>
      {lines.length > 0 && <div className="space-y-2">{lines.map((l, i) => <div key={l.medicineId} className="grid grid-cols-[1fr_96px_110px_auto] items-center gap-2 text-sm rounded-[12px] bg-sand/50 px-3 py-2">
        <div><div className="font-medium">{l.name}</div>{l.basis?.formula && <div className="text-[11px] text-slate">مقترح: هدف {l.basis.target} − متاح {l.basis.available} − تحت الطلب {l.basis.on_order}</div>}</div>
        <input className="md-input" inputMode="decimal" placeholder={`الكمية (${l.unit})`} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} aria-label="الكمية" />
        <input className="md-input" inputMode="decimal" placeholder="سعر الوحدة" value={l.unitPrice} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)))} aria-label="سعر الوحدة" />
        <button className="text-red-700 text-xs" onClick={() => setLines(lines.filter((_, j) => j !== i))}>حذف</button></div>)}
        <div className="text-left text-sm">الإجمالي التقديري: <b>{fmtOMR(total)}</b></div></div>}
      <Field label="ملاحظات"><textarea className="md-input min-h-20 py-2" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
      <FormError message={err} />
      <div className="flex justify-end gap-2"><button className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary" disabled={busy} onClick={save}>{busy ? 'جارٍ…' : po ? 'حفظ' : 'إنشاء الطلب'}</button></div>
    </div></Modal>;
}

function Suggestions() {
  const [branch, setBranch] = useState(''); const q = useApi<any>(['po-suggest', branch], `/api/procurement/suggestions${qs({ branchId: branch })}`);
  const [sel, setSel] = useState<Record<string, boolean>>({}); const [draft, setDraft] = useState<any>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const items = q.data.items as any[]; const chosen = items.filter((i) => sel[i.branch_id + i.medicine_id]);
  const create = () => { const byBranch = chosen[0].branch_id; const lines = chosen.filter((i) => i.branch_id === byBranch).map((i) => ({ medicineId: i.medicine_id, name: i.name_ar, unit: i.unit, qty: String(i.suggested_qty), unitPrice: i.default_unit_price ? String(Number(i.default_unit_price)) : '', basis: i.basis }));
    setDraft({ branchId: byBranch, supplierId: chosen[0].last_supplier ?? undefined, lines, origin: 'min_level_suggestion' }); };
  return <div>
    <div className="flex flex-wrap gap-2 items-center mb-3"><BranchSelect value={branch} onChange={setBranch} /><p className="text-sm text-slate flex-1">الكمية المقترحة = الحد الأعلى (أو ضعف الحد الأدنى + الاستهلاك خلال مدة التوريد) − المتاح − الكمية تحت الطلب.</p>
      <button className="md-btn-primary" disabled={!chosen.length} onClick={create}><ShoppingCart size={18} />إنشاء طلب من المحدد ({chosen.length})</button></div>
    <Table head={['', 'الدواء', 'الفرع', 'المتاح', 'الحد الأدنى', 'تحت الطلب', 'الاستهلاك اليومي', 'مدة التوريد', 'المقترح']} empty={!items.length && <Empty title="لا توجد أصناف تحتاج طلباً الآن" />}>
      {items.map((i) => { const k = i.branch_id + i.medicine_id; return <tr key={k}>
        <td className="px-3 py-2.5"><input type="checkbox" className="size-4" checked={!!sel[k]} onChange={(e) => setSel({ ...sel, [k]: e.target.checked })} aria-label={`اختيار ${i.name_ar}`} /></td>
        <td className="px-3 py-2.5 font-medium"><Link to={`/forecast/${i.medicine_id}?branchId=${i.branch_id}`} className="hover:underline">{i.name_ar}</Link></td><td className="px-3 py-2.5 text-slate">{i.branch_name}</td>
        <td className={`px-3 py-2.5 ${Number(i.available) === 0 ? 'text-red-700 font-medium' : ''}`}>{fmtQty(i.available)}</td><td className="px-3 py-2.5">{fmtQty(i.min_qty)}</td><td className="px-3 py-2.5">{fmtQty(i.on_order)}</td>
        <td className="px-3 py-2.5">{fmtQty(i.daily_use)}</td><td className="px-3 py-2.5">{i.lead_time} يوم</td><td className="px-3 py-2.5"><Badge tone="ink">{fmtQty(i.suggested_qty)} {i.unit}</Badge></td></tr>; })}
    </Table>
    {chosen.length > 0 && new Set(chosen.map((c) => c.branch_id)).size > 1 && <p className="text-xs text-amber-700 mt-2">يُنشأ الطلب لفرع واحد في كل مرة؛ سيُستخدم فرع أول صنف محدد.</p>}
    <PoEditor open={!!draft} onClose={() => setDraft(null)} initial={draft ?? undefined} />
  </div>;
}

function Suppliers() {
  const { can } = useAuth(); const q = useApi<any>(['suppliers'], '/api/suppliers'); const [edit, setEdit] = useState<any>(null); const [view, setView] = useState<string | null>(null);
  const manage = can('suppliers.manage') || can('inventory.manage_catalog');
  if (q.isLoading) return <Loading />;
  return <div>
    {manage && <div className="flex justify-end mb-3"><button className="md-btn-primary" onClick={() => setEdit({})}><Plus size={18} />مورد جديد</button></div>}
    <Table head={['المورد', 'جهة الاتصال', 'الهاتف', 'البريد', 'مدة التوريد', 'الطلبات', 'مفتوحة', 'الحالة', '']} empty={!q.data?.items?.length && <Empty title="لا يوجد موردون" />}>
      {(q.data?.items ?? []).map((s: any) => <tr key={s.id}><td className="px-3 py-2.5 font-medium"><button className="hover:underline" onClick={() => setView(s.id)}>{s.name_ar}</button></td><td className="px-3 py-2.5 text-slate">{s.contact_person ?? '—'}</td>
        <td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{s.phone ?? '—'}</td><td className="px-3 py-2.5 text-slate">{s.email ?? '—'}</td><td className="px-3 py-2.5">{s.default_lead_time_days ?? '—'} يوم</td>
        <td className="px-3 py-2.5">{s.orders}</td><td className="px-3 py-2.5">{s.open_orders}</td><td className="px-3 py-2.5">{s.is_active ? <Badge tone="mint">نشط</Badge> : <Badge>معطل</Badge>}</td>
        <td className="px-3 py-2.5">{manage && <button className="p-2 hover:bg-sand rounded-[10px]" onClick={() => setEdit(s)} aria-label="تعديل"><Pencil size={16} /></button>}</td></tr>)}
    </Table>
    <SupplierDialog s={edit} onClose={() => setEdit(null)} />
    <SupplierView id={view} onClose={() => setView(null)} />
  </div>;
}

function SupplierDialog({ s, onClose }: { s: any; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState<any>({}); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (s) setF({ nameAr: s.name_ar ?? '', contactPerson: s.contact_person ?? '', phone: s.phone ?? '', email: s.email ?? '', address: s.address ?? '', crNumber: s.cr_number ?? '', defaultLeadTimeDays: s.default_lead_time_days ?? '', managementNotes: s.management_notes ?? '', isActive: s.is_active ?? true }); setErr(null); }, [s]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e: any) => { e.preventDefault(); setErr(null);
    try { const body = { ...f, defaultLeadTimeDays: f.defaultLeadTimeDays === '' ? null : Number(f.defaultLeadTimeDays), leadTimeDays: f.defaultLeadTimeDays === '' ? null : Number(f.defaultLeadTimeDays) };
      if (s.id) await api(`/api/suppliers/${s.id}`, { method: 'PUT', body }); else await api('/api/suppliers', { method: 'POST', body });
      qc.invalidateQueries({ queryKey: ['suppliers'] }); toast('ok', 'حُفظ المورد'); onClose(); } catch (x) { setErr((x as Error).message); } };
  return <Modal open={!!s} onClose={onClose} title={s?.id ? 'تعديل المورد' : 'مورد جديد'}>
    <form className="space-y-3" onSubmit={save}>
      <Field label="اسم المورد" required><input className="md-input" value={f.nameAr ?? ''} onChange={set('nameAr')} /></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="جهة الاتصال"><input className="md-input" value={f.contactPerson ?? ''} onChange={set('contactPerson')} /></Field><Field label="الهاتف"><input className="md-input" dir="ltr" value={f.phone ?? ''} onChange={set('phone')} /></Field>
        <Field label="البريد"><input className="md-input" dir="ltr" value={f.email ?? ''} onChange={set('email')} /></Field><Field label="مدة التوريد (يوم)"><input className="md-input" inputMode="numeric" value={f.defaultLeadTimeDays ?? ''} onChange={set('defaultLeadTimeDays')} /></Field></div>
      {s?.id && <><div className="grid grid-cols-2 gap-3"><Field label="السجل التجاري"><input className="md-input" value={f.crNumber ?? ''} onChange={set('crNumber')} /></Field><Field label="العنوان"><input className="md-input" value={f.address ?? ''} onChange={set('address')} /></Field></div>
        <Field label="ملاحظات إدارية"><textarea className="md-input min-h-16 py-2" value={f.managementNotes ?? ''} onChange={set('managementNotes')} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={!!f.isActive} onChange={set('isActive')} />مورد نشط</label></>}
      <FormError message={err} /><div className="flex justify-end gap-2"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary">حفظ</button></div></form></Modal>;
}

function SupplierView({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useApi<any>(['supplier', id], id ? `/api/suppliers/${id}` : null);
  const p = q.data?.performance;
  return <Modal open={!!id} onClose={onClose} title={q.data?.supplier.name_ar ?? 'المورد'} wide>
    {!q.data ? <Loading /> : <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">{[['الطلبات', p.orders], ['عمليات الاستلام', p.receipts], ['متوسط مدة التوريد', p.avg_days ? `${p.avg_days} يوم` : '—'], ['نسبة المرفوض', Number(p.received) ? `${((Number(p.rejected) / (Number(p.received) + Number(p.rejected))) * 100).toFixed(1)}%` : '—']].map(([k, v]) =>
        <div key={k as string} className="rounded-[12px] bg-sand/60 p-3"><div className="text-xs text-slate">{k}</div><div className="font-display font-semibold text-lg">{v}</div></div>)}</div>
      <Table head={['الطلب', 'الحالة', 'التاريخ', 'القيمة']}>{q.data.orders.map((o: any) => <tr key={o.id}><td className="px-3 py-2"><Link to={`/procurement/${o.id}`} className="hover:underline" onClick={onClose}>{o.number}</Link></td>
        <td className="px-3 py-2"><StatusBadge map={PO} value={o.status} /></td><td className="px-3 py-2 text-slate">{fmtDate(o.created_at)}</td><td className="px-3 py-2">{fmtOMR(o.value)}</td></tr>)}</Table></div>}
  </Modal>;
}

export function PoDetail() {
  const { id } = useParams(); const q = useApi<any>(['po', id], `/api/purchase-orders/${id}`);
  const act = useAction(`/api/purchase-orders/${id}/action`, [['po']], 'تم تنفيذ الإجراء');
  const [dlg, setDlg] = useState(''); const po = q.data?.po;
  const locs = useApi<any>(['locations', po?.branch_id], po && dlg === 'receive' ? `/api/org/locations?branchId=${po.branch_id}` : null);
  const [rows, setRows] = useState<any[]>([]); const [inv, setInv] = useState('');
  useEffect(() => { if (q.data && dlg === 'receive') setRows(q.data.items.filter((i: any) => Number(i.qty_received) < Number(i.qty_ordered)).map((i: any) => ({ poItemId: i.id, name: i.name_ar, storage: i.storage_requirement, left: Number(i.qty_ordered) - Number(i.qty_received), batchNo: '', expDate: '', locationId: '', qty: String(Number(i.qty_ordered) - Number(i.qty_received)), rejectedQty: '0', rejectionNote: '' }))); }, [dlg, q.data]);
  useEffect(() => { if (locs.data) setRows((r) => r.map((x) => ({ ...x, locationId: x.locationId || (locs.data.items.find((l: any) => (['fridge', 'freezer'].includes(x.storage) ? ['fridge', 'freezer'].includes(l.kind) : l.kind === 'shelf'))?.id ?? '') }))); }, [locs.data]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const c = q.data.can; const total = q.data.items.reduce((s: number, i: any) => s + Number(i.qty_ordered) * Number(i.unit_price), 0);
  const updRow = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return <div className="space-y-4">
    <PageHeader title={`طلب الشراء ${po.number}`} subtitle={`${po.supplier_name} · ${po.branch_name}`} actions={<><StatusBadge map={PO} value={po.status} />
      {c.edit && <button className="md-btn-secondary min-h-10 text-sm" onClick={() => setDlg('edit')}>تعديل</button>}
      {c.submit && <button className="md-btn-primary min-h-10 text-sm" onClick={() => act.mutate({ action: 'submit' })}>إرسال للاعتماد</button>}
      {c.approve && <><button className="md-btn-confirm min-h-10 text-sm" onClick={() => setDlg('approve')}>اعتماد</button><button className="md-btn-secondary min-h-10 text-sm text-red-700" onClick={() => setDlg('reject')}>رفض</button></>}
      {c.send && <button className="md-btn-primary min-h-10 text-sm" onClick={() => setDlg('send')}>تأكيد الإرسال للمورد</button>}
      {c.receive && <button className="md-btn-confirm min-h-10 text-sm" onClick={() => setDlg('receive')}>استلام توريد</button>}
      {c.close && <button className="md-btn-secondary min-h-10 text-sm" onClick={() => setDlg('close')}>إغلاق قبل الاكتمال</button>}
      {c.cancel && <button className="md-btn-secondary min-h-10 text-sm" onClick={() => setDlg('cancel')}>إلغاء</button>}</>} />
    {act.error && <FormError message={(act.error as Error).message} />}
    {po.rejection_reason && <div className="rounded-[12px] bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-800">{po.rejection_reason}</div>}
    <Section title="البيانات"><Info items={[['المورد', po.supplier_name], ['هاتف المورد', po.supplier_phone], ['الفرع', po.branch_name], ['المصدر', po.origin === 'manual' ? 'يدوي' : 'اقتراح من حدود المخزون'],
      ['طلبه', `${po.requested_by_name} · ${fmtDate(po.created_at)}`], ['اعتمده', po.approved_by_name ? `${po.approved_by_name} · ${fmtDate(po.approved_at)}` : null], ['التوريد المتوقع', fmtDate(po.expected_at)], ['القيمة', fmtOMR(total)], ['ملاحظات', po.notes]]} /></Section>
    <Section title="الأصناف"><Table head={['الدواء', 'المطلوب', 'المستلم', 'المتبقي', 'سعر الوحدة', 'القيمة']}>{q.data.items.map((i: any) => <tr key={i.id}>
      <td className="px-3 py-2.5 font-medium">{i.name_ar}<div className="text-xs text-slate">{i.code}</div></td><td className="px-3 py-2.5">{fmtQty(i.qty_ordered)} {i.unit}</td>
      <td className="px-3 py-2.5">{Number(i.qty_received) > 0 ? <Badge tone={Number(i.qty_received) >= Number(i.qty_ordered) ? 'mint' : 'amber'}>{fmtQty(i.qty_received)}</Badge> : '—'}</td>
      <td className="px-3 py-2.5">{fmtQty(Number(i.qty_ordered) - Number(i.qty_received))}</td><td className="px-3 py-2.5">{fmtOMR(i.unit_price)}</td><td className="px-3 py-2.5">{fmtOMR(Number(i.qty_ordered) * Number(i.unit_price))}</td></tr>)}</Table></Section>
    {q.data.receipts.length > 0 && <Section title="إيصالات الاستلام">{q.data.receipts.map((r: any) => <div key={r.id} className="mb-3"><div className="text-sm font-medium mb-1">{r.number} · {fmtDateTime(r.received_at)} · {r.received_by_name}{r.supplier_invoice_no && ` · فاتورة ${r.supplier_invoice_no}`}</div>
      <ul className="text-sm text-slate space-y-0.5">{r.lines.map((l: any) => <li key={l.id}>التشغيلة {l.batch_no} (تنتهي {fmtDate(l.exp_date)}) → {l.location_name}: {fmtQty(l.qty)} مقبول{Number(l.rejected_qty) > 0 && `، ${fmtQty(l.rejected_qty)} مرفوض (${l.rejection_note})`}</li>)}</ul>
      <div className="mt-2"><Attachments ownerType="goods_receipt" ownerId={r.id} canUpload={c.receive} labels={['فاتورة المورد', 'إشعار التسليم']} /></div></div>)}</Section>}
    <PoEditor open={dlg === 'edit'} onClose={() => setDlg('')} po={q.data} />
    <ConfirmDialog open={dlg === 'approve'} onClose={() => setDlg('')} title="اعتماد طلب الشراء" confirmLabel="اعتماد" tone="confirm" comment="optional" onConfirm={(cm) => act.mutateAsync({ action: 'approve', comment: cm || null })} />
    <ConfirmDialog open={dlg === 'reject'} onClose={() => setDlg('')} title="رفض طلب الشراء" confirmLabel="رفض" tone="danger" comment="required" onConfirm={(cm) => act.mutateAsync({ action: 'reject', comment: cm })} />
    <ConfirmDialog open={dlg === 'send'} onClose={() => setDlg('')} title="تأكيد إرسال الطلب للمورد" text="أكّد بعد إرسال الطلب للمورد فعلياً (بريد أو منصة توريد)." confirmLabel="تم الإرسال" onConfirm={() => act.mutateAsync({ action: 'send' })} />
    <ConfirmDialog open={dlg === 'cancel'} onClose={() => setDlg('')} title="إلغاء الطلب" confirmLabel="إلغاء الطلب" tone="danger" comment="required" onConfirm={(cm) => act.mutateAsync({ action: 'cancel', comment: cm })} />
    <ConfirmDialog open={dlg === 'close'} onClose={() => setDlg('')} title="إغلاق قبل اكتمال التوريد" confirmLabel="إغلاق" comment="required" onConfirm={(cm) => act.mutateAsync({ action: 'close', comment: cm })} />
    <Modal open={dlg === 'receive'} onClose={() => setDlg('')} title="استلام توريد" wide>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); try { await act.mutateAsync({ action: 'receive', receipt: { supplierInvoiceNo: inv || null, lines: rows.filter((r) => Number(r.qty) > 0 || Number(r.rejectedQty) > 0).map((r) => ({ poItemId: r.poItemId, batchNo: r.batchNo, expDate: r.expDate, locationId: r.locationId, qty: Number(r.qty || 0), rejectedQty: Number(r.rejectedQty || 0), rejectionNote: r.rejectionNote || null })) } }); setDlg(''); } catch { /* */ } }}>
        <Field label="رقم فاتورة المورد"><input className="md-input" value={inv} onChange={(e) => setInv(e.target.value)} /></Field>
        {rows.map((r, i) => <div key={r.poItemId} className="rounded-[12px] border border-line p-3 text-sm"><div className="font-medium mb-2">{r.name} <span className="text-slate font-normal">(المتبقي {fmtQty(r.left)})</span></div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2"><input className="md-input" placeholder="رقم التشغيلة" value={r.batchNo} onChange={(e) => updRow(i, 'batchNo', e.target.value)} aria-label="رقم التشغيلة" />
            <input type="date" className="md-input" value={r.expDate} min={today(1)} onChange={(e) => updRow(i, 'expDate', e.target.value)} aria-label="تاريخ الانتهاء" />
            <select className="md-input" value={r.locationId} onChange={(e) => updRow(i, 'locationId', e.target.value)} aria-label="الموقع">{(locs.data?.items ?? []).filter((l: any) => l.kind !== 'quarantine_area').map((l: any) => <option key={l.id} value={l.id}>{l.name_ar}</option>)}</select>
            <input className="md-input" inputMode="decimal" placeholder="المقبول" value={r.qty} onChange={(e) => updRow(i, 'qty', e.target.value)} aria-label="الكمية المقبولة" />
            <input className="md-input" inputMode="decimal" placeholder="المرفوض" value={r.rejectedQty} onChange={(e) => updRow(i, 'rejectedQty', e.target.value)} aria-label="الكمية المرفوضة" /></div>
          {Number(r.rejectedQty) > 0 && <input className="md-input mt-2" placeholder="سبب الرفض" value={r.rejectionNote} onChange={(e) => updRow(i, 'rejectionNote', e.target.value)} />}</div>)}
        <FormError message={act.error ? (act.error as Error).message : null} />
        <div className="flex justify-end gap-2"><button type="button" className="md-btn-secondary" onClick={() => setDlg('')}>إلغاء</button><button className="md-btn-confirm" disabled={act.isPending}>{act.isPending ? 'جارٍ…' : 'تسجيل الاستلام'}</button></div></form></Modal>
  </div>;
}
