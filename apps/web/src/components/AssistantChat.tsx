import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Send, Database } from 'lucide-react';
import { Logo } from './Logo';
import { api, ApiError, download } from '../lib/api';
import { fmtDateTime } from '../lib/format';

export type Msg = { role: 'user' | 'assistant'; text: string; table?: { columns: string[]; rows: any[][] }; links?: { label: string; href: string }[]; sources?: string[]; suggestions?: string[]; at?: string };

// واجهة المحادثة المشتركة بين صفحة المساعد والأيقونة العائمة
export function AssistantChat({ conv, setConv, msgs, setMsgs, starters, page, compact, onNavigate, onNewConversation }: {
  conv: string | null; setConv: (id: string) => void; msgs: Msg[]; setMsgs: React.Dispatch<React.SetStateAction<Msg[]>>;
  starters: string[]; page?: string; compact?: boolean; onNavigate?: () => void; onNewConversation?: (id: string) => void;
}) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null); const input = useRef<HTMLInputElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);
  useEffect(() => { if (compact) input.current?.focus(); }, [compact]);
  const ask = async (q: string) => {
    const message = q.trim(); if (!message || busy) return; setText(''); setMsgs((m) => [...m, { role: 'user', text: message }]); setBusy(true);
    try {
      const r = await api<any>('/api/assistant/ask', { method: 'POST', body: { message, conversationId: conv, page } });
      if (!conv) { setConv(r.conversationId); onNewConversation?.(r.conversationId); }
      setMsgs((m) => [...m, { role: 'assistant', text: r.text, table: r.table, links: r.links, sources: r.sources, suggestions: r.suggestions, at: r.at }]);
    } catch (e) { setMsgs((m) => [...m, { role: 'assistant', text: e instanceof ApiError ? e.message : 'تعذّر الحصول على إجابة' }]); }
    finally { setBusy(false); }
  };
  const pad = compact ? 'p-3 space-y-3' : 'p-4 space-y-4';
  return <>
    <div className={`flex-1 overflow-y-auto ${pad}`} aria-live="polite">
      {!msgs.length && <div className={`text-center ${compact ? 'py-4' : 'py-8'}`}>
        <Logo variant="symbol" className={`${compact ? 'h-9' : 'h-12'} mx-auto mb-3`} />
        <p className="font-display font-semibold">كيف أساعدك؟</p>
        {compact && <p className="text-xs text-slate mt-1">أجيب من بيانات المنصة، وأشرح أي صفحة أو عملية</p>}
        <div className={`flex flex-wrap justify-center gap-2 mt-4 ${compact ? '' : 'max-w-2xl mx-auto'}`}>{starters.map((s) => <button key={s} onClick={() => ask(s)} className={`rounded-full border border-line px-3 py-1.5 hover:bg-sand ${compact ? 'text-xs' : 'text-sm'}`}>{s}</button>)}</div></div>}
      {msgs.map((m, i) => <div key={i} className={`flex ${m.role === 'user' ? 'justify-start' : 'justify-end'}`}>
        <div className={`max-w-[92%] rounded-[16px] px-4 py-3 text-sm ${m.role === 'user' ? 'bg-ink-800 text-white' : 'bg-sand/70'}`}>
          <p className="whitespace-pre-wrap leading-7">{m.text}</p>
          {m.table && <div className="overflow-x-auto mt-2 bg-white rounded-[12px] border border-line"><table className="w-full text-xs"><thead className="bg-sand/60"><tr>{m.table.columns.map((c) => <th key={c} className="text-right font-medium px-2 py-1.5 whitespace-nowrap">{c}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{m.table.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className="px-2 py-1.5">{c}</td>)}</tr>)}</tbody></table></div>}
          {m.links?.length ? <div className="flex flex-wrap gap-2 mt-2">{m.links.map((l) => l.href.startsWith('/api/') ? <button key={l.href} onClick={() => download(l.href)} className="md-btn-secondary min-h-8 text-xs px-3">{l.label}</button>
            : <Link key={l.href} to={l.href} onClick={onNavigate} className="md-btn-secondary min-h-8 text-xs px-3">{l.label}</Link>)}</div> : null}
          {m.suggestions?.length ? <div className="flex flex-wrap gap-2 mt-2">{m.suggestions.map((s) => <button key={s} onClick={() => ask(s)} className="rounded-full bg-white border border-line px-3 py-1 text-xs hover:bg-sand">{s}</button>)}</div> : null}
          {m.sources?.length ? <p className="text-[11px] text-slate mt-2 flex items-start gap-1"><Database size={12} className="mt-0.5 shrink-0" />المصدر: {m.sources.join('؛ ')}{m.at && ` · ${fmtDateTime(m.at)}`}</p> : null}</div></div>)}
      {busy && <div className="flex justify-end"><div className="rounded-[16px] bg-sand/70 px-4 py-3 text-sm text-slate">جارٍ البحث في البيانات…</div></div>}
      <div ref={end} /></div>
    <form className={`border-t border-line flex gap-2 ${compact ? 'p-2' : 'p-3'}`} onSubmit={(e) => { e.preventDefault(); ask(text); }}>
      <input ref={input} className="md-input flex-1" placeholder={compact ? 'اسأل عن أي شيء في المنصة…' : 'اسأل عن الرصيد، مكان الدواء، الصلاحية، النواقص، التقارير، أو «كيف…؟»'} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} aria-label="سؤالك" />
      <button className="md-btn-primary" disabled={busy || !text.trim()} aria-label="إرسال"><Send size={18} className="-scale-x-100" /></button></form>
  </>;
}

export async function loadConversation(id: string): Promise<Msg[]> {
  const d = await api<any>(`/api/assistant/conversations/${id}`);
  return d.messages.map((m: any) => ({ role: m.role, text: m.content, table: m.tool_args?.table ?? undefined, links: m.tool_args?.links, suggestions: m.tool_args?.suggestions, sources: m.data_sources?.sources, at: m.data_sources?.at ?? m.created_at }));
}
