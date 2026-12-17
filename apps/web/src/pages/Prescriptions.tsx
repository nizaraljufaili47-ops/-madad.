import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, PageHeader, Pagination, StatCard, Table, Tabs, useApi, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtQty } from '../lib/format';
import { RX_CLASS } from '../lib/labels';

const TABS = [{ value: 'prescription', label: 'تحتاج وصفة طبية' }, { value: 'otc', label: 'بدون وصفة' }, { value: 'controlled', label: 'أدوية مراقبة' }, { value: 'log', label: 'سجل الصرف بوصفة' }];

export function PrescriptionsPage() {
  const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') ?? 'prescription';
  const sum = useApi<any>(['rx-summary'], '/api/prescriptions/summary');
  const c = sum.data?.counts ?? {};
  return <div>
    <PageHeader title="الوصفات الطبية" subtitle="تصنيف كل دواء: يُصرف بوصفة طبية أو بدونها أو كدواء مراقب. الأدوية التي تحتاج وصفة لا يكتمل صرفها إلا برقم الوصفة واسم الطبيب الواصف" />
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
      <StatCard label="تحتاج وصفة طبية" value={fmtQty(c.prescription ?? 0)} hint="صنفاً" onClick={() => setSp({})} />
      <StatCard label="بدون وصفة (OTC)" value={fmtQty(c.otc ?? 0)} hint="صنفاً" tone="mint" onClick={() => setSp({ tab: 'otc' })} />
      <StatCard label="أدوية مراقبة" value={fmtQty(c.controlled ?? 0)} hint="وصفة خاصة + مرجع المريض" tone="red" onClick={() => setSp({ tab: 'controlled' })} />
      <StatCard label="صرف بوصفة (30 يوماً)" value={fmtQty(sum.data?.last30?.n ?? 0)} hint={`${fmtQty(sum.data?.last30?.qty ?? 0)} وحدة`} onClick={() => setSp({ tab: 'log' })} />
    </div>
    <Tabs value={tab} onChange={(v) => setSp(v === 'prescription' ? {} : { tab: v })} items={TABS.map((t) => ({ value: t.value, label: <>{t.label}{t.value !== 'log' && c[t.value] !== undefined && <span className="mr-1 text-xs text-slate">({c[t.value]})</span>}</> }))} />
    {tab === 'log' ? <RxLog /> : <MedList rxClass={tab} />}
  </div>;
}

