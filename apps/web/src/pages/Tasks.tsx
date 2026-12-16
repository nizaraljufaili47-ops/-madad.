import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCheck, Clock } from 'lucide-react';
import { Badge, PageHeader, Table, Tabs, useApi } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { NOTE_KIND } from '../lib/labels';

const KIND: Record<string, string> = { disposal: 'تقرير تخلص', transfer: 'تحويل', purchase: 'شراء', count: 'جرد', storage: 'تخزين', recall: 'سحب', shift: 'مناوبة' };
const ago = (d: string) => { const h = Math.floor((Date.now() - new Date(d).getTime()) / 3600_000); return h < 1 ? 'الآن' : h < 24 ? `منذ ${h} ساعة` : `منذ ${Math.floor(h / 24)} يوم`; };

export function TaskList({ kinds, empty }: { kinds?: string[]; empty: string }) {
  const q = useApi<any>(['tasks'], '/api/tasks', { refetchInterval: 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const items = (q.data.items as any[]).filter((t) => !kinds || kinds.includes(t.kind));
  return <Table head={['الإجراء المطلوب', 'النوع', 'المرجع', 'الفرع', 'منذ', 'الموعد', '']} empty={!items.length && <Empty title={empty} hint="تظهر هنا العمليات التي تنتظر إجراءً منك حسب دورك وصلاحياتك" />}>
    {items.map((t, i) => <tr key={i} className={t.overdue ? 'bg-red-50/50' : ''}>
      <td className="px-3 py-2.5 font-medium">{t.overdue && <AlertTriangle size={15} className="inline text-red-600 ml-1" />}{t.title}</td>
      <td className="px-3 py-2.5"><Badge tone="ink">{KIND[t.kind] ?? t.kind}</Badge></td>
      <td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{t.ref}</td><td className="px-3 py-2.5 text-slate">{t.branch ?? '—'}</td>
      <td className="px-3 py-2.5 text-slate whitespace-nowrap"><Clock size={13} className="inline ml-1" />{ago(t.since)}</td>
      <td className="px-3 py-2.5 whitespace-nowrap">{t.due ? <span className={t.overdue ? 'text-red-700 font-medium' : 'text-slate'}>{fmtDateTime(t.due)}{t.overdue && ' (متأخر)'}</span> : '—'}</td>
      <td className="px-3 py-2.5"><Link to={t.link} className="md-btn-secondary min-h-9 text-sm">فتح</Link></td></tr>)}
  </Table>;
}

export function Notifications() {
  const [unread, setUnread] = useState(false);
  const qc = useQueryClient();
  const q = useApi<any>(['notif', 'list', unread], `/api/notifications?limit=100${unread ? '&unread=true' : ''}`);
  const read = useMutation({ mutationFn: (b: any) => api('/api/notifications/read', { method: 'POST', body: b }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notif'] }) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const tone = (s: string) => (s === 'critical' ? 'red' : s === 'warning' ? 'amber' : 'ink') as any;
  return <div>
    <div className="flex flex-wrap items-center gap-2 mb-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} className="size-4" />غير المقروءة فقط</label>
      <span className="text-sm text-slate">({q.data.unread} غير مقروء)</span><div className="flex-1" />
      <button className="md-btn-secondary min-h-9 text-sm" disabled={!q.data.unread} onClick={() => read.mutate({ all: true })}><CheckCheck size={16} />تعليم الكل كمقروء</button></div>
    {!q.data.items.length ? <Empty title="لا توجد إشعارات" /> : <ul className="md-card divide-y divide-line">{q.data.items.map((n: any) => <li key={n.id} className={`flex gap-3 px-4 py-3 ${n.read_at ? '' : 'bg-mint-50/40'}`}>
      <span className={`mt-1.5 size-2 rounded-full shrink-0 ${n.read_at ? 'bg-transparent' : 'bg-mint-500'}`} />
      <div className="flex-1 min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge tone={tone(n.severity)}>{NOTE_KIND[n.kind] ?? 'تنبيه'}</Badge><span className="font-medium">{n.title}</span></div>
        {n.body && <p className="text-sm text-slate mt-0.5">{n.body}</p>}<div className="text-xs text-slate mt-1">{fmtDateTime(n.created_at)}</div></div>
      <div className="flex flex-col gap-1 items-end">{n.link && <Link to={n.link} onClick={() => !n.read_at && read.mutate({ ids: [n.id] })} className="md-btn-secondary min-h-8 text-xs px-3">فتح</Link>}
        {!n.read_at && <button className="text-xs text-ink-500 hover:underline" onClick={() => read.mutate({ ids: [n.id] })}>تعليم كمقروء</button>}</div></li>)}</ul>}
  </div>;
}

export function TasksPage() {
  const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') ?? 'tasks';
  return <div><PageHeader title="المهام والإشعارات" subtitle="كل ما ينتظر إجراءً منك، والتنبيهات الآلية للنواقص والصلاحية والحرارة والسحب والموافقات" />
    <Tabs value={tab} onChange={(v) => setSp(v === 'tasks' ? {} : { tab: v })} items={[{ value: 'tasks', label: 'مهامي' }, { value: 'notifications', label: 'الإشعارات' }]} />
    {tab === 'tasks' ? <TaskList empty="لا توجد مهام بانتظارك" /> : <Notifications />}</div>;
}

export function Approvals() {
  return <div><PageHeader title="الموافقات والإجراءات" subtitle="المستندات التي تنتظر مراجعتك أو اعتمادك أو استلامك، مع التنبيه على المتأخر عن المدة المحددة" />
    <TaskList kinds={['disposal', 'transfer', 'purchase', 'count', 'storage']} empty="لا توجد موافقات بانتظارك" /></div>;
}
