import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Play, ShoppingCart, Info as InfoIcon } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, PageHeader, StatCard, Table, Tabs, useApi, useToast } from '../components/ui';
import { Section, StatusBadge } from '../components/Doc';
import { ForecastChart, MiniBars } from '../components/Charts';
import { Empty, ErrorState, Loading } from '../components/States';
import { PoEditor } from './Procurement';
import { api, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty } from '../lib/format';
import { SUFFICIENCY } from '../lib/labels';

const MONTHS = ['ينا', 'فبر', 'مار', 'أبر', 'ماي', 'يون', 'يول', 'أغس', 'سبت', 'أكت', 'نوف', 'ديس'];
const MONTH_NAME = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const mName = (ym: string) => { const [y, m] = ym.split('-'); return `${MONTH_NAME[Number(m) - 1]} ${y}`; };

export function ForecastPage() {
  const { can } = useAuth(); const toast = useToast(); const qc = useQueryClient(); const [sp, setSp] = useSearchParams();
  const [branch, setBranch] = useState(''); const [search, setSearch] = useState(''); const filter = sp.get('filter') ?? 'all';
  const q = useApi<any>(['forecast', branch, search, filter], `/api/forecast${qs({ branchId: branch, search, filter })}`);
  const an = useApi<any>(['anomalies'], '/api/forecast/anomalies');
  const run = useMutation({ mutationFn: () => api<any>('/api/forecast/run', { method: 'POST', body: {} }), onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['forecast'] }); qc.invalidateQueries({ queryKey: ['anomalies'] });
    toast('ok', `اكتمل التنبؤ لـ ${r.pairs} صنفاً/فرعاً · متوسط خطأ الاختبار الرجعي ${r.avg_mape ?? '—'}%`); }, onError: (e) => toast('err', (e as Error).message) });
  const ack = useMutation({ mutationFn: ({ id, status }: any) => api(`/api/forecast/anomalies/${id}`, { method: 'POST', body: { status } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['anomalies'] }) });
  const m = q.data?.run?.metrics;
  return <div className="space-y-4">
    <PageHeader title="التنبؤ بالاحتياجات" subtitle="طرق قابلة للتفسير تُختار حسب كفاية البيانات وتُقارن باختبار رجعي، مع فترة ثقة 90% وتوصية بكمية الطلب"
      actions={<><BranchSelect value={branch} onChange={setBranch} />{can('forecast.run') && <button className="md-btn-primary" disabled={run.isPending} onClick={() => run.mutate()}><Play size={16} className="-scale-x-100" />{run.isPending ? 'جارٍ الحساب…' : 'تحديث التنبؤ'}</button>}</>} />
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : !q.data.run ? <Empty title="لم يُشغَّل التنبؤ بعد" hint={can('forecast.run') ? 'اضغط «تحديث التنبؤ» لحساب التوقعات من سجل الاستهلاك' : 'اطلب من مسؤول الصيدلية تشغيل التنبؤ'} /> : <>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <StatCard label="آخر تحديث للنموذج" value={<span className="text-lg">{fmtDateTime(q.data.run.finished_at)}</span>} hint={`${m.pairs} صنف/فرع`} />
        <StatCard label="متوسط خطأ الاختبار الرجعي" value={`${m.avg_mape ?? '—'}%`} hint="MAPE على آخر 3 أشهر محجوبة" />
        <StatCard label="أصناف موسمية" value={m.seasonal} hint="نمط شهري ثابت ≥ 24 شهراً" tone="amber" onClick={() => setSp({ filter: 'seasonal' })} />
        <StatCard label="بيانات غير كافية/محدودة" value={m.insufficient + m.limited} hint="تقدير مؤقت بهامش واسع" tone={m.insufficient ? 'red' : undefined} onClick={() => setSp({ filter: 'insufficient' })} />
        <StatCard label="تحتاج إعادة طلب" value={q.data.items.filter((i: any) => i.reorder.suggested > 0).length} hint="المتاح + تحت الطلب ≤ نقطة إعادة الطلب" tone="mint" onClick={() => setSp({ filter: 'reorder' })} /></div>
      {an.data?.items?.length > 0 && <Section title={`استهلاك غير معتاد (${an.data.items.length})`}><ul className="divide-y divide-line text-sm">{an.data.items.slice(0, 6).map((a: any) => <li key={a.id} className="py-2 flex flex-wrap items-center gap-2">
        <Badge tone={Number(a.z_score) > 0 ? 'amber' : 'ink'}>{Number(a.z_score) > 0 ? 'ارتفاع' : 'انخفاض'} z={a.z_score}</Badge><Link to={`/forecast/${a.medicine_id}?branchId=${a.branch_id}`} className="font-medium hover:underline">{a.name_ar}</Link>
        <span className="text-slate">{a.branch_name} · أسبوع {fmtDate(a.window_start)}: {fmtQty(a.observed_qty)} مقابل متوسط {fmtQty(a.baseline_mean)} (±{fmtQty(a.baseline_std)})</span><div className="flex-1" />
        <button className="text-xs text-ink-500 hover:underline" onClick={() => ack.mutate({ id: a.id, status: 'acknowledged' })}>اطّلعت</button><button className="text-xs text-slate hover:underline" onClick={() => ack.mutate({ id: a.id, status: 'dismissed' })}>تجاهل</button></li>)}</ul></Section>}
      <Tabs value={filter} onChange={(v) => setSp(v === 'all' ? {} : { filter: v })} items={[{ value: 'all', label: 'كل الأصناف' }, { value: 'reorder', label: 'تحتاج طلباً' }, { value: 'seasonal', label: 'موسمية' }, { value: 'insufficient', label: 'بيانات ناقصة' }]} />
      <input className="md-input max-w-md" placeholder="ابحث عن دواء" value={search} onChange={(e) => setSearch(e.target.value)} />
      <Table head={['الدواء', 'الفرع', 'هذا الشهر (90%)', 'الشهر القادم', 'بعده', 'الطريقة', 'الخطأ', 'المتاح', 'يكفي', 'المقترح طلبه']} empty={!q.data.items.length && <Empty title="لا نتائج" />}>
        {q.data.items.map((i: any) => <tr key={i.branch_id + i.medicine_id}>
          <td className="px-3 py-2.5"><Link to={`/forecast/${i.medicine_id}?branchId=${i.branch_id}`} className="font-medium hover:underline">{i.name_ar}</Link>{i.is_seasonal && <Badge tone="amber">موسمي</Badge>}</td>
          <td className="px-3 py-2.5 text-slate text-xs">{i.branch_name}</td>
          <td className="px-3 py-2.5 whitespace-nowrap"><b>{fmtQty(Math.round(i.m0))}</b> <span className="text-xs text-slate">({fmtQty(Math.round(i.l0))}–{fmtQty(Math.round(i.u0))})</span></td>
          <td className="px-3 py-2.5">{fmtQty(Math.round(i.m1))}</td><td className="px-3 py-2.5">{fmtQty(Math.round(i.m2))}</td>
          <td className="px-3 py-2.5 text-xs"><StatusBadge map={SUFFICIENCY} value={i.sufficiency} /><div className="text-slate mt-0.5">{i.label}</div></td>
          <td className="px-3 py-2.5 text-xs">{i.mape === null ? '—' : `${i.mape}%`}</td><td className="px-3 py-2.5">{fmtQty(i.available)}</td>
          <td className={`px-3 py-2.5 whitespace-nowrap ${i.days_of_cover !== null && i.days_of_cover < Number(i.lead_time) ? 'text-red-700 font-medium' : ''}`}>{i.days_of_cover === null ? '—' : `${i.days_of_cover} يوم`}</td>
          <td className="px-3 py-2.5">{i.reorder.suggested > 0 ? <Badge tone="ink">{fmtQty(i.reorder.suggested)} {i.unit}</Badge> : <span className="text-xs text-slate">لا حاجة</span>}</td></tr>)}
      </Table></>}
  </div>;
}

