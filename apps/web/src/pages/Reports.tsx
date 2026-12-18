import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText, Printer, ArrowRight, Link2, Copy, Trash2, Download, RefreshCw } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BranchSelect, Field, FormError, Modal, PageHeader, useApi, useToast } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { Logo } from '../components/Logo';
import { api, ApiError, download, qs } from '../lib/api';
import { fmtDate, fmtDateTime, today } from '../lib/format';

export function Reports() {
  const [sp, setSp] = useSearchParams(); const key = sp.get('report');
  const cat = useApi<any>(['report-catalog'], '/api/reports/catalog');
  if (cat.isLoading) return <Loading />;
  if (cat.error) return <ErrorState message={(cat.error as Error).message} />;
  const items = cat.data.items as any[];
  if (key) return <ReportView def={items.find((i) => i.key === key)} onBack={() => setSp({})} />;
  const groups = [...new Set(items.map((i) => i.group))];
  return <div><PageHeader title="التقارير والإحصائيات" subtitle={`${items.length} تقريراً مرتبطة مباشرة بقاعدة البيانات: معاينة وطباعة PDF وتصدير Excel وCSV، مع التصفية بالتاريخ والفرع`}
      actions={<button className="md-btn-primary min-h-10 text-sm" onClick={() => setSp({ excel: '1' })}><FileSpreadsheet size={17} />ربط Excel</button>} />
    <ExcelLinks open={sp.get('excel') === '1'} onClose={() => setSp({})} reports={items} />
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

// ربط التقارير بملف Excel: مصنّف شامل، أو رابط مباشر يتحدّث داخل Excel
function ExcelLinks({ open, onClose, reports }: { open: boolean; onClose: () => void; reports: any[] }) {
  const toast = useToast(); const qc = useQueryClient();
  const links = useApi<any>(['excel-links'], open ? '/api/reports/excel-links' : null);
  const [wb, setWb] = useState({ branch: '', from: today(-90), to: today() }); const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ reportKey: 'inventory', branch: '', periodDays: '90' }); const [fresh, setFresh] = useState<string | null>(null);
  const create = useMutation({ mutationFn: () => api<any>('/api/reports/excel-links', { method: 'POST', body: { reportKey: f.reportKey, branchId: f.branch || null, periodDays: Number(f.periodDays) } }),
    onSuccess: (r) => { setFresh(window.location.origin + r.path); qc.invalidateQueries({ queryKey: ['excel-links'] }); } });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/api/reports/excel-links/${id}`, { method: 'DELETE' }), onSuccess: () => { toast('ok', 'أُلغي الرابط ولن يعمل في Excel بعد الآن'); qc.invalidateQueries({ queryKey: ['excel-links'] }); } });
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); toast('ok', 'نُسخ الرابط'); } catch { toast('err', 'انسخ الرابط يدوياً'); } };
  const getWb = async () => { setBusy(true); try { await download(`/api/reports/workbook${qs({ branchId: wb.branch, from: wb.from, to: wb.to })}`); } catch (e) { toast('err', (e as Error).message); } finally { setBusy(false); } };
  useEffect(() => { if (!open) { setFresh(null); create.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = reports.find((r) => r.key === f.reportKey);
  return <Modal open={open} onClose={onClose} title="ربط التقارير بملف Excel" wide>
    <div className="space-y-6">
      <section className="rounded-[16px] border border-line p-4">
        <h4 className="font-display font-semibold flex items-center gap-2"><Download size={18} className="text-mint-600" />مصنّف Excel شامل</h4>
        <p className="text-sm text-slate mt-1">ملف واحد فيه كل التقارير المسموحة لك ({reports.length}): ورقة لكل تقرير، وفهرس بروابط للتنقل بين الأوراق.</p>
        <div className="flex flex-wrap gap-2 items-center mt-3"><BranchSelect value={wb.branch} onChange={(v) => setWb({ ...wb, branch: v })} />
          <span className="text-sm text-slate">من</span><input type="date" className="md-input w-auto" value={wb.from} max={wb.to} onChange={(e) => setWb({ ...wb, from: e.target.value })} />
          <span className="text-sm text-slate">إلى</span><input type="date" className="md-input w-auto" value={wb.to} min={wb.from} onChange={(e) => setWb({ ...wb, to: e.target.value })} />
          <button className="md-btn-primary min-h-10 text-sm" disabled={busy} onClick={getWb}><FileSpreadsheet size={16} />{busy ? 'جارٍ التجهيز…' : 'تنزيل المصنّف'}</button></div>
      </section>
      <section className="rounded-[16px] border border-line p-4">
        <h4 className="font-display font-semibold flex items-center gap-2"><Link2 size={18} className="text-mint-600" />رابط مباشر يتحدّث داخل Excel</h4>
        <p className="text-sm text-slate mt-1">أنشئ رابطاً لتقرير، ثم في Excel: <b>البيانات ← من ويب</b> والصق الرابط. بعدها زر <b>تحديث الكل</b> <RefreshCw size={13} className="inline" /> يجلب آخر البيانات من المنصة دون تنزيل ملفات.</p>
        <form className="grid sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-end mt-3" onSubmit={(e) => { e.preventDefault(); setFresh(null); create.mutate(); }}>
          <Field label="التقرير"><select className="md-input w-full" value={f.reportKey} onChange={(e) => setF({ ...f, reportKey: e.target.value })}>{reports.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}</select></Field>
          <Field label="الفرع"><BranchSelect value={f.branch} onChange={(v) => setF({ ...f, branch: v })} /></Field>
          <Field label="الفترة">{sel?.period ? <select className="md-input" value={f.periodDays} onChange={(e) => setF({ ...f, periodDays: e.target.value })}>
            {[['30', 'آخر 30 يوماً'], ['90', 'آخر 90 يوماً'], ['180', 'آخر 6 أشهر'], ['365', 'آخر سنة']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select> : <span className="md-input inline-flex items-center text-slate text-sm">الوضع الحالي</span>}</Field>
          <button className="md-btn-primary min-h-11" disabled={create.isPending}><Link2 size={16} />إنشاء رابط</button></form>
        <FormError message={create.error ? (create.error as ApiError).message : null} />
        {fresh && <div className="mt-3 rounded-[14px] bg-mint-50 border border-mint-200 p-3">
          <p className="text-sm font-medium text-mint-800">الرابط جاهز. انسخه الآن، فلن يُعرض مرة أخرى:</p>
          <div className="flex gap-2 mt-2"><input readOnly dir="ltr" className="md-input flex-1 font-mono text-xs" value={fresh} onFocus={(e) => e.target.select()} aria-label="رابط Excel" />
            <button type="button" className="md-btn-secondary" onClick={() => copy(fresh)}><Copy size={16} />نسخ</button></div>
          <ol className="text-xs text-slate mt-2 list-decimal pr-5 space-y-0.5"><li>افتح Excel ← تبويب <b>البيانات</b> ← <b>من ويب</b>.</li><li>الصق الرابط ثم <b>موافق</b> ← <b>تحميل</b>.</li><li>لتحديث الأرقام لاحقاً: <b>تحديث الكل</b>.</li></ol>
          <p className="text-xs text-amber-700 mt-2">الرابط يعمل بصلاحياتك؛ لا تشاركه إلا مع من يحق له رؤية البيانات، وألغِه متى ما انتهيت.</p></div>}
        <div className="mt-4"><p className="text-sm font-medium mb-2">روابطي</p>
          {links.isLoading ? <p className="text-sm text-slate">جارٍ التحميل…</p> : !links.data?.items.length ? <p className="text-sm text-slate">لا توجد روابط بعد.</p> :
          <ul className="divide-y divide-line rounded-[12px] border border-line text-sm">{links.data.items.map((l: any) => <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <div className="flex-1 min-w-0"><div className="font-medium truncate">{l.title}{l.branch_name ? ` · ${l.branch_name}` : ''}</div>
              <div className="text-xs text-slate">أُنشئ {fmtDate(l.created_at)} · {l.last_used_at ? `آخر تحديث من Excel ${fmtDateTime(l.last_used_at)} (${l.use_count} مرة)` : 'لم يُستخدم بعد'}</div></div>
            {l.active ? <button className="md-btn-secondary min-h-8 text-xs text-red-700" disabled={revoke.isPending} onClick={() => revoke.mutate(l.id)}><Trash2 size={14} />إلغاء</button>
              : <span className="text-xs rounded-full bg-sand px-2 leading-6 text-slate">{l.revoked_at ? 'ملغى' : 'منتهٍ'}</span>}</li>)}</ul>}</div>
      </section>
    </div>
  </Modal>;
}
