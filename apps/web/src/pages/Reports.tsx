import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText, Printer, ArrowRight } from 'lucide-react';
import { BranchSelect, PageHeader, useApi, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { Logo } from '../components/Logo';
import { download, qs } from '../lib/api';
import { fmtDate, fmtDateTime, today } from '../lib/format';

export function Reports() {
  const [sp, setSp] = useSearchParams(); const key = sp.get('report');
  const cat = useApi<any>(['report-catalog'], '/api/reports/catalog');
  if (cat.isLoading) return <Loading />;
  if (cat.error) return <ErrorState message={(cat.error as Error).message} />;
  const items = cat.data.items as any[];
  if (key) return <ReportView def={items.find((i) => i.key === key)} onBack={() => setSp({})} />;
  const groups = [...new Set(items.map((i) => i.group))];
  return <div><PageHeader title="التقارير والإحصائيات" subtitle={`${items.length} تقريراً مرتبطة مباشرة بقاعدة البيانات: معاينة وطباعة PDF وتصدير Excel وCSV، مع التصفية بالتاريخ والفرع`} />
    <div className="space-y-6">{groups.map((g) => <section key={g}><h3 className="font-display font-semibold mb-3">{g}</h3>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{items.filter((i) => i.group === g).map((i) => <button key={i.key} onClick={() => setSp({ report: i.key })} className="md-card p-4 text-right hover:border-ink-200 transition-colors">
        <div className="font-medium">{i.title}</div><p className="text-xs text-slate mt-1">{i.desc}</p></button>)}</div></section>)}</div></div>;
}

function ReportView({ def, onBack }: { def: any; onBack: () => void }) {
  const toast = useToast(); const [sp] = useSearchParams();
  const [branch, setBranch] = useState(''); const [from, setFrom] = useState(sp.get('from') ?? today(-90)); const [to, setTo] = useState(sp.get('to') ?? today());
  const params = { branchId: branch, from: def?.period ? from : undefined, to: def?.period ? to : undefined };
  const q = useApi<any>(['report', def?.key, branch, from, to], def ? `/api/reports/center/${def.key}${qs(params)}` : null);
  const [busy, setBusy] = useState('');
  const get = async (f: string) => { setBusy(f); try { await download(`/api/reports/center/${def.key}${qs({ ...params, format: f })}`); } catch (e) { toast('err', (e as Error).message); } finally { setBusy(''); } };
  if (!def) return <Empty title="التقرير غير متاح لصلاحياتك" />;
  const d = q.data;
  return <div>
    <div className="no-print"><button className="text-sm text-ink-500 hover:underline mb-2 inline-flex items-center gap-1" onClick={onBack}><ArrowRight size={14} />كل التقارير</button>
      <PageHeader title={def.title} subtitle={def.desc} actions={<>
        <button className="md-btn-secondary min-h-10 text-sm" disabled={!d} onClick={() => window.print()}><Printer size={16} />طباعة / PDF</button>
        <button className="md-btn-primary min-h-10 text-sm" disabled={!!busy} onClick={() => get('xlsx')}><FileSpreadsheet size={16} />{busy === 'xlsx' ? 'جارٍ…' : 'Excel'}</button>
        <button className="md-btn-secondary min-h-10 text-sm" disabled={!!busy} onClick={() => get('csv')}><FileText size={16} />CSV</button></>} />
      <div className="flex flex-wrap gap-2 mb-4 items-center"><BranchSelect value={branch} onChange={setBranch} />
        {def.period && <><span className="text-sm text-slate">من</span><input type="date" className="md-input w-auto" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /><span className="text-sm text-slate">إلى</span><input type="date" className="md-input w-auto" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></>}</div></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <div className="print-only mb-4"><div className="flex items-center justify-between border-b-2 border-ink-800 pb-3"><Logo className="h-10" /><div className="text-left text-sm"><div className="font-semibold">{d.institution}</div><div>{d.branch}</div></div></div>
        <h2 className="font-display text-lg font-semibold mt-3">{d.title}</h2><p className="text-xs">{d.period ? `الفترة ${fmtDate(d.period.from)} – ${fmtDate(d.period.to)} · ` : ''}صدر {fmtDateTime(d.generatedAt)}</p></div>
      <p className="text-sm text-slate mb-2 no-print">{d.total} سطراً · {d.branch}{d.period ? ` · ${fmtDate(d.period.from)} – ${fmtDate(d.period.to)}` : ''}{d.total > d.rows.length && ` (يُعرض أول ${d.rows.length}؛ التصدير يشمل الكل)`}</p>
      {!d.rows.length ? <Empty title="لا توجد بيانات للفترة أو الفرع المحدد" /> : <div className="md-card overflow-x-auto"><table className="w-full text-sm"><thead className="bg-sand/60 text-slate text-xs"><tr>{d.columns.map((c: any) => <th key={c.key} className="text-right font-medium px-3 py-2.5 whitespace-nowrap">{c.header}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">{d.rows.map((r: any, i: number) => <tr key={i}>{d.columns.map((c: any) => <td key={c.key} className="px-3 py-2 whitespace-nowrap">{r[c.key] === null || r[c.key] === undefined ? '—' : String(r[c.key])}</td>)}</tr>)}</tbody></table></div>}</>}
  </div>;
}