export function ForecastDetail() {
  const { id } = useParams(); const [sp, setSp] = useSearchParams(); const { can } = useAuth();
  const q = useApi<any>(['forecast', 'med', id, sp.get('branchId')], `/api/forecast/medicine/${id}${qs({ branchId: sp.get('branchId') })}`);
  const [po, setPo] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const d = q.data; const ex = d.explanation; const ro = d.reorder;
  const hist = d.history.map((h: any) => ({ m: h.m, q: Number(h.q) })).filter((h: any) => h.m < new Date().toISOString().slice(0, 7));
  const fc = d.forecast.map((f: any) => ({ m: String(f.period_start).slice(0, 7), yhat: Number(f.yhat), lo: Number(f.lower), hi: Number(f.upper) }));
  const nextMonth = (new Date().getMonth() + 1) % 12;
  return <div className="space-y-4">
    <PageHeader title={`توقع: ${d.medicine.name_ar}`} subtitle={d.run ? `النموذج محدّث في ${fmtDateTime(d.run.finished_at)} · سجل ${d.dataDays} يوماً` : 'لا يوجد تشغيل للتنبؤ'}
      actions={<>{d.branches.length > 1 && <select className="md-input w-auto" value={d.branchId ?? ''} onChange={(e) => setSp({ branchId: e.target.value })} aria-label="الفرع">{d.branches.map((b: any) => <option key={b.branch_id} value={b.branch_id}>{b.name_ar}</option>)}</select>}
        <Link to={`/inventory/${id}`} className="md-btn-secondary min-h-10 text-sm">بطاقة الدواء</Link>
        {can('procurement.request') && ro?.suggested > 0 && <button className="md-btn-primary min-h-10 text-sm" onClick={() => setPo(true)}><ShoppingCart size={16} />طلب {fmtQty(ro.suggested)} {d.medicine.unit}</button>}</>} />
    {!fc.length ? <Empty title="لا يوجد توقع لهذا الدواء في هذا الفرع" /> : <>
      {d.sufficiency !== 'strong' && <div className={`rounded-[12px] px-4 py-2.5 text-sm border ${d.sufficiency === 'insufficient' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}><InfoIcon size={15} className="inline ml-1" />{ex?.note}</div>}
      <div className="grid lg:grid-cols-[1.6fr_1fr] gap-4">
        <Section title="الاستهلاك الشهري والتوقع" actions={<StatusBadge map={SUFFICIENCY} value={d.sufficiency} />}>
          <ForecastChart history={hist} forecast={fc} />
          <div className="grid grid-cols-3 gap-2 mt-3">{fc.map((f: any) => <div key={f.m} className="rounded-[12px] bg-sand/60 p-3 text-center"><div className="text-xs text-slate">{mName(f.m)}</div><div className="font-display font-semibold text-xl">{fmtQty(Math.round(f.yhat))}</div>
            <div className="text-[11px] text-slate">90%: {fmtQty(Math.round(f.lo))} – {fmtQty(Math.round(f.hi))}</div></div>)}</div></Section>
        <Section title="توصية الطلب">{ro ? <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-slate">الاستهلاك اليومي المتوقع</span><b>{fmtQty(Math.round((fc[0].yhat / 30) * 10) / 10)}</b></div>
          <div className="flex justify-between"><span className="text-slate">المتاح الآن (بعد المحجوز والمنتهي)</span><b>{fmtQty(d.available)}</b></div>
          <div className="flex justify-between"><span className="text-slate">تحت الطلب (لم يصل)</span><b>{fmtQty(d.onOrder)}</b></div>
          <div className="flex justify-between"><span className="text-slate">مدة التوريد</span><b>{d.leadTime} يوم</b></div>
          <div className="flex justify-between"><span className="text-slate">مستوى الخدمة (z)</span><b>{Math.round(d.serviceLevel * 100)}% ({ro.z})</b></div>
          <div className="flex justify-between"><span className="text-slate">مخزون الأمان</span><b>{fmtQty(ro.safety)}</b></div>
          <div className="flex justify-between"><span className="text-slate">نقطة إعادة الطلب</span><b>{fmtQty(ro.reorderPoint)}</b></div>
          <div className="flex justify-between"><span className="text-slate">المستوى المستهدف (التوريد + 30 يوماً)</span><b>{fmtQty(ro.target)}</b></div>
          <div className={`rounded-[12px] px-3 py-2 mt-2 ${ro.suggested ? 'bg-ink-800 text-white' : 'bg-mint-50 text-mint-800'}`}>{ro.suggested ? `الكمية المقترحة: ${fmtQty(ro.suggested)} ${d.medicine.unit}` : 'المخزون الحالي يكفي فوق نقطة إعادة الطلب'}</div>
          <p className="text-xs text-slate">{ro.formula}</p></div> : <p className="text-sm text-slate">لا توجد بيانات كافية.</p>}</Section></div>
      <div className="grid lg:grid-cols-2 gap-4">
        <Section title="كيف اختيرت الطريقة؟">
          <p className="text-sm mb-3">الطريقة المختارة: <b>{d.label}</b>{ex?.mape !== null && ex?.mape !== undefined && <> · خطأ الاختبار الرجعي <b>{ex.mape}%</b></>}</p>
          {ex?.candidates?.length > 0 && <Table head={['الطريقة المرشحة', 'MAPE (آخر 3 أشهر محجوبة)']}>{ex.candidates.map((c: any) => <tr key={c.method} className={c.method === d.method ? 'bg-mint-50/60' : ''}><td className="px-3 py-2">{c.label}{c.method === d.method && ' ✓'}</td><td className="px-3 py-2">{c.mape === null ? 'لا تكفي البيانات' : `${c.mape}%`}</td></tr>)}</Table>}
          <p className="text-xs text-slate mt-3">تُدرَّب كل طريقة على البيانات باستثناء آخر الأشهر ثم تُقارن بالاستهلاك الفعلي، وتُختار الأقل خطأً. فترة الثقة من تشتت أخطاء النموذج داخل العينة. لا يُفترض أن الدواء موسمي إلا إذا أثبت السجل ذلك.</p>
        </Section>
        <Section title="الموسمية">{d.seasonal ? <>
          <p className="text-sm mb-3">{d.seasonal.is_seasonal ? <>نمط موسمي واضح (قوة {Math.round(Number(d.seasonal.seasonality_strength) * 100)}%) من {d.seasonal.years_of_data} سنة بيانات.</> : <>لا يظهر نمط موسمي كافٍ (قوة {Math.round(Number(d.seasonal.seasonality_strength) * 100)}%).</>}
            {d.seasonal.is_seasonal && Number(d.seasonal.month_indices[nextMonth]) >= 1.15 && <b className="text-amber-700"> الشهر القادم موسم مرتفع ({Math.round(Number(d.seasonal.month_indices[nextMonth]) * 100)}% من المتوسط).</b>}</p>
          <MiniBars values={d.seasonal.month_indices.map(Number)} labels={MONTHS} highlight={nextMonth} /><p className="text-xs text-slate mt-2">نسبة استهلاك كل شهر إلى المتوسط السنوي (100%).</p></> : <p className="text-sm text-slate">يتطلب حساب الموسمية 24 شهراً من البيانات على الأقل.</p>}</Section></div>
      {d.anomalies.length > 0 && <Section title="تنبيهات الاستهلاك غير المعتاد"><ul className="text-sm space-y-1">{d.anomalies.map((a: any) => <li key={a.id}>أسبوع {fmtDate(a.window_start)}: {fmtQty(a.observed_qty)} مقابل متوسط {fmtQty(a.baseline_mean)} (z = {a.z_score}) — {a.evidence?.rule}</li>)}</ul></Section>}
      <p className="text-xs text-slate">مصادر البيانات: {d.sources.join(' · ')}</p></>}
    {po && <PoEditor open={po} onClose={() => setPo(false)} initial={{ branchId: d.branchId, origin: 'forecast_suggestion', lines: [{ medicineId: d.medicine.id, name: d.medicine.name_ar, unit: d.medicine.unit, qty: String(ro.suggested), unitPrice: '',
      basis: { formula: ro.formula, target: ro.target, available: d.available, on_order: d.onOrder, safety: ro.safety, method: d.method } }] }} />}
  </div>;
}