function MedList({ rxClass }: { rxClass: string }) {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const [search, setSearch] = useState(''); const [deb, setDeb] = useState(''); const [page, setPage] = useState(1); const [branch, setBranch] = useState('');
  useEffect(() => { const t = setTimeout(() => { setDeb(search); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => setPage(1), [rxClass]);
  const q = useApi<any>(['rx-meds', rxClass, deb, page, branch], `/api/medicines${qs({ rxClass, search: deb, page, pageSize: 25, branchId: branch })}`);
  const change = useMutation({ mutationFn: ({ id, v }: { id: string; v: string }) => api(`/api/medicines/${id}/rx-class`, { method: 'PUT', body: { rxClass: v } }),
    onSuccess: (_r, v) => { qc.invalidateQueries({ queryKey: ['rx-meds'] }); qc.invalidateQueries({ queryKey: ['rx-summary'] }); toast('ok', `نُقل الدواء إلى «${RX_CLASS[v.v][0]}»`); },
    onError: (e) => toast('err', (e as Error).message) });
  const edit = can('inventory.manage_catalog');
  return <div>
    <div className="flex flex-wrap gap-2 mb-3"><div className="relative flex-1 min-w-52"><Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate" />
      <input className="md-input pr-9" placeholder="ابحث بالاسم التجاري أو العلمي أو الرمز" value={search} onChange={(e) => setSearch(e.target.value)} /></div><BranchSelect value={branch} onChange={(v) => { setBranch(v); setPage(1); }} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الدواء', 'الاسم العلمي', 'التصنيف', 'الشكل', 'المتاح للصرف', 'التصنيف']} empty={!q.data.items.length && <Empty title="لا توجد أدوية في هذا التصنيف" />}>
        {q.data.items.map((m: any) => <tr key={m.id}>
          <td className="px-3 py-2.5"><Link to={`/inventory/${m.id}`} className="font-medium hover:underline">{m.name_ar}</Link><div className="text-xs text-slate">{m.code}</div></td>
          <td className="px-3 py-2.5 text-slate" dir="ltr" style={{ textAlign: 'right' }}>{m.generic_name ?? '—'}</td><td className="px-3 py-2.5 text-slate">{m.category_name ?? '—'}</td>
          <td className="px-3 py-2.5 text-slate">{m.dosage_form}{m.strength ? ` · ${m.strength}` : ''}</td><td className="px-3 py-2.5">{fmtQty(m.qty_available)} {m.unit}</td>
          <td className="px-3 py-2.5">{edit ? <select className="md-input min-h-9 text-sm w-auto" value={m.rx_class} disabled={change.isPending} onChange={(e) => change.mutate({ id: m.id, v: e.target.value })} aria-label={`تصنيف ${m.name_ar}`}>
            {Object.entries(RX_CLASS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select> : <Badge tone={RX_CLASS[m.rx_class][1]}>{RX_CLASS[m.rx_class][0]}</Badge>}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} />
      {edit && <p className="text-xs text-slate mt-3">تغيير التصنيف يُسجل في سجل التدقيق باسمك. التصنيف المبدئي لأدوية العرض تقديري؛ راجعه وفق قائمة وزارة الصحة المعتمدة.</p>}</>}
  </div>;
}

function RxLog() {
  const [search, setSearch] = useState(''); const [branch, setBranch] = useState(''); const [cls, setCls] = useState(''); const [page, setPage] = useState(1);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const q = useApi<any>(['rx-log', search, branch, cls, page, from, to], `/api/prescriptions/log${qs({ search, branchId: branch, rxClass: cls, page, pageSize: 25, from, to })}`);
  return <div>
    <div className="flex flex-wrap gap-2 mb-3"><input className="md-input flex-1 min-w-48" placeholder="رقم الوصفة أو الطبيب أو الدواء أو مرجع المريض" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      <select className="md-input w-auto" value={cls} onChange={(e) => { setCls(e.target.value); setPage(1); }} aria-label="النوع"><option value="">كل الأنواع</option><option value="prescription">بوصفة</option><option value="controlled">مراقب</option></select>
      <input type="date" className="md-input w-auto" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="من" /><input type="date" className="md-input w-auto" value={to} onChange={(e) => setTo(e.target.value)} aria-label="إلى" />
      <BranchSelect value={branch} onChange={setBranch} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الوقت', 'الدواء', 'الكمية', 'رقم الوصفة', 'الطبيب الواصف', 'الجهة', 'تاريخ الوصفة', 'المريض', 'الفرع', 'الصيدلي']} empty={!q.data.items.length && <Empty title="لا يوجد صرف بوصفة" hint="يُسجل هنا كل صرف لدواء يحتاج وصفة، تلقائياً من نافذة الصرف" />}>
        {q.data.items.map((r: any) => <tr key={r.id}><td className="px-3 py-2.5 text-slate whitespace-nowrap">{fmtDateTime(r.created_at)}</td>
          <td className="px-3 py-2.5"><Link to={`/inventory/${r.medicine_id}`} className="hover:underline">{r.name_ar}</Link>{r.rx_class === 'controlled' && <Badge tone="red">مراقب</Badge>}</td>
          <td className="px-3 py-2.5 whitespace-nowrap">{fmtQty(r.qty)} {r.unit}</td><td className="px-3 py-2.5 font-medium" dir="ltr" style={{ textAlign: 'right' }}>{r.rx_number}</td><td className="px-3 py-2.5">{r.prescriber}</td>
          <td className="px-3 py-2.5 text-slate">{r.issuer ?? '—'}</td><td className="px-3 py-2.5 text-slate">{r.rx_date ? fmtDate(r.rx_date) : '—'}</td><td className="px-3 py-2.5 text-slate" dir="ltr" style={{ textAlign: 'right' }}>{r.patient_ref ?? '—'}</td>
          <td className="px-3 py-2.5 text-slate">{r.branch_name}</td><td className="px-3 py-2.5 text-slate">{r.dispensed_by_name}</td></tr>)}
      </Table><Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
  </div>;
}
