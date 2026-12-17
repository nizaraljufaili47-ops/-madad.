import { RX_CLASS } from '../lib/labels';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, PackagePlus, PackageMinus, Pencil, ShieldAlert, ShieldCheck, Barcode } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, Modal, PageHeader, Spinner, Table, expiryTone, statusBadge, useApi, useBranches, useToast } from '../components/ui';
import { ErrorState, Loading } from '../components/States';
import { AdjustDialog, DispenseDialog, MedicineDialog, ReceiveDialog } from '../components/StockDialogs';
import { api, ApiError } from '../lib/api';
import { daysLabel, fmtDate, fmtDateTime, fmtOMR, fmtQty, MOVE_LABEL, STORAGE_LABEL } from '../lib/format';

export function MedicineDetail() {
  const { id } = useParams(); const { can } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const q = useApi<any>(['medicine', id], `/api/medicines/${id}`);
  const [dlg, setDlg] = useState(''); const [batch, setBatch] = useState<any>(null);
  const [statusDlg, setStatusDlg] = useState<{ batch: any; action: 'quarantine' | 'release' } | null>(null); const [reason, setReason] = useState('');
  const [minDlg, setMinDlg] = useState(false); const [minF, setMinF] = useState({ branchId: '', minQty: '', maxQty: '', leadTimeDays: '' });
  const [bcDlg, setBcDlg] = useState(false); const [bc, setBc] = useState('');
  const branches = useBranches();
  const status = useMutation({ mutationFn: () => api(`/api/batches/${statusDlg!.batch.batch_id}/status`, { method: 'POST', body: { action: statusDlg!.action, reason } }),
    onSuccess: () => { toast('ok', statusDlg!.action === 'quarantine' ? 'تم عزل الدفعة ومنع صرفها' : 'تم فك العزل'); setStatusDlg(null); setReason(''); qc.invalidateQueries(); } });
  const settings = useMutation({ mutationFn: () => api(`/api/medicines/${id}/settings`, { method: 'PUT', body: { branchId: minF.branchId, minQty: Number(minF.minQty),
    maxQty: minF.maxQty === '' ? null : Number(minF.maxQty), leadTimeDays: minF.leadTimeDays === '' ? null : Number(minF.leadTimeDays) } }),
    onSuccess: () => { toast('ok', 'تم حفظ حدود المخزون'); setMinDlg(false); qc.invalidateQueries(); } });
  const link = useMutation({ mutationFn: () => api(`/api/barcode/link`, { method: 'POST', body: { medicineId: id, barcode: bc } }),
    onSuccess: () => { toast('ok', 'تم ربط الباركود'); setBcDlg(false); setBc(''); qc.invalidateQueries(); } });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const { medicine: m, batches, movements, barcodes, settings: st } = q.data;
  const opt = { id: m.id, code: m.code, name_ar: m.name_ar, unit: m.unit, strength: m.strength, dosage_form: m.dosage_form, storage_requirement: m.storage_requirement };
  const total = batches.reduce((s: number, b: any) => s + Number(b.qty_on_hand), 0);
  const usable = batches.filter((b: any) => b.status === 'active' && b.days_left >= 0).reduce((s: number, b: any) => s + Number(b.qty_on_hand) - Number(b.qty_reserved), 0);
  return <div className="space-y-5">
    <Link to="/inventory" className="inline-flex items-center gap-1 text-sm text-slate hover:text-ink-800"><ArrowRight size={16} />المخزون</Link>
    <PageHeader title={m.name_ar} subtitle={[m.name_en, m.generic_name, m.code].filter(Boolean).join(' · ')}
      actions={<>
        {can('inventory.receive') && <button className="md-btn-secondary" onClick={() => setDlg('in')}><PackagePlus size={18} />استلام</button>}
        {can('inventory.dispense') && <button className="md-btn-confirm" onClick={() => setDlg('out')}><PackageMinus size={18} />صرف</button>}
        {can('inventory.manage_catalog') && <button className="md-btn-secondary" onClick={() => setDlg('edit')}><Pencil size={16} />تعديل</button>}</>} />
    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="md-card p-4"><div className="text-sm text-slate">المتاح للصرف</div><div className="font-display text-2xl font-semibold">{fmtQty(usable)} <span className="text-sm font-normal text-slate">{m.unit}</span></div>
        <div className="text-xs text-slate">إجمالي الموجود {fmtQty(total)}</div></div>
      <div className="md-card p-4 text-sm space-y-1"><div><span className="text-slate">الشكل: </span>{m.dosage_form}{m.strength ? ` · ${m.strength}` : ''}</div>
        <div><span className="text-slate">التخزين: </span>{STORAGE_LABEL[m.storage_requirement]}</div><div><span className="text-slate">التصنيف: </span>{m.category_name ?? '—'}</div>
        <Badge tone={RX_CLASS[m.rx_class ?? 'prescription'][1]}>{RX_CLASS[m.rx_class ?? 'prescription'][0]}</Badge></div>
      <div className="md-card p-4 text-sm"><div className="flex justify-between mb-1"><span className="text-slate">الحد الأدنى حسب الفرع</span>
        {can('inventory.manage_catalog') && <button className="text-ink-500 text-xs hover:underline" onClick={() => { setMinF({ branchId: st[0]?.branch_id ?? branches.data?.items[0]?.id ?? '', minQty: st[0]?.min_qty ?? '', maxQty: st[0]?.max_qty ?? '', leadTimeDays: st[0]?.lead_time_days ?? '' }); setMinDlg(true); }}>تعديل</button>}</div>
        {st.length ? st.map((s: any) => <div key={s.branch_id}>{s.branch_name}: <b>{fmtQty(s.min_qty)}</b>{s.lead_time_days ? ` · توريد ${s.lead_time_days} يوماً` : ''}</div>) : <span className="text-slate">غير محدد</span>}</div>
      <div className="md-card p-4 text-sm"><div className="flex justify-between mb-1"><span className="text-slate">الباركود</span>
        {can('barcode.manage') && <button className="text-ink-500 text-xs hover:underline" onClick={() => setBcDlg(true)}>ربط باركود</button>}</div>
        {barcodes.length ? barcodes.map((b: any) => <div key={b.id} dir="ltr" className="text-right font-mono text-xs">{b.barcode}</div>) : <span className="text-slate">لا يوجد</span>}</div>
    </div>
    <section><h3 className="font-display font-semibold mb-2">الدفعات الحالية</h3>
      <Table head={['التشغيلة', 'الانتهاء', 'الفرع والموقع', 'الكمية', 'تكلفة الوحدة', 'المورد', 'الحالة', '']}
        empty={!batches.length && <p className="p-6 text-center text-sm text-slate">لا يوجد رصيد حالياً. سجّل استلاماً لإضافة دفعة.</p>}>
        {batches.map((b: any) => <tr key={b.batch_id + b.location_id}>
          <td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{b.batch_no}</td>
          <td className="px-3 py-2.5"><Badge tone={expiryTone(b.days_left)}>{fmtDate(b.exp_date)}</Badge><div className="text-xs text-slate mt-0.5">{daysLabel(b.days_left)}</div></td>
          <td className="px-3 py-2.5 text-slate">{b.branch_name}<div className="text-xs">{b.location_name}</div></td>
          <td className="px-3 py-2.5"><b>{fmtQty(b.qty_on_hand)}</b>{Number(b.qty_reserved) > 0 && <div className="text-xs text-slate">محجوز {fmtQty(b.qty_reserved)}</div>}</td>
          <td className="px-3 py-2.5 text-slate whitespace-nowrap">{b.unit_cost ? fmtOMR(b.unit_cost) : '—'}</td>
          <td className="px-3 py-2.5 text-slate text-xs">{b.supplier_name ?? '—'}</td>
          <td className="px-3 py-2.5">{statusBadge(b.status) ?? (b.days_left < 0 ? <Badge tone="red">منتهية</Badge> : <Badge tone="mint">صالحة</Badge>)}
            {b.status_reason && b.status !== 'active' && <div className="text-xs text-slate mt-0.5 max-w-40">{b.status_reason}</div>}</td>
          <td className="px-3 py-2.5 whitespace-nowrap space-x-2 space-x-reverse text-sm">
            {can('inventory.dispense') && <button className="text-ink-500 hover:underline" onClick={() => setBatch(b)}>تسوية</button>}
            {b.status === 'active' && can('storage.record') && <button className="text-red-700 hover:underline inline-flex items-center gap-0.5" onClick={() => setStatusDlg({ batch: b, action: 'quarantine' })}><ShieldAlert size={14} />عزل</button>}
            {b.status === 'quarantined' && can('storage.assess') && <button className="text-mint-700 hover:underline inline-flex items-center gap-0.5" onClick={() => setStatusDlg({ batch: b, action: 'release' })}><ShieldCheck size={14} />فك العزل</button>}</td>
        </tr>)}
      </Table></section>
    <section><h3 className="font-display font-semibold mb-2">سجل الحركات (آخر 50)</h3>
      <Table head={['الوقت', 'النوع', 'التشغيلة', 'الكمية', 'الرصيد بعد', 'الفرع', 'المستخدم', 'السبب']}
        empty={!movements.length && <p className="p-6 text-center text-sm text-slate">لا حركات.</p>}>
        {movements.map((mv: any) => <tr key={mv.id}><td className="px-3 py-2 whitespace-nowrap text-slate text-xs">{fmtDateTime(mv.performed_at)}</td>
          <td className="px-3 py-2">{MOVE_LABEL[mv.movement_type]}</td><td className="px-3 py-2" dir="ltr" style={{ textAlign: 'right' }}>{mv.batch_no}</td>
          <td className={`px-3 py-2 font-medium ${Number(mv.qty_delta) < 0 ? 'text-red-700' : 'text-mint-700'}`} dir="ltr" style={{ textAlign: 'right' }}>{Number(mv.qty_delta) > 0 ? '+' : ''}{fmtQty(mv.qty_delta)}</td>
          <td className="px-3 py-2">{fmtQty(mv.balance_after)}</td><td className="px-3 py-2 text-slate text-xs">{mv.branch_name}</td>
          <td className="px-3 py-2 text-slate text-xs">{mv.user_name}</td><td className="px-3 py-2 text-slate text-xs max-w-56">{mv.reason}</td></tr>)}
      </Table></section>
    <ReceiveDialog open={dlg === 'in'} onClose={() => setDlg('')} medicine={opt} />
    <DispenseDialog open={dlg === 'out'} onClose={() => setDlg('')} medicine={opt} />
    <MedicineDialog open={dlg === 'edit'} onClose={() => setDlg('')} initial={m} />
    <AdjustDialog open={!!batch} onClose={() => setBatch(null)} batch={batch} unit={m.unit} />
    <Modal open={!!statusDlg} onClose={() => setStatusDlg(null)} title={statusDlg?.action === 'quarantine' ? 'عزل الدفعة' : 'فك عزل الدفعة'}>
      <form onSubmit={(e) => { e.preventDefault(); status.mutate(); }} className="space-y-4">
        <p className="text-sm">{statusDlg?.action === 'quarantine' ? 'سيُمنع صرف هذه الدفعة وتحويلها حتى يقيّمها المختص.' : 'ستعود الدفعة متاحة للصرف.'} التشغيلة <b dir="ltr">{statusDlg?.batch.batch_no}</b></p>
        <Field label="السبب" required><input className="md-input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} required /></Field>
        <FormError message={status.error ? (status.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setStatusDlg(null)}>إلغاء</button>
          <button className="md-btn-primary" disabled={status.isPending}>{status.isPending && <Spinner />}تأكيد</button></div></form></Modal>
    <Modal open={minDlg} onClose={() => setMinDlg(false)} title="حدود المخزون للفرع">
      <form onSubmit={(e) => { e.preventDefault(); settings.mutate(); }} className="space-y-4">
        {(branches.data?.items.length ?? 0) > 1 && <Field label="الفرع"><select className="md-input" value={minF.branchId} onChange={(e) => { const s = st.find((x: any) => x.branch_id === e.target.value);
          setMinF({ branchId: e.target.value, minQty: s?.min_qty ?? '', maxQty: s?.max_qty ?? '', leadTimeDays: s?.lead_time_days ?? '' }); }}>
          {branches.data?.items.map((b) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>}
        <div className="grid grid-cols-3 gap-3">
          <Field label="الحد الأدنى" required><input className="md-input" type="number" min="0" step="any" value={minF.minQty} onChange={(e) => setMinF({ ...minF, minQty: e.target.value })} required /></Field>
          <Field label="الحد الأعلى"><input className="md-input" type="number" min="0" step="any" value={minF.maxQty} onChange={(e) => setMinF({ ...minF, maxQty: e.target.value })} /></Field>
          <Field label="مدة التوريد (يوم)"><input className="md-input" type="number" min="0" value={minF.leadTimeDays} onChange={(e) => setMinF({ ...minF, leadTimeDays: e.target.value })} /></Field></div>
        <FormError message={settings.error ? (settings.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setMinDlg(false)}>إلغاء</button>
          <button className="md-btn-primary" disabled={settings.isPending}>حفظ</button></div></form></Modal>
    <Modal open={bcDlg} onClose={() => setBcDlg(false)} title="ربط باركود بالدواء">
      <form onSubmit={(e) => { e.preventDefault(); link.mutate(); }} className="space-y-4">
        <Field label="الباركود" hint="امسحه بقارئ الباركود أو اكتبه"><div className="relative"><Barcode size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate" />
          <input className="md-input pr-9" dir="ltr" value={bc} onChange={(e) => setBc(e.target.value)} autoFocus required minLength={3} /></div></Field>
        <FormError message={link.error ? (link.error as ApiError).message : null} />
        <div className="flex gap-2 justify-end"><button type="button" className="md-btn-secondary" onClick={() => setBcDlg(false)}>إلغاء</button>
          <button className="md-btn-primary" disabled={link.isPending}>ربط</button></div></form></Modal>
  </div>;
}
