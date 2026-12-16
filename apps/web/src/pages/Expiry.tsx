import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { Badge, BranchSelect, PageHeader, Pagination, Table, expiryTone, statusBadge, useApi, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { download, qs } from '../lib/api';
import { BUCKET_LABEL, daysLabel, fmtDate, fmtOMR, fmtQty } from '../lib/format';

const ORDER = ['all', 'expired', 'within_30', 'within_60', 'within_90', 'safe'];
export function Expiry() {
  const toast = useToast(); const [sp, setSp] = useSearchParams();
  const [bucket, setBucket] = useState(sp.get('bucket') ?? 'all'); const [branch, setBranch] = useState('');
  const [search, setSearch] = useState(''); const [deb, setDeb] = useState(''); const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setDeb(search); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setSp(bucket !== 'all' ? { bucket } : {}, { replace: true }); }, [bucket, setSp]);
  const q = useApi<any>(['expiry', bucket, branch, deb, page], `/api/expiry${qs({ bucket, branchId: branch, search: deb, page, pageSize: 30 })}`);
  const counts = Object.fromEntries((q.data?.counts ?? []).map((c: any) => [c.bucket, c]));
  const all = (q.data?.counts ?? []).reduce((s: number, c: any) => s + c.n, 0);
  return <div>
    <PageHeader title="متابعة الصلاحية" subtitle="الدفعات التي لها رصيد مرتبة بالأقرب انتهاءً. المنتهي والمعزول ممنوع صرفه تلقائياً"
      actions={<><button className="md-btn-secondary" onClick={() => download(`/api/reports/expiry${qs({ format: 'xlsx', branchId: branch, bucket: bucket === 'safe' ? 'all' : bucket })}`).catch((e) => toast('err', e.message))}><Download size={16} />Excel</button>
        <button className="md-btn-secondary" onClick={() => download(`/api/reports/expiry${qs({ format: 'csv', branchId: branch })}`).catch((e) => toast('err', e.message))}>CSV</button></>} />
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mb-4">
      {ORDER.map((b) => { const c = b === 'all' ? { n: all } : counts[b]; const tone = b === 'expired' ? 'border-red-300' : b === 'safe' ? 'border-mint-300' : b === 'all' ? 'border-ink-200' : 'border-amber-300';
        return <button key={b} onClick={() => { setBucket(b); setPage(1); }} className={`md-card p-3 text-right border-2 ${bucket === b ? tone : 'border-transparent'}`}>
          <div className="text-xs text-slate">{b === 'all' ? 'كل الدفعات' : BUCKET_LABEL[b]}</div><div className="font-display text-xl font-semibold">{c?.n ?? 0}</div>
          {c?.value !== undefined && <div className="text-xs text-slate">{fmtOMR(c.value)}</div>}</button>; })}
    </div>
    <div className="flex flex-wrap gap-2 mb-4"><input className="md-input flex-1 min-w-48" placeholder="ابحث برقم التشغيلة أو اسم الدواء أو الرمز" value={search} onChange={(e) => setSearch(e.target.value)} />
      <BranchSelect value={branch} onChange={(v) => { setBranch(v); setPage(1); }} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : <>
      <Table head={['الدواء', 'التشغيلة', 'تاريخ الانتهاء', 'المتبقي', 'الكمية', 'القيمة', 'الفرع / الموقع', 'الحالة']} empty={!q.data.items.length && <Empty title="لا دفعات في هذا التصنيف" />}>
        {q.data.items.map((b: any) => <tr key={b.batch_id + b.location_id}>
          <td className="px-3 py-2.5"><Link to={`/inventory/${b.medicine_id}`} className="font-medium hover:underline">{b.medicine_name}</Link><div className="text-xs text-slate">{b.code}</div></td>
          <td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{b.batch_no}</td>
          <td className="px-3 py-2.5"><Badge tone={expiryTone(b.days_left)}>{fmtDate(b.exp_date)}</Badge></td>
          <td className={`px-3 py-2.5 whitespace-nowrap ${b.days_left < 0 ? 'text-red-700 font-medium' : ''}`}>{daysLabel(b.days_left)}</td>
          <td className="px-3 py-2.5">{fmtQty(b.qty_on_hand)} <span className="text-xs text-slate">{b.unit}</span></td>
          <td className="px-3 py-2.5 text-slate whitespace-nowrap">{fmtOMR(Number(b.qty_on_hand) * Number(b.unit_cost ?? 0))}</td>
          <td className="px-3 py-2.5 text-xs text-slate">{b.branch_name}<div>{b.location_name}</div></td>
          <td className="px-3 py-2.5">{statusBadge(b.status) ?? (b.days_left < 0 ? <Badge tone="red">ممنوع الصرف</Badge> : <Badge tone="mint">صالحة</Badge>)}</td></tr>)}
      </Table><Pagination page={page} pageSize={30} total={q.data.total} onPage={setPage} />
      {bucket === 'expired' && q.data.total > 0 && <p className="text-sm text-slate mt-3">الدفعات المنتهية محجوبة عن الصرف تلقائياً. <Link to="/disposal/new" className="text-ink-500 hover:underline">أنشئ تقرير تخلص لها</Link>.</p>}</>}
  </div>;
}
