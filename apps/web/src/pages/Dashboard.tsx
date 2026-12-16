import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PackagePlus, PackageMinus, ScanBarcode } from 'lucide-react';
import { useAuth } from '../app/auth';
import { BranchSelect, PageHeader, StatCard, Badge, useApi, expiryTone } from '../components/ui';
import { ErrorState, Loading } from '../components/States';
import { BarChart } from '../components/Charts';
import { DispenseDialog, ReceiveDialog } from '../components/StockDialogs';
import { qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtOMR, fmtQty, MOVE_LABEL, BUCKET_LABEL } from '../lib/format';

export function Dashboard() {
  const { can } = useAuth(); const nav = useNavigate();
  const [branch, setBranch] = useState(''); const [dlg, setDlg] = useState<'' | 'in' | 'out'>('');
  const q = useApi<any>(['dashboard', branch], `/api/dashboard${qs({ branchId: branch })}`, { refetchInterval: 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const d = q.data, k = d.kpis;
  const exp = Object.fromEntries(d.expiry.map((e: any) => [e.bucket, e]));
  const max = Math.max(1, ...d.dailyDispense.map((x: any) => Number(x.qty)));
  const dsp = d.operations.disposal ?? {}; const openReports = Object.entries(dsp).filter(([s]) => !['completed', 'rejected', 'cancelled'].includes(s)).reduce((a, [, n]) => a + Number(n), 0);
  return <div className="space-y-6">
    <PageHeader title="نظرة عامة" subtitle={`آخر تحديث ${fmtDateTime(d.generatedAt)} · كل الأرقام محسوبة من سجل المخزون`}
      actions={<>
        <BranchSelect value={branch} onChange={setBranch} />
        {can('inventory.receive') && <button className="md-btn-secondary" onClick={() => setDlg('in')}><PackagePlus size={18} />استلام</button>}
        {can('inventory.dispense') && <button className="md-btn-confirm" onClick={() => setDlg('out')}><PackageMinus size={18} />صرف</button>}
        <Link to="/barcode" className="md-btn-secondary"><ScanBarcode size={18} />مسح</Link></>} />
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard label="الأصناف المتوفرة" value={fmtQty(k.medicines_in_stock)} hint={`من ${fmtQty(k.medicines)} صنفاً مسجلاً · ${fmtQty(k.batches)} دفعة`} onClick={() => nav('/inventory')} />
      <StatCard label="قيمة المخزون التقديرية" value={fmtOMR(k.stock_value)} hint="الكمية × تكلفة الدفعة" />
      <StatCard label="دون الحد الأدنى" value={fmtQty(k.low_stock)} hint={`منها ${fmtQty(k.out_of_stock)} نفد تماماً`} tone={k.low_stock ? 'red' : undefined} onClick={() => nav('/inventory?status=low')} />
      <StatCard label="تنتهي خلال 90 يوماً" value={fmtQty((exp.within_30?.batches ?? 0) + (exp.within_60?.batches ?? 0) + (exp.within_90?.batches ?? 0))} hint="دفعة لها رصيد" tone="amber" onClick={() => nav('/expiry')} />
      <StatCard label="دفعات منتهية في المخزون" value={fmtQty(exp.expired?.batches ?? 0)} hint={`قيمتها ${fmtOMR(exp.expired?.value ?? 0)} · تحتاج تقرير تخلص`} tone={exp.expired ? 'red' : undefined} onClick={() => nav('/expiry?bucket=expired')} />
      <StatCard label="دفعات معزولة" value={fmtQty(k.quarantined_batches)} hint={fmtOMR(k.quarantined_value)} tone={k.quarantined_batches ? 'amber' : undefined} onClick={() => nav('/storage')} />
      <StatCard label="انحرافات حرارة مفتوحة" value={fmtQty(k.open_excursions)} hint="بانتظار التقييم" tone={k.open_excursions ? 'red' : undefined} onClick={() => nav('/storage')} />
      <StatCard label="الهدر الفعلي هذا العام" value={fmtOMR(k.waste_value_ytd)} hint={`${fmtQty(k.waste_qty_ytd)} وحدة · المحتمل ${fmtOMR(d.operations.waste_potential_value)}`} onClick={() => nav('/waste')} />
    </div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard label="تقارير التخلص المفتوحة" value={fmtQty(openReports)} hint={`بانتظار المراجعة ${fmtQty((dsp.submitted ?? 0) + (dsp.under_review ?? 0))} · بانتظار الاستلام ${fmtQty((dsp.referred ?? 0) + (dsp.awaiting_pickup ?? 0))}`} onClick={() => nav('/disposal')} />
      <StatCard label="طلبات شراء مفتوحة" value={fmtQty(d.operations.open_pos)} onClick={() => nav('/procurement')} />
      <StatCard label="تحويلات غير مكتملة" value={fmtQty(d.operations.open_transfers)} onClick={() => nav('/transfers')} />
      <StatCard label="إشعارات سحب مفتوحة" value={fmtQty(d.operations.open_recalls)} tone={d.operations.open_recalls ? 'red' : undefined} onClick={() => nav('/recalls')} />
    </div>
    <div className="grid lg:grid-cols-2 gap-4">
      <section className="md-card p-5"><h3 className="font-display font-semibold mb-1">الاستهلاك الشهري والتوقع</h3><p className="text-xs text-slate mb-4">آخر 12 شهراً ثم توقع الأشهر الثلاثة القادمة (الأخضر)</p>
        <BarChart label="الاستهلاك الشهري" data={[...d.monthly.filter((m: any) => !d.forecast.some((f: any) => f.month === m.month)).map((m: any) => ({ x: m.month, y: Number(m.consumption) })), ...d.forecast.map((f: any) => ({ x: f.month, y: Number(f.yhat), tip: `${f.month} (متوقع): ${fmtQty(f.yhat)} (${fmtQty(f.lo)}–${fmtQty(f.hi)})` }))]} />
        {d.forecast.length > 0 && <Link to="/forecast" className="text-sm text-ink-500 mt-2 inline-block">تفاصيل التنبؤ</Link>}</section>
      <section className="md-card p-5"><h3 className="font-display font-semibold mb-1">الهدر الفعلي شهرياً</h3><p className="text-xs text-slate mb-4">قيمة التخلص والتلف والفقد وعجز الجرد (ر.ع)</p>
        <BarChart label="الهدر الشهري" color="bg-red-400" data={d.monthly.map((m: any) => ({ x: m.month, y: Number(m.waste_value), tip: `${m.month}: ${fmtOMR(m.waste_value)}` }))} /></section>
    </div>
    <div className="grid lg:grid-cols-[1.4fr_1fr] gap-4">
      <section className="md-card p-5">
        <h3 className="font-display font-semibold mb-1">الصرف اليومي — آخر 30 يوماً</h3>
        <p className="text-xs text-slate mb-4">مجموع الوحدات المصروفة يومياً</p>
        <div className="flex items-end gap-[3px] h-40" role="img" aria-label="رسم بياني للصرف اليومي">
          {d.dailyDispense.map((x: any) => <div key={x.day} className="flex-1 group relative flex flex-col justify-end h-full">
            <div className="bg-ink-700 group-hover:bg-mint-400 rounded-t-[3px] min-h-[2px] transition-colors" style={{ height: `${(Number(x.qty) / max) * 100}%` }} />
            <span className="pointer-events-none absolute bottom-full mb-1 left-1/2 -translate-x-1/2 hidden group-hover:block whitespace-nowrap bg-ink-800 text-white text-xs rounded px-2 py-1">{fmtDate(x.day)}: {fmtQty(x.qty)}</span></div>)}
        </div>
        <div className="flex justify-between text-xs text-slate mt-2"><span>{fmtDate(d.dailyDispense[0]?.day)}</span><span>اليوم</span></div>
      </section>
      <section className="md-card p-5">
        <h3 className="font-display font-semibold mb-3">توزيع الدفعات حسب الصلاحية</h3>
        <ul className="space-y-2.5">{['expired', 'within_30', 'within_60', 'within_90', 'safe'].map((b) => { const v = exp[b]; const total = d.expiry.reduce((s: number, e: any) => s + e.batches, 0) || 1;
          const color = b === 'expired' ? 'bg-red-500' : b === 'safe' ? 'bg-mint-400' : 'bg-amber-400';
          return <li key={b}><Link to={`/expiry?bucket=${b}`} className="block hover:opacity-80"><div className="flex justify-between text-sm mb-1"><span>{BUCKET_LABEL[b]}</span><span className="text-slate">{v?.batches ?? 0} دفعة · {fmtOMR(v?.value ?? 0)}</span></div>
            <div className="h-2 bg-sand rounded-full overflow-hidden"><div className={`h-full ${color}`} style={{ width: `${((v?.batches ?? 0) / total) * 100}%` }} /></div></Link></li>; })}</ul>
      </section>
    </div>
    <div className="grid lg:grid-cols-3 gap-4">
      <section className="md-card p-5"><div className="flex justify-between mb-3"><h3 className="font-display font-semibold">نواقص (دون الحد الأدنى)</h3><Link to="/inventory?status=low" className="text-sm text-ink-500">الكل</Link></div>
        {d.lowStock.length ? <ul className="divide-y divide-line text-sm">{d.lowStock.map((m: any) => <li key={m.id} className="py-2 flex justify-between gap-2">
          <Link to={`/inventory/${m.id}`} className="hover:underline truncate">{m.name_ar}</Link>
          <span className={`whitespace-nowrap ${Number(m.available) === 0 ? 'text-red-700 font-medium' : 'text-slate'}`}>{fmtQty(m.available)} / {fmtQty(m.min_qty)}</span></li>)}</ul>
          : <p className="text-sm text-slate">لا نواقص حالياً.</p>}</section>
      <section className="md-card p-5"><div className="flex justify-between mb-3"><h3 className="font-display font-semibold">تنتهي قريباً</h3><Link to="/expiry" className="text-sm text-ink-500">الكل</Link></div>
        {d.expiringSoon.length ? <ul className="divide-y divide-line text-sm">{d.expiringSoon.map((b: any) => <li key={b.id} className="py-2 flex justify-between gap-2 items-center">
          <Link to={`/inventory/${b.medicine_id}`} className="truncate hover:underline">{b.name_ar} <span className="text-xs text-slate" dir="ltr">{b.batch_no}</span></Link>
          <Badge tone={expiryTone(b.days_left)}>{`${b.days_left} يوماً`}</Badge></li>)}</ul> : <p className="text-sm text-slate">لا دفعات قريبة الانتهاء.</p>}</section>
      <section className="md-card p-5"><div className="flex justify-between mb-3"><h3 className="font-display font-semibold">آخر الحركات</h3><Link to="/movements" className="text-sm text-ink-500">السجل</Link></div>
        {d.recentMovements.length ? <ul className="divide-y divide-line text-sm">{d.recentMovements.map((m: any) => <li key={m.id} className="py-2">
          <div className="flex justify-between gap-2"><span className="truncate">{m.name_ar}</span><span className={Number(m.qty_delta) < 0 ? 'text-red-700' : 'text-mint-700'} dir="ltr">{Number(m.qty_delta) > 0 ? '+' : ''}{fmtQty(m.qty_delta)}</span></div>
          <div className="text-xs text-slate">{MOVE_LABEL[m.movement_type]} · {m.user_name} · {fmtDateTime(m.performed_at)}</div></li>)}</ul> : <p className="text-sm text-slate">لا حركات بعد.</p>}</section>
    </div>
    <ReceiveDialog open={dlg === 'in'} onClose={() => setDlg('')} />
    <DispenseDialog open={dlg === 'out'} onClose={() => setDlg('')} />
  </div>;
}
