import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Send, Plus, Database } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { PageHeader, useApi } from '../components/ui';
import { Logo } from '../components/Logo';
import { api, ApiError, download } from '../lib/api';
import { fmtDateTime } from '../lib/format';

type Msg = { role: 'user' | 'assistant'; text: string; table?: { columns: string[]; rows: any[][] }; links?: { label: string; href: string }[]; sources?: string[]; suggestions?: string[]; at?: string };
const START = ['ما الأدوية التي ستنتهي خلال 60 يوماً؟', 'ما الأدوية دون الحد الأدنى؟', 'ما تقارير التخلص المنتظرة؟', 'ما قيمة الأدوية التي تم التخلص منها هذا الشهر؟',
  'ما الأدوية المتوقع ارتفاع الطلب عليها؟', 'اعرض طلبات الشراء غير المكتملة', 'جهز تقرير استهلاك الشهر', 'ما الأدوية الراكدة في هذا الفرع؟'];

export function AssistantPage() {
  const qc = useQueryClient(); const convs = useApi<any>(['assistant', 'convs'], '/api/assistant/conversations');
  const [conv, setConv] = useState<string | null>(null); const [msgs, setMsgs] = useState<Msg[]>([]); const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);
  const open = async (id: string) => { const d = await api<any>(`/api/assistant/conversations/${id}`); setConv(id);
    setMsgs(d.messages.map((m: any) => ({ role: m.role, text: m.content, table: m.tool_args?.table ?? undefined, links: m.tool_args?.links, suggestions: m.tool_args?.suggestions, sources: m.data_sources?.sources, at: m.data_sources?.at ?? m.created_at }))); };
  const ask = async (q: string) => { const message = q.trim(); if (!message || busy) return; setText(''); setMsgs((m) => [...m, { role: 'user', text: message }]); setBusy(true);
    try { const r = await api<any>('/api/assistant/ask', { method: 'POST', body: { message, conversationId: conv } }); if (!conv) { setConv(r.conversationId); qc.invalidateQueries({ queryKey: ['assistant', 'convs'] }); }
      setMsgs((m) => [...m, { role: 'assistant', text: r.text, table: r.table, links: r.links, sources: r.sources, suggestions: r.suggestions, at: r.at }]); }
    catch (e) { setMsgs((m) => [...m, { role: 'assistant', text: e instanceof ApiError ? e.message : 'تعذّر الحصول على إجابة' }]); } finally { setBusy(false); } };
  return <div>
    <PageHeader title="المساعد الذكي" subtitle="يجيب من بيانات مؤسستك مباشرة ضمن صلاحياتك ويذكر مصدر كل رقم. لا يقدم تشخيصاً أو توصيات علاجية ولا ينفذ عمليات" />
    <div className="grid lg:grid-cols-[240px_1fr] gap-4">
      <aside className="md-card p-3 h-fit lg:max-h-[70dvh] overflow-y-auto">
        <button className="md-btn-secondary w-full mb-2 min-h-10 text-sm" onClick={() => { setConv(null); setMsgs([]); }}><Plus size={16} />محادثة جديدة</button>
        <ul className="space-y-0.5 text-sm">{(convs.data?.items ?? []).map((c: any) => <li key={c.id}><button onClick={() => open(c.id)} className={`w-full text-right rounded-[10px] px-2 py-2 truncate ${conv === c.id ? 'bg-ink-800 text-white' : 'hover:bg-sand'}`}>{c.title}</button></li>)}</ul></aside>
      <section className="md-card flex flex-col min-h-[65dvh]">
        <div className="flex-1 overflow-y-auto p-4 space-y-4" aria-live="polite">
          {!msgs.length && <div className="text-center py-8"><Logo variant="symbol" className="h-12 mx-auto mb-3" /><p className="font-display font-semibold">كيف أساعدك اليوم؟</p>
            <div className="flex flex-wrap justify-center gap-2 mt-4 max-w-2xl mx-auto">{START.map((s) => <button key={s} onClick={() => ask(s)} className="rounded-full border border-line px-3 py-1.5 text-sm hover:bg-sand">{s}</button>)}</div></div>}
          {msgs.map((m, i) => <div key={i} className={`flex ${m.role === 'user' ? 'justify-start' : 'justify-end'}`}>
            <div className={`max-w-[92%] rounded-[16px] px-4 py-3 text-sm ${m.role === 'user' ? 'bg-ink-800 text-white' : 'bg-sand/70'}`}>
              <p className="whitespace-pre-wrap leading-7">{m.text}</p>
              {m.table && <div className="overflow-x-auto mt-2 bg-white rounded-[12px] border border-line"><table className="w-full text-xs"><thead className="bg-sand/60"><tr>{m.table.columns.map((c) => <th key={c} className="text-right font-medium px-2 py-1.5 whitespace-nowrap">{c}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">{m.table.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className="px-2 py-1.5">{c}</td>)}</tr>)}</tbody></table></div>}
              {m.links?.length ? <div className="flex flex-wrap gap-2 mt-2">{m.links.map((l) => l.href.startsWith('/api/') ? <button key={l.href} onClick={() => download(l.href)} className="md-btn-secondary min-h-8 text-xs px-3">{l.label}</button> : <Link key={l.href} to={l.href} className="md-btn-secondary min-h-8 text-xs px-3">{l.label}</Link>)}</div> : null}
              {m.suggestions?.length ? <div className="flex flex-wrap gap-2 mt-2">{m.suggestions.map((s) => <button key={s} onClick={() => ask(s)} className="rounded-full bg-white border border-line px-3 py-1 text-xs hover:bg-sand">{s}</button>)}</div> : null}
              {m.sources?.length ? <p className="text-[11px] text-slate mt-2 flex items-start gap-1"><Database size={12} className="mt-0.5 shrink-0" />المصدر: {m.sources.join('؛ ')}{m.at && ` · ${fmtDateTime(m.at)}`}</p> : null}</div></div>)}
          {busy && <div className="flex justify-end"><div className="rounded-[16px] bg-sand/70 px-4 py-3 text-sm text-slate">جارٍ البحث في البيانات…</div></div>}
          <div ref={end} /></div>
        <form className="border-t border-line p-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
          <input className="md-input flex-1" placeholder="اسأل عن الرصيد، الصلاحية، النواقص، التوقعات، التقارير…" value={text} onChange={(e) => setText(e.target.value)} maxLength={500} aria-label="سؤالك" />
          <button className="md-btn-primary" disabled={busy || !text.trim()} aria-label="إرسال"><Send size={18} className="-scale-x-100" /></button></form>
      </section></div>
  </div>;
}
