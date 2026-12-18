import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, PackagePlus, PackageMinus, Upload, Download, Search } from 'lucide-react';
import { useAuth } from '../app/auth';
import { Badge, BranchSelect, PageHeader, Pagination, Table, useApi, useToast, expiryTone } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { DispenseDialog, ImportDialog, MedicineDialog, ReceiveDialog } from '../components/StockDialogs';
import { download, qs } from '../lib/api';
import { fmtDate, fmtOMR, fmtQty } from '../lib/format';

const STATUS = [['all', 'الكل'], ['low', 'دون الحد الأدنى'], ['out', 'نفد'], ['expiring', 'تنتهي خلال 90 يوماً'], ['quarantined', 'به كمية معزولة']] as const;

export function Inventory() {
  const { can } = useAuth(); const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [search, setSearch] = useState(sp.get('search') ?? ''); const [debounced, setDebounced] = useState(search);
  const [status, setStatus] = useState(sp.get('status') ?? 'all'); const [branch, setBranch] = useState(''); const [cat, setCat] = useState('');
  const [sort, setSort] = useState('name'); const [page, setPage] = useState(1); const [dlg, setDlg] = useState('');
  useEffect(() => { const t = setTimeout(() => { setDebounced(search); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setSp(status !== 'all' ? { status } : {}, { replace: true }); }, [status, setSp]);
  const cats = useApi<{ items: { id: string; name_ar: string }[] }>(['categories'], '/api/categories');
  const q = useApi<any>(['medicines', debounced, status, branch, cat, sort, page], `/api/medicines${qs({ search: debounced, status, branchId: branch, categoryId: cat, sort, page, pageSize: 25 })}`);
  return <div>
    <PageHeader title="المخزون الدوائي" subtitle="الأرصدة محسوبة من الدفعات الفعلية في نطاق صلاحياتك"
      actions={<>
        {can('inventory.receive') && <button className="md-btn-secondary" onClick={() => setDlg('in')}><PackagePlus size={18} />استلام</button>}
        {can('inventory.dispense') && <button className="md-btn-confirm" onClick={() => setDlg('out')}><PackageMinus size={18} />صرف</button>}
        {can('inventory.manage_catalog') && <button className="md-btn-primary" onClick={() => setDlg('new')}><Plus size={18} />دواء جديد</button>}
      </>} />
    <div className="flex flex-wrap gap-2 mb-3">
      <div className="relative flex-1 min-w-56"><Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate" />
        <input className="md-input pr-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ابحث بالاسم أو الرمز أو الاسم العلمي أو الباركود" /></div>
      <BranchSelect value={branch} onChange={(v) => { setBranch(v); setPage(1); }} />
      <select className="md-input w-auto" value={cat} onChange={(e) => { setCat(e.target.value); setPage(1); }} aria-label="التصنيف"><option value="">كل التصنيفات</option>
        {cats.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name_ar}</option>)}</select>
      <select className="md-input w-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="الترتيب">
        <option value="name">ترتيب بالاسم</option><option value="qty">الأقل كمية</option><option value="expiry">الأقرب انتهاءً</option></select>
    </div>
    <div className="flex flex-wrap gap-2 mb-4">{STATUS.map(([v, l]) => <button key={v} onClick={() => { setStatus(v); setPage(1); }}
      className={`rounded-full px-3 min-h-9 text-sm border ${status === v ? 'bg-ink-800 text-white border-ink-800' : 'bg-white border-line hover:border-ink-200'}`}>{l}</button>)}
      <div className="flex-1" />
      {can('inventory.import_export') && <button className="md-btn-secondary min-h-9 text-sm" onClick={() => setDlg('import')}><Upload size={16} />استيراد</button>}
      {can('reports.view') && <button className="md-btn-secondary min-h-9 text-sm" onClick={() => download(`/api/reports/inventory${qs({ format: 'xlsx', branchId: branch })}`).catch((e) => toast('err', e.message))}><Download size={16} />Excel</button>}
      {can('reports.view') && <button className="md-btn-secondary min-h-9 text-sm" onClick={() => download(`/api/reports/inventory${qs({ format: 'csv', branchId: branch })}`).catch((e) => toast('err', e.message))}>CSV</button>}
    </div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : <>
      <Table head={['الدواء', 'التصنيف', 'مكان الرف', 'المتاح للصرف', 'الحد الأدنى', 'أقرب انتهاء', 'الدفعات', 'القيمة', '']}
        empty={!q.data.items.length && <Empty title="لا توجد أدوية مطابقة" hint={debounced ? 'جرّب كلمة بحث أخرى أو أزل المرشحات.' : 'أضف أول دواء أو استورد قائمة من Excel.'} />}>
        {q.data.items.map((m: any) => { const avail = Number(m.qty_available), min = Number(m.min_qty);
          const days = m.nearest_expiry ? Math.round((new Date(m.nearest_expiry).getTime() - Date.now()) / 86400_000) : null;
          return <tr key={m.id} className="hover:bg-sand/40">
            <td className="px-3 py-2.5"><Link to={`/inventory/${m.id}`} className="font-medium hover:underline">{m.name_ar}</Link>
              <div className="text-xs text-slate">{m.code} · {m.dosage_form}{m.strength ? ` · ${m.strength}` : ''}</div>{m.rx_class && m.rx_class !== 'prescription' && <span className={`inline-block mt-0.5 text-[11px] rounded-full px-2 ${m.rx_class === 'otc' ? 'bg-mint-50 text-mint-800' : 'bg-red-50 text-red-700'}`}>{m.rx_class === 'otc' ? 'بدون وصفة' : 'مراقب'}</span>}</td>
            <td className="px-3 py-2.5 text-slate whitespace-nowrap">{m.category_name ?? '—'}</td>
            <td className="px-3 py-2.5 whitespace-nowrap">{m.shelf ? <Link to={`/pharmacy-3d?medicine=${m.id}`} title="أظهره في الصيدلية ثلاثية الأبعاد" className="inline-flex items-center rounded-full bg-sand px-2.5 text-xs leading-6 font-medium hover:bg-ink-50" dir="ltr">{m.shelf}</Link> : <span className="text-xs text-slate">—</span>}</td>
            <td className="px-3 py-2.5 whitespace-nowrap"><b className={avail === 0 ? 'text-red-700' : avail <= min ? 'text-amber-700' : ''}>{fmtQty(avail)}</b> <span className="text-xs text-slate">{m.unit}</span>
              {Number(m.qty_quarantined) > 0 && <div className="text-xs text-red-700">معزول {fmtQty(m.qty_quarantined)}</div>}
              {Number(m.qty_expired) > 0 && <div className="text-xs text-red-700">منتهٍ {fmtQty(m.qty_expired)}</div>}</td>
            <td className="px-3 py-2.5 text-slate">{min ? fmtQty(min) : '—'}</td>
            <td className="px-3 py-2.5">{days === null ? '—' : <Badge tone={expiryTone(days)}>{fmtDate(m.nearest_expiry)}</Badge>}</td>
            <td className="px-3 py-2.5 text-slate">{m.batch_count}</td>
            <td className="px-3 py-2.5 text-slate whitespace-nowrap">{fmtOMR(m.stock_value)}</td>
            <td className="px-3 py-2.5"><Link to={`/inventory/${m.id}`} className="text-sm text-ink-500 hover:underline">التفاصيل</Link></td></tr>; })}
      </Table>
      <Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} /></>}
    <ReceiveDialog open={dlg === 'in'} onClose={() => setDlg('')} />
    <DispenseDialog open={dlg === 'out'} onClose={() => setDlg('')} />
    <MedicineDialog open={dlg === 'new'} onClose={() => setDlg('')} />
    <ImportDialog open={dlg === 'import'} onClose={() => setDlg('')} />
  </div>;
}
