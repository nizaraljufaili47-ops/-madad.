import { MapPin } from 'lucide-react';
import { RX_CLASS } from '../lib/labels';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, newKey, qs } from '../lib/api';
import { fmtDate, fmtQty, today, STORAGE_LABEL, daysLabel } from '../lib/format';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, MedicinePicker, Modal, Spinner, expiryTone, useBranches, useToast, type MedOption } from './ui';

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع');
function useInvalidate() { const qc = useQueryClient(); return () => qc.invalidateQueries(); }
function useBranchDefault(initial?: string) {
  const { data } = useBranches(); const [b, setB] = useState(initial ?? '');
  useEffect(() => { if (!b && data?.items.length) setB(data.items[0].id); }, [data, b]);
  return [b, setB, data?.items ?? []] as const;
}
function useLocations(branchId: string) {
  return useQuery({ queryKey: ['locations', branchId], enabled: !!branchId, queryFn: () => api<{ items: { id: string; name_ar: string; kind: string }[] }>(`/api/org/locations?branchId=${branchId}`) });
}

// ——— استلام دواء (وارد) ———
export function ReceiveDialog({ open, onClose, medicine, prefill }: { open: boolean; onClose: () => void; medicine?: MedOption | null; prefill?: { batchNo?: string; expDate?: string } }) {
  const toast = useToast(); const inval = useInvalidate();
  const [med, setMed] = useState<MedOption | null>(medicine ?? null);
  const [branch, setBranch, branches] = useBranchDefault();
  const locs = useLocations(branch);
  const sup = useQuery({ queryKey: ['suppliers'], enabled: open, queryFn: () => api<{ items: { id: string; name_ar: string }[] }>('/api/suppliers') });
  const [f, setF] = useState({ locationId: '', batchNo: prefill?.batchNo ?? '', expDate: prefill?.expDate ?? '', mfgDate: '', qty: '', unitCost: '', supplierId: '', note: '' });
  const [key, setKey] = useState(newKey());
  useEffect(() => { if (open) { setMed(medicine ?? null); setKey(newKey()); setF((x) => ({ ...x, batchNo: prefill?.batchNo ?? '', expDate: prefill?.expDate ?? '', qty: '', note: '' })); } }, [open]); // eslint-disable-line
  const cold = med && ['fridge', 'freezer'].includes(med.storage_requirement);
  const usable = (locs.data?.items ?? []).filter((l) => l.kind !== 'quarantine_area' && (!cold || ['fridge', 'freezer'].includes(l.kind)));
  // الموقع الافتراضي يطابق متطلبات تخزين الدواء: ثلاجة للمبرد، والرفوف لغيره
  const preferred = usable.find((l) => (cold ? ['fridge', 'freezer'].includes(l.kind) : l.kind === 'shelf')) ?? usable[0];
  useEffect(() => { if (preferred && !usable.some((l) => l.id === f.locationId)) setF((x) => ({ ...x, locationId: preferred.id })); }, [preferred, usable, f.locationId]);
  useEffect(() => { if (preferred) setF((x) => ({ ...x, locationId: preferred.id })); }, [med?.id, branch]); // eslint-disable-line
  const m = useMutation({
    mutationFn: () => api('/api/stock/receive', { method: 'POST', idempotencyKey: key, body: { medicineId: med!.id, branchId: branch, ...f,
      qty: Number(f.qty), unitCost: f.unitCost === '' ? null : Number(f.unitCost), supplierId: f.supplierId || null, mfgDate: f.mfgDate || null } }),
    onSuccess: () => { toast('ok', `تم استلام ${fmtQty(f.qty)} ${med!.unit} من ${med!.name_ar}`); inval(); onClose(); },
  });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return <Modal open={open} onClose={onClose} title="استلام دواء (وارد)">
    <form onSubmit={submit} className="space-y-4">
      <Field label="الدواء" required><MedicinePicker value={med} onChange={setMed} autoFocus={!medicine} /></Field>
      {cold && <p className="text-xs text-ink-600 bg-ink-50 rounded-[10px] px-3 py-2">يتطلب {STORAGE_LABEL[med!.storage_requirement]}؛ تظهر مواقع التبريد فقط.</p>}
      <div className="grid sm:grid-cols-2 gap-4">
        {branches.length > 1 && <Field label="الفرع" required><select className="md-input" value={branch} onChange={(e) => setBranch(e.target.value)}>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>}
        <Field label="موقع التخزين" required><select className="md-input" value={f.locationId} onChange={set('locationId')} required>
          {usable.map((l) => <option key={l.id} value={l.id}>{l.name_ar}</option>)}</select></Field>
        <Field label="رقم التشغيلة" required><input className="md-input" dir="ltr" value={f.batchNo} onChange={set('batchNo')} required maxLength={60} /></Field>
        <Field label="الكمية" required hint={med ? `بوحدة: ${med.unit}` : undefined}><input className="md-input" type="number" min="0.001" step="any" value={f.qty} onChange={set('qty')} required /></Field>
        <Field label="تاريخ الانتهاء" required><input className="md-input" type="date" min={today(1)} value={f.expDate} onChange={set('expDate')} required /></Field>
        <Field label="تاريخ التصنيع"><input className="md-input" type="date" max={today()} value={f.mfgDate} onChange={set('mfgDate')} /></Field>
        <Field label="تكلفة الوحدة (ر.ع)"><input className="md-input" type="number" min="0" step="0.001" value={f.unitCost} onChange={set('unitCost')} /></Field>
        <Field label="المورد"><select className="md-input" value={f.supplierId} onChange={set('supplierId')}><option value="">—</option>
          {sup.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name_ar}</option>)}</select></Field>
      </div>
      <Field label="ملاحظة"><input className="md-input" value={f.note} onChange={set('note')} maxLength={300} /></Field>
      <FormError message={m.error ? errMsg(m.error) : null} />
      <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button>
        <button className="md-btn-confirm" disabled={!med || m.isPending}>{m.isPending && <Spinner />}تأكيد الاستلام</button></div>
    </form></Modal>;
}

