import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, PageHeader, StatCard, Table, Tabs, useApi, useToast } from '../components/ui';
import { Section } from '../components/Doc';
import { BarChart } from '../components/Charts';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, newKey, qs } from '../lib/api';
import { daysLabel, fmtDate, fmtOMR, fmtQty, today } from '../lib/format';
import { DISPOSAL_REASON } from '../lib/labels';

const KIND: Record<string, string> = { disposal: 'تخلص فعلي', damage: 'تالف', transfer_loss: 'فقد تحويل', count_adjustment: 'عجز جرد', transit_variance: 'فروقات تحويل' };

export function WastePage() {
  const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') ?? 'waste'; const [branch, setBranch] = useState('');
  return <div><PageHeader title="الهدر والمخزون الراكد" subtitle="الهدر الفعلي المسجل مقابل الهدر المحتمل، والأدوية بطيئة الحركة مع اقتراحات إعادة التوزيع بين الفروع" actions={<BranchSelect value={branch} onChange={setBranch} />} />
    <Tabs value={tab} onChange={(v) => setSp(v === 'waste' ? {} : { tab: v })} items={[{ value: 'waste', label: 'تحليل الهدر' }, { value: 'dead', label: 'الراكد وإعادة التوزيع' }]} />
    {tab === 'waste' ? <Waste branch={branch} /> : <Dead branch={branch} />}</div>;
}

function Waste({ branch }: { branch: string }) {
  const [from, setFrom] = useState(today(-365)); const [to, setTo] = useState(today());
  const q = useApi<any>(['waste', branch, from, to], `/api/waste${qs({ branchId: branch, from, to })}`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const w = q.data;
  return <div className="space-y-4">
    <div className="flex gap-2 items-center text-sm"><span className="text-slate">الفترة</span><input type="date" className="md-input w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /><span>—</span><input type="date" className="md-input w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard label="الهدر الفعلي المسجل" value={fmtOMR(w.actual.value)} hint={`${fmtQty(w.actual.qty)} وحدة خلال الفترة`} tone="red" />
      <StatCard label="الهدر المحتمل" value={fmtOMR(w.potential.value)} hint={`${fmtQty(w.potential.qty)} وحدة ستنتهي قبل استهلاكها`} tone="amber" />
      {Object.entries(w.actual.byKind).slice(0, 2).map(([k, v]: any) => <StatCard key={k} label={KIND[k] ?? k} value={fmtOMR(v.value)} hint={`${fmtQty(v.qty)} وحدة`} />)}</div>
    <div className="grid lg:grid-cols-2 gap-4">
      <Section title="الهدر الفعلي شهرياً (ر.ع)">{w.actual.byMonth.length ? <BarChart data={w.actual.byMonth.map((m: any) => ({ x: m.month, y: Number(m.value), tip: `${m.month}: ${fmtOMR(m.value)} (${fmtQty(m.qty)} وحدة)` }))} color="bg-red-400" label="الهدر الشهري" /> : <Empty title="لا يوجد هدر مسجل في الفترة" />}</Section>
      <Section title="أسباب التخلص">{w.actual.reasons.length ? <ul className="space-y-2 text-sm">{w.actual.reasons.map((r: any) => { const max = Number(w.actual.reasons[0].value) || 1;
        return <li key={r.reason}><div className="flex justify-between mb-1"><span>{DISPOSAL_REASON[r.reason] ?? r.reason}</span><span className="text-slate">{fmtOMR(r.value)} · {fmtQty(r.qty)}</span></div><div className="h-2 bg-sand rounded-full"><div className="h-full bg-red-400 rounded-full" style={{ width: `${(Number(r.value) / max) * 100}%` }} /></div></li>; })}</ul> : <p className="text-sm text-slate">لا توجد تقارير تخلص مستلمة في الفترة.</p>}</Section></div>
    <Section title="الأكثر هدراً">{w.actual.top.length ? <Table head={['الدواء', 'التصنيف', 'الكمية', 'القيمة']}>{w.actual.top.map((t: any, i: number) => <tr key={i}><td className="px-3 py-2">{t.name_ar}</td><td className="px-3 py-2 text-slate">{t.category ?? '—'}</td><td className="px-3 py-2">{fmtQty(t.qty)}</td><td className="px-3 py-2">{fmtOMR(t.value)}</td></tr>)}</Table> : <p className="text-sm text-slate">—</p>}</Section>
    <Section title="الهدر المحتمل: دفعات ستنتهي قبل استهلاكها">
      <p className="text-xs text-slate mb-3">{w.method}. معدل الاستهلاك من آخر 90 يوماً في الفرع نفسه.</p>
      <Table head={['الدواء', 'الفرع', 'التشغيلة', 'تنتهي', 'الرصيد', 'الاستهلاك اليومي', 'معرّض للهدر', 'القيمة']} empty={!w.potential.items.length && <Empty title="لا يوجد هدر محتمل" />}>
        {w.potential.items.map((i: any) => <tr key={i.batch_id + i.branch_id}><td className="px-3 py-2.5"><Link to={`/inventory/${i.medicine_id}`} className="hover:underline">{i.name_ar}</Link></td><td className="px-3 py-2.5 text-slate text-xs">{i.branch_name}</td>
          <td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{i.batch_no}</td><td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(i.exp_date)} <span className="text-xs text-slate">({daysLabel(i.days_left)})</span></td>
          <td className="px-3 py-2.5">{fmtQty(i.qty)}</td><td className="px-3 py-2.5">{fmtQty(i.daily)}</td><td className="px-3 py-2.5"><Badge tone="amber">{fmtQty(i.at_risk)}</Badge></td><td className="px-3 py-2.5">{fmtOMR(i.at_risk * Number(i.unit_cost ?? 0))}</td></tr>)}</Table></Section>
  </div>;
}

