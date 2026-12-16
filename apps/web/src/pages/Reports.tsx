import { useState } from 'react';
import { FileSpreadsheet, FileText, Printer } from 'lucide-react';
import { BranchSelect, PageHeader, useToast } from '../components/ui';
import { download, qs } from '../lib/api';
import { today } from '../lib/format';

export function Reports() {
  const toast = useToast(); const [branch, setBranch] = useState(''); const [from, setFrom] = useState(today(-30)); const [to, setTo] = useState(today());
  const [busy, setBusy] = useState(''); 
  const get = async (k: string, url: string) => { setBusy(k); try { await download(url); } catch (e) { toast('err', (e as Error).message); } finally { setBusy(''); } };
  const card = (k: string, title: string, desc: string, base: string, extra: Record<string, unknown> = {}, printPath?: string) =>
    <div className="md-card p-5 flex flex-col"><h3 className="font-display font-semibold">{title}</h3><p className="text-sm text-slate mt-1 mb-4 flex-1">{desc}</p>
      <div className="flex flex-wrap gap-2">
        <button className="md-btn-primary min-h-10 text-sm" disabled={!!busy} onClick={() => get(k + 'x', `${base}${qs({ format: 'xlsx', branchId: branch, ...extra })}`)}><FileSpreadsheet size={16} />{busy === k + 'x' ? 'جارٍ…' : 'Excel'}</button>
        <button className="md-btn-secondary min-h-10 text-sm" disabled={!!busy} onClick={() => get(k + 'c', `${base}${qs({ format: 'csv', branchId: branch, ...extra })}`)}><FileText size={16} />CSV</button>
        {printPath && <a className="md-btn-secondary min-h-10 text-sm" href={printPath}><Printer size={16} />عرض في المنصة</a>}</div></div>;
  return <div>
    <PageHeader title="التقارير والإحصائيات" subtitle="تقارير المرحلة الأولى. بقية التقارير الـ18 تُضاف مع وحداتها في المراحل التالية" actions={<BranchSelect value={branch} onChange={setBranch} />} />
    <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
      {card('inv', 'تقرير المخزون الحالي', 'كل دفعة لها رصيد: الدواء، التشغيلة، الانتهاء، الموقع، الكمية، التكلفة والقيمة.', '/api/reports/inventory', {}, '/inventory')}
      {card('exp', 'تقرير الصلاحية', 'الدفعات المنتهية والقريبة من الانتهاء خلال 30 و60 و90 يوماً مع قيمتها.', '/api/reports/expiry', {}, '/expiry')}
      <div className="md-card p-5 flex flex-col"><h3 className="font-display font-semibold">سجل حركة الأدوية</h3><p className="text-sm text-slate mt-1 mb-3">الاستلام والصرف والتسويات خلال الفترة المحددة، مع المستخدم والسبب.</p>
        <div className="flex gap-2 mb-4"><label className="text-xs text-slate flex-1">من<input type="date" className="md-input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-xs text-slate flex-1">إلى<input type="date" className="md-input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label></div>
        <div className="flex gap-2 mt-auto"><button className="md-btn-primary min-h-10 text-sm" disabled={!!busy} onClick={() => get('mvx', `/api/reports/movements${qs({ format: 'xlsx', branchId: branch, from, to })}`)}><FileSpreadsheet size={16} />Excel</button>
          <button className="md-btn-secondary min-h-10 text-sm" disabled={!!busy} onClick={() => get('mvc', `/api/reports/movements${qs({ format: 'csv', branchId: branch, from, to })}`)}><FileText size={16} />CSV</button></div></div>
    </div>
    <p className="text-xs text-slate mt-4">ملفات Excel تُفتح من اليمين لليسار مع عناوين مثبتة ومرشحات. ملفات CSV متوافقة مع Excel بالعربية (UTF-8).</p>
  </div>;
}