// ——— صرف دواء حسب FEFO ———
export function DispenseDialog({ open, onClose, medicine }: { open: boolean; onClose: () => void; medicine?: MedOption | null }) {
  const toast = useToast(); const inval = useInvalidate(); const { can } = useAuth();
  const [med, setMed] = useState<MedOption | null>(medicine ?? null);
  const [branch, setBranch, branches] = useBranchDefault();
  const [qty, setQty] = useState(''); const [note, setNote] = useState('');
  const [override, setOverride] = useState(false); const [batchId, setBatchId] = useState(''); const [reason, setReason] = useState('');
  const [key, setKey] = useState(newKey()); const [result, setResult] = useState<any>(null);
  const blankRx = { rxNumber: '', prescriber: '', issuer: '', rxDate: '', patientRef: '' }; const [rx, setRx] = useState(blankRx);
  useEffect(() => { if (open) { setMed(medicine ?? null); setQty(''); setNote(''); setOverride(false); setBatchId(''); setReason(''); setResult(null); setKey(newKey()); setRx(blankRx); } }, [open]); // eslint-disable-line
  // التصنيف قد لا يكون في الكائن المختار (مثلاً من صفحة الدواء): نجلبه عند الحاجة
  const medInfo = useQuery({ queryKey: ['med-rx', med?.id], enabled: !!med && !med.rx_class, queryFn: () => api<any>(`/api/medicines/${med!.id}`) });
  const rxClass = med?.rx_class ?? medInfo.data?.medicine?.rx_class ?? 'prescription';
  const needsRx = !!med && rxClass !== 'otc';
  const fefo = useQuery({ queryKey: ['fefo', med?.id, branch], enabled: !!med && !!branch,
    queryFn: () => api<{ items: { batch_id: string; batch_no: string; exp_date: string; qty_available: string; location_name: string }[] }>(`/api/stock/fefo${qs({ medicineId: med!.id, branchId: branch })}`) });
  const rows = fefo.data?.items ?? [];
  const shelfQ = useQuery({ queryKey: ['med-shelf', med?.id], enabled: open && !!med, queryFn: () => api<{ items: any[] }>(`/api/medicines/${med!.id}/shelf`) });
  const shelfHere = shelfQ.data?.items.find((x) => x.branch_id === branch);
  const available = rows.reduce((s, r) => s + Number(r.qty_available), 0);
  const plan = useMemo(() => { let left = Number(qty) || 0; const out: { batch_no: string; take: number }[] = [];
    for (const r of rows) { if (left <= 0) break; const t = Math.min(left, Number(r.qty_available)); out.push({ batch_no: r.batch_no, take: t }); left -= t; } return out; }, [rows, qty]);
  const m = useMutation({
    mutationFn: () => api<any>('/api/stock/dispense', { method: 'POST', idempotencyKey: key, body: { medicineId: med!.id, branchId: branch, qty: Number(qty), note: note || null,
      batchId: override ? batchId : null, overrideReason: override ? reason : null,
      prescription: needsRx ? { rxNumber: rx.rxNumber.trim(), prescriber: rx.prescriber.trim(), issuer: rx.issuer || null, rxDate: rx.rxDate || null, patientRef: rx.patientRef || null } : null } }),
    onSuccess: (r) => { setResult(r); toast('ok', `تم صرف ${fmtQty(qty)} ${med!.unit} من ${med!.name_ar}`); inval(); setRx(blankRx); },
  });
  return <Modal open={open} onClose={onClose} title="صرف دواء">
    {result ? <div className="space-y-4">
      <div className="rounded-[12px] bg-mint-50 border border-mint-200 p-4"><p className="font-medium mb-2">تم الصرف وتسجيل الحركة</p>
        <ul className="text-sm space-y-1">{result.allocations.map((a: any) => <li key={a.batchNo}>التشغيلة <b dir="ltr">{a.batchNo}</b>: {fmtQty(a.qty)}</li>)}</ul>
        {result.fefoOverride && <p className="text-xs text-amber-700 mt-2">سُجّل تجاوز FEFO مع السبب في سجل التدقيق.</p>}</div>
      <div className="flex gap-2 justify-end"><button className="md-btn-secondary" onClick={() => { setResult(null); setQty(''); setKey(newKey()); }}>صرف آخر</button>
        <button className="md-btn-primary" onClick={onClose}>إغلاق</button></div></div>
    : <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
      <Field label="الدواء" required><MedicinePicker value={med} onChange={setMed} branchId={branch} autoFocus={!medicine} /></Field>
      <div className="grid sm:grid-cols-2 gap-4">
        {branches.length > 1 && <Field label="الفرع" required><select className="md-input" value={branch} onChange={(e) => setBranch(e.target.value)}>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>}
        <Field label="الكمية" required hint={med ? `المتاح للصرف: ${fmtQty(available)} ${med.unit}` : undefined}>
          <input className="md-input" type="number" min="0.001" step="any" max={available || undefined} value={qty} onChange={(e) => setQty(e.target.value)} required /></Field>
      </div>
      {med && shelfHere && <p className="flex items-center gap-2 rounded-[12px] bg-mint-50 text-mint-800 px-3 py-2 text-sm"><MapPin size={16} aria-hidden />
        مكانه: <b>رف {shelfHere.shelf_no}</b> · المستوى <b>{shelfHere.level}</b> · الخانة <b>{shelfHere.slot}</b>{shelfHere.location_name ? ` (${shelfHere.location_name})` : ''}</p>}
      {med && (fefo.isLoading ? <p className="text-sm text-slate">جارٍ تحميل الدفعات…</p> : rows.length === 0
        ? <FormError message="لا يوجد رصيد صالح للصرف في هذا الفرع (قد تكون الدفعات منتهية أو معزولة)." />
        : <div className="rounded-[12px] border border-line">
          <div className="px-3 py-2 text-xs text-slate border-b border-line flex justify-between"><span>الدفعات الصالحة مرتبة بالأقرب انتهاءً (FEFO)</span></div>
          <ul className="divide-y divide-line text-sm">{rows.map((r) => { const take = plan.find((p) => p.batch_no === r.batch_no)?.take;
            const d = Math.round((new Date(r.exp_date).getTime() - Date.now()) / 86400_000);
            return <li key={r.batch_id + r.location_name} className={`px-3 py-2 flex items-center justify-between gap-2 ${!override && take ? 'bg-mint-50/60' : ''}`}>
              <label className="flex items-center gap-2">{override && <input type="radio" name="b" checked={batchId === r.batch_id} onChange={() => setBatchId(r.batch_id)} />}
                <span dir="ltr" className="font-medium">{r.batch_no}</span><Badge tone={expiryTone(d)}>{fmtDate(r.exp_date)}</Badge></label>
              <span className="text-xs text-slate">{fmtQty(r.qty_available)} · {r.location_name}{!override && take ? <b className="text-mint-700"> ← {fmtQty(take)}</b> : ''}</span></li>; })}</ul></div>)}
      {med && rows.length > 1 && can('inventory.fefo_override') && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />صرف من دفعة محددة (تجاوز FEFO بسبب موثق)</label>}
      {override && <Field label="سبب التجاوز" required><input className="md-input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} required /></Field>}
      {med && <div className={`rounded-[12px] border px-3 py-2.5 text-sm ${rxClass === 'otc' ? 'border-mint-200 bg-mint-50/60' : rxClass === 'controlled' ? 'border-red-200 bg-red-50/60' : 'border-ink-100 bg-ink-50/50'}`}>
        <div className="flex items-center gap-2"><Badge tone={RX_CLASS[rxClass][1]}>{RX_CLASS[rxClass][0]}</Badge>
          <span className="text-slate">{rxClass === 'otc' ? 'يُصرف بدون وصفة طبية' : rxClass === 'controlled' ? 'يتطلب وصفة ومرجع المريض، ويُسجل في سجل الأدوية المراقبة' : 'لا يُصرف إلا بوصفة طبية'}</span></div>
        {needsRx && <div className="grid sm:grid-cols-2 gap-3 mt-3">
          <Field label="رقم الوصفة" required><input className="md-input" dir="ltr" value={rx.rxNumber} onChange={(e) => setRx({ ...rx, rxNumber: e.target.value })} maxLength={60} required /></Field>
          <Field label="الطبيب الواصف" required><input className="md-input" value={rx.prescriber} onChange={(e) => setRx({ ...rx, prescriber: e.target.value })} maxLength={120} required /></Field>
          <Field label="جهة الوصفة"><input className="md-input" value={rx.issuer} onChange={(e) => setRx({ ...rx, issuer: e.target.value })} placeholder="مستشفى / مركز صحي / عيادة" maxLength={150} /></Field>
          <Field label="تاريخ الوصفة"><input type="date" className="md-input" max={new Date().toISOString().slice(0, 10)} value={rx.rxDate} onChange={(e) => setRx({ ...rx, rxDate: e.target.value })} /></Field>
          <Field label="مرجع المريض" required={rxClass === 'controlled'} hint={rxClass === 'controlled' ? 'الرقم المدني أو رقم الملف' : 'اختياري'}><input className="md-input" dir="ltr" value={rx.patientRef} onChange={(e) => setRx({ ...rx, patientRef: e.target.value })} maxLength={80} required={rxClass === 'controlled'} /></Field>
        </div>}</div>}
      <Field label="ملاحظة"><input className="md-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: قسم الطوارئ" maxLength={300} /></Field>
      <FormError message={m.error ? errMsg(m.error) : null} />
      <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button>
        <button className="md-btn-confirm" disabled={!med || !qty || m.isPending || (override && !batchId) || (needsRx && (!rx.rxNumber.trim() || rx.prescriber.trim().length < 2 || (rxClass === 'controlled' && !rx.patientRef.trim())))}>{m.isPending && <Spinner />}تأكيد الصرف</button></div>
    </form>}
  </Modal>;
}

// ——— تالف / إرجاع / تصحيح ———
export function AdjustDialog({ open, onClose, batch, unit }: { open: boolean; onClose: () => void; batch: { batch_id: string; batch_no: string; location_id: string; qty_on_hand: string } | null; unit?: string }) {
  const toast = useToast(); const inval = useInvalidate(); const { can } = useAuth();
  const [type, setType] = useState<'damage' | 'return_from_patient' | 'correction'>('damage'); const [dir, setDir] = useState<'in' | 'out'>('out');
  const [qty, setQty] = useState(''); const [reason, setReason] = useState(''); const [key, setKey] = useState(newKey());
  useEffect(() => { if (open) { setQty(''); setReason(''); setType('damage'); setKey(newKey()); } }, [open]);
  const m = useMutation({ mutationFn: () => api('/api/stock/adjust', { method: 'POST', idempotencyKey: key, body: { batchId: batch!.batch_id, locationId: batch!.location_id, type, qty: Number(qty), direction: dir, reason } }),
    onSuccess: () => { toast('ok', 'تم تسجيل الحركة'); inval(); onClose(); } });
  return <Modal open={open} onClose={onClose} title={`تسوية على التشغيلة ${batch?.batch_no ?? ''}`}>
    <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
      <p className="text-sm text-slate">الرصيد الحالي في الموقع: <b>{fmtQty(batch?.qty_on_hand)} {unit}</b></p>
      <Field label="نوع الحركة"><select className="md-input" value={type} onChange={(e) => setType(e.target.value as any)}>
        <option value="damage">تالف (خصم)</option><option value="return_from_patient">إرجاع من مريض (إضافة)</option>
        {can('counts.approve') && <option value="correction">تصحيح موثق</option>}</select></Field>
      {type === 'correction' && <Field label="الاتجاه"><select className="md-input" value={dir} onChange={(e) => setDir(e.target.value as any)}><option value="out">خصم</option><option value="in">إضافة</option></select></Field>}
      <Field label="الكمية" required><input className="md-input" type="number" min="0.001" step="any" value={qty} onChange={(e) => setQty(e.target.value)} required /></Field>
      <Field label="السبب" required hint="يُحفظ في سجل الحركة وسجل التدقيق"><input className="md-input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} required /></Field>
      <FormError message={m.error ? errMsg(m.error) : null} />
      <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button>
        <button className="md-btn-primary" disabled={m.isPending}>{m.isPending && <Spinner />}تسجيل</button></div>
    </form></Modal>;
}

// ——— إضافة / تعديل دواء ———
export function MedicineDialog({ open, onClose, initial, onSaved }: { open: boolean; onClose: () => void; initial?: any; onSaved?: (id: string) => void }) {
  const toast = useToast(); const inval = useInvalidate();
  const cats = useQuery({ queryKey: ['categories'], enabled: open, queryFn: () => api<{ items: { id: string; name_ar: string }[] }>('/api/categories') });
  const blank = { code: '', nameAr: '', nameEn: '', genericName: '', categoryId: '', dosageForm: '', strength: '', unit: '', storageRequirement: 'room', isControlled: false, rxClass: 'prescription', defaultUnitPrice: '', barcode: '' };
  const [f, setF] = useState<any>(blank);
  useEffect(() => { if (open) setF(initial ? { code: initial.code, nameAr: initial.name_ar, nameEn: initial.name_en ?? '', genericName: initial.generic_name ?? '', categoryId: initial.category_id ?? '',
    dosageForm: initial.dosage_form, strength: initial.strength ?? '', unit: initial.unit, storageRequirement: initial.storage_requirement, isControlled: initial.is_controlled, rxClass: initial.rx_class ?? (initial.is_controlled ? 'controlled' : 'prescription'),
    defaultUnitPrice: initial.default_unit_price ?? '', barcode: '' } : blank); }, [open]); // eslint-disable-line
  const [newCat, setNewCat] = useState('');
  const m = useMutation({
    mutationFn: async () => {
      let categoryId = f.categoryId || null;
      if (newCat.trim()) categoryId = (await api<{ id: string }>('/api/categories', { method: 'POST', body: { nameAr: newCat.trim() } })).id;
      const body = { ...f, categoryId, defaultUnitPrice: f.defaultUnitPrice === '' ? null : Number(f.defaultUnitPrice), barcode: f.barcode || null };
      return initial ? api<any>(`/api/medicines/${initial.id}`, { method: 'PATCH', body: { ...body, barcode: undefined } }) : api<any>('/api/medicines', { method: 'POST', body });
    },
    onSuccess: (r) => { toast('ok', initial ? 'تم حفظ التعديلات' : `تمت إضافة ${f.nameAr}`); inval(); onSaved?.(r.id); onClose(); setNewCat(''); },
  });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return <Modal open={open} onClose={onClose} title={initial ? 'تعديل بيانات الدواء' : 'إضافة دواء'} wide>
    <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="الاسم العربي" required><input className="md-input" value={f.nameAr} onChange={set('nameAr')} required minLength={2} /></Field>
        <Field label="الاسم الإنجليزي"><input className="md-input" dir="ltr" value={f.nameEn} onChange={set('nameEn')} /></Field>
        <Field label="الرمز الداخلي" required><input className="md-input" dir="ltr" value={f.code} onChange={set('code')} required /></Field>
        <Field label="الاسم العلمي"><input className="md-input" dir="ltr" value={f.genericName} onChange={set('genericName')} /></Field>
        <Field label="الشكل الدوائي" required><input className="md-input" list="forms" value={f.dosageForm} onChange={set('dosageForm')} required />
          <datalist id="forms">{['أقراص', 'كبسولات', 'شراب', 'حقن', 'قلم حقن', 'بخاخ', 'قطرة', 'كريم', 'مرهم', 'جل', 'محلول وريدي', 'مسحوق', 'تحاميل'].map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="التركيز"><input className="md-input" dir="ltr" value={f.strength} onChange={set('strength')} placeholder="500 mg" /></Field>
        <Field label="وحدة الصرف" required><input className="md-input" list="units" value={f.unit} onChange={set('unit')} required />
          <datalist id="units">{['علبة', 'شريط', 'قرص', 'عبوة', 'أمبولة', 'فيال', 'قلم', 'بخاخ', 'أنبوب', 'كيس', 'جرعة', 'حقنة'].map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="ظروف التخزين"><select className="md-input" value={f.storageRequirement} onChange={set('storageRequirement')}>
          {Object.entries(STORAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="التصنيف"><select className="md-input" value={f.categoryId} onChange={set('categoryId')}><option value="">—</option>
          {cats.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name_ar}</option>)}</select></Field>
        <Field label="أو تصنيف جديد"><input className="md-input" value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="اسم التصنيف" /></Field>
        <Field label="سعر الوحدة الافتراضي (ر.ع)"><input className="md-input" type="number" min="0" step="0.001" value={f.defaultUnitPrice} onChange={set('defaultUnitPrice')} /></Field>
        {!initial && <Field label="الباركود"><input className="md-input" dir="ltr" value={f.barcode} onChange={set('barcode')} placeholder="امسح أو اكتب" /></Field>}
      </div>
      <Field label="تصنيف الصرف" required hint="يحدد ما إذا كان الصرف يتطلب وصفة طبية"><select className="md-input" value={f.rxClass} onChange={(e) => setF({ ...f, rxClass: e.target.value, isControlled: e.target.value === 'controlled' })}>
        <option value="prescription">بوصفة طبية</option><option value="otc">بدون وصفة (OTC)</option><option value="controlled">مراقب (مخدر أو مؤثر عقلي) — وصفة خاصة</option></select></Field>
      <FormError message={m.error ? errMsg(m.error) : null} />
      <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button>
        <button className="md-btn-primary" disabled={m.isPending}>{m.isPending && <Spinner />}حفظ</button></div>
    </form></Modal>;
}

// ——— استيراد الأدوية من Excel/CSV ———
export function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast(); const inval = useInvalidate();
  const [file, setFile] = useState<File | null>(null); const [report, setReport] = useState<any>(null);
  useEffect(() => { if (open) { setFile(null); setReport(null); } }, [open]);
  const run = useMutation({ mutationFn: async (dryRun: boolean) => {
    const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file!); });
    return api<any>('/api/import/medicines', { method: 'POST', body: { fileName: file!.name, contentBase64: b64, dryRun } }); },
    onSuccess: (r) => { setReport(r); if (!r.dryRun && r.imported) { toast('ok', `تم استيراد ${r.imported} دواء`); inval(); } } });
  return <Modal open={open} onClose={onClose} title="استيراد الأدوية من Excel أو CSV">
    <div className="space-y-4 text-sm">
      <p className="text-slate">استخدم القالب. يُفحص الملف كاملاً أولاً، ولا يُستورد شيء إذا وُجد خطأ في أي سطر.</p>
      <a className="text-ink-500 underline" href="/api/import/medicines/template">تنزيل القالب (Excel)</a>
      <input type="file" accept=".xlsx,.csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setReport(null); }} className="block w-full text-sm file:md-btn-secondary file:ml-3" />
      {report && <div className={`rounded-[12px] border p-3 ${report.errors.length ? 'border-red-200 bg-red-50' : 'border-mint-200 bg-mint-50'}`}>
        <p className="font-medium">{report.total} صفاً · {report.valid} صالح · {report.errors.length} خطأ{report.imported ? ` · تم استيراد ${report.imported}` : ''}</p>
        {report.errors.length > 0 && <ul className="mt-2 max-h-48 overflow-y-auto space-y-1">{report.errors.map((e: any) => <li key={e.row}>السطر {e.row}: {e.message}</li>)}</ul>}</div>}
      <FormError message={run.error ? errMsg(run.error) : null} />
      <div className="flex gap-2 justify-end">
        <button className="md-btn-secondary" disabled={!file || run.isPending} onClick={() => run.mutate(true)}>فحص الملف</button>
        <button className="md-btn-primary" disabled={!file || run.isPending || !report || report.errors.length > 0 || !report.dryRun} onClick={() => run.mutate(false)}>{run.isPending && <Spinner />}استيراد</button></div>
    </div></Modal>;
}
export { daysLabel };