function Dead({ branch }: { branch: string }) {
  const { can } = useAuth(); const toast = useToast(); const nav = useNavigate();
  const q = useApi<any>(['dead', branch], `/api/dead-stock${qs({ branchId: branch })}`);
  const [busy, setBusy] = useState('');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const create = async (s: any) => { setBusy(s.batch_id + s.to_branch_id);
    try { const r = await api<any>('/api/transfers', { method: 'POST', idempotencyKey: newKey(), body: { fromBranchId: s.from_branch_id, toBranchId: s.to_branch_id, reason: `إعادة توزيع: ${s.why}`, items: [{ batchId: s.batch_id, locationId: s.location_id, qty: s.qty }] } });
      toast('ok', `أُنشئ طلب التحويل ${r.number}`); nav(`/transfers/${r.id}`); } catch (e) { toast('err', (e as Error).message); } finally { setBusy(''); } };
  return <div className="space-y-4">
    <Section title={`اقتراحات إعادة التوزيع (${q.data.suggestions.length})`}>
      <p className="text-xs text-slate mb-3">لكل كمية معرضة للانتهاء أو راكدة: الفرع الذي يستطيع استهلاكها قبل الانتهاء (معدل استهلاكه × الأيام المتبقية − رصيده)، مع هامش 14 يوماً للنقل.</p>
      {q.data.suggestions.length ? <div className="grid md:grid-cols-2 gap-3">{q.data.suggestions.map((s: any) => <div key={s.batch_id + s.to_branch_id} className="rounded-[12px] border border-line p-4">
        <div className="flex justify-between gap-2"><b>{s.name_ar}</b><Badge tone="amber">{s.why}</Badge></div>
        <div className="flex items-center gap-2 text-sm mt-2">{s.from_branch}<ArrowLeft size={16} className="text-slate" />{s.to_branch}<span className="mr-auto font-medium">{fmtQty(s.qty)} {s.unit} · {fmtOMR(s.value)}</span></div>
        <p className="text-xs text-slate mt-1">التشغيلة {s.batch_no} تنتهي {fmtDate(s.exp_date)}. {s.basis}</p>
        {can('transfers.request') && s.location_id && <button className="md-btn-secondary min-h-9 text-sm mt-3" disabled={!!busy} onClick={() => create(s)}>{busy === s.batch_id + s.to_branch_id ? 'جارٍ…' : 'إنشاء طلب تحويل'}</button>}</div>)}</div>
        : <Empty title="لا توجد اقتراحات حالياً" hint="لا يوجد فرع آخر يستهلك الأصناف المعرضة بما يكفي قبل انتهائها" />}
    </Section>
    <Section title={`مخزون راكد — بلا صرف منذ ${q.data.deadStockDays} يوماً`}><Table head={['الدواء', 'الفرع', 'التشغيلة', 'تنتهي', 'الكمية', 'القيمة', 'آخر صرف']} empty={!q.data.dead.length && <Empty title="لا يوجد مخزون راكد" />}>
      {q.data.dead.map((d: any) => <tr key={d.batch_id + d.branch_id}><td className="px-3 py-2.5"><Link to={`/inventory/${d.medicine_id}`} className="hover:underline">{d.name_ar}</Link></td><td className="px-3 py-2.5 text-slate">{d.branch_name}</td>
        <td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{d.batch_no}</td><td className="px-3 py-2.5">{fmtDate(d.exp_date)}</td><td className="px-3 py-2.5">{fmtQty(d.qty)} {d.unit}</td>
        <td className="px-3 py-2.5">{fmtOMR(Number(d.qty) * Number(d.unit_cost ?? 0))}</td><td className="px-3 py-2.5 text-slate">{d.last_dispense ? fmtDate(d.last_dispense) : 'لم يُصرف في هذا الفرع'}</td></tr>)}</Table></Section>
  </div>;
}
