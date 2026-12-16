import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell as BellIcon } from 'lucide-react';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { useApi } from './ui';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';

// جرس الإشعارات في الشريط العلوي: عدد غير المقروء وآخر الإشعارات
export function Bell() {
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null); const qc = useQueryClient();
  const q = useApi<any>(['notif', 'bell'], '/api/notifications?limit=8', { refetchInterval: 60_000 });
  const read = useMutation({ mutationFn: (b: any) => api('/api/notifications/read', { method: 'POST', body: b }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notif'] }) });
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const n = q.data?.unread ?? 0;
  return <div ref={box} className="relative">
    <button className="relative p-2 rounded-[12px] hover:bg-white text-slate hover:text-ink-800" onClick={() => setOpen(!open)} aria-label={`الإشعارات${n ? `، ${n} غير مقروء` : ''}`} aria-expanded={open}>
      <BellIcon size={20} strokeWidth={1.75} />{n > 0 && <span className="absolute -top-0.5 -left-0.5 min-w-5 h-5 px-1 rounded-full bg-red-600 text-white text-[11px] grid place-items-center">{n > 99 ? '99+' : n}</span>}</button>
    {open && <div className="absolute left-0 mt-2 w-[min(92vw,380px)] bg-white border border-line rounded-[16px] shadow-xl z-50">
      <div className="flex items-center justify-between px-4 h-12 border-b border-line"><b className="font-display">الإشعارات</b>{n > 0 && <button className="text-xs text-ink-500 hover:underline" onClick={() => read.mutate({ all: true })}>تعليم الكل كمقروء</button>}</div>
      <ul className="max-h-96 overflow-y-auto divide-y divide-line">{(q.data?.items ?? []).map((x: any) => <li key={x.id}>
        <Link to={x.link ?? '/tasks?tab=notifications'} onClick={() => { setOpen(false); if (!x.read_at) read.mutate({ ids: [x.id] }); }} className={`block px-4 py-2.5 hover:bg-sand/60 ${x.read_at ? '' : 'bg-mint-50/50'}`}>
          <div className={`text-sm ${x.read_at ? '' : 'font-medium'} ${x.severity === 'critical' ? 'text-red-700' : ''}`}>{x.title}</div>
          {x.body && <div className="text-xs text-slate truncate">{x.body}</div>}<div className="text-[11px] text-slate">{fmtDateTime(x.created_at)}</div></Link></li>)}
        {!q.data?.items?.length && <li className="px-4 py-6 text-center text-sm text-slate">لا توجد إشعارات</li>}</ul>
      <Link to="/tasks?tab=notifications" onClick={() => setOpen(false)} className="block text-center text-sm text-ink-500 py-2.5 border-t border-line hover:bg-sand/60">كل الإشعارات</Link></div>}
  </div>;
}
