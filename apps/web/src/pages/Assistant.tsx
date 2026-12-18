import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { PageHeader, useApi } from '../components/ui';
import { AssistantChat, loadConversation, type Msg } from '../components/AssistantChat';

const START = ['ما الأدوية التي ستنتهي خلال 60 يوماً؟', 'وين مكان باراسيتامول؟', 'ما الأدوية دون الحد الأدنى؟', 'ما تقارير التخلص المنتظرة؟', 'كيف أربط التقارير بملف Excel؟',
  'ما الأدوية المتوقع ارتفاع الطلب عليها؟', 'اعرض طلبات الشراء غير المكتملة', 'جهز تقرير استهلاك الشهر', 'ما الأدوية الراكدة في هذا الفرع؟'];

export function AssistantPage() {
  const qc = useQueryClient(); const convs = useApi<any>(['assistant', 'convs'], '/api/assistant/conversations');
  const [params] = useSearchParams();
  const [conv, setConv] = useState<string | null>(null); const [msgs, setMsgs] = useState<Msg[]>([]);
  const open = async (id: string) => { setMsgs(await loadConversation(id)); setConv(id); };
  useEffect(() => { const c = params.get('c'); if (c) open(c).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div>
    <PageHeader title="المساعد الذكي" subtitle="يجيب من بيانات مؤسستك مباشرة ضمن صلاحياتك ويذكر مصدر كل رقم، ويشرح أي صفحة أو عملية. متاح أيضاً من الأيقونة العائمة في كل صفحات المنصة. لا يقدم تشخيصاً أو توصيات علاجية ولا ينفذ عمليات" />
    <div className="grid lg:grid-cols-[240px_1fr] gap-4">
      <aside className="md-card p-3 h-fit lg:max-h-[70dvh] overflow-y-auto">
        <button className="md-btn-secondary w-full mb-2 min-h-10 text-sm" onClick={() => { setConv(null); setMsgs([]); }}><Plus size={16} />محادثة جديدة</button>
        <ul className="space-y-0.5 text-sm">{(convs.data?.items ?? []).map((c: any) => <li key={c.id}><button onClick={() => open(c.id)} className={`w-full text-right rounded-[10px] px-2 py-2 truncate ${conv === c.id ? 'bg-ink-800 text-white' : 'hover:bg-sand'}`}>{c.title}</button></li>)}</ul></aside>
      <section className="md-card flex flex-col min-h-[65dvh]">
        <AssistantChat conv={conv} setConv={setConv} msgs={msgs} setMsgs={setMsgs} starters={START} page="/assistant"
          onNewConversation={() => qc.invalidateQueries({ queryKey: ['assistant', 'convs'] })} />
      </section></div>
  </div>;
}
