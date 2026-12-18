import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { MessageCircle, X, Plus, Maximize2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { AssistantChat, loadConversation, type Msg } from './AssistantChat';

// اقتراحات حسب الصفحة الحالية
function startersFor(path: string): string[] {
  const base = ['اشرح هذه الصفحة'];
  if (path.startsWith('/inventory')) return [...base, 'وين مكان باراسيتامول؟', 'كيف أصرف دواء؟', 'ما النواقص الآن؟'];
  if (path.startsWith('/disposal')) return [...base, 'كيف أنشئ تقرير تخلص؟', 'ما تقارير التخلص المنتظرة؟'];
  if (path.startsWith('/reports')) return [...base, 'كيف أربط التقارير بملف Excel؟', 'جهز تقرير استهلاك الشهر'];
  if (path.startsWith('/expiry')) return [...base, 'ما الأدوية التي تنتهي خلال 30 يوماً؟'];
  if (path.startsWith('/pharmacy-3d')) return [...base, 'وين مكان أموكسيسيلين؟'];
  if (path.startsWith('/forecast') || path.startsWith('/waste')) return [...base, 'ما الأدوية المتوقع ارتفاع الطلب عليها؟', 'ما حجم الهدر هذا العام؟'];
  if (path.startsWith('/procurement')) return [...base, 'ماذا أطلب من المورد؟'];
  if (path.startsWith('/transfers')) return [...base, 'كيف أحوّل دواء لفرع آخر؟'];
  return [...base, 'ما مهامي المعلقة؟', 'ما الأدوية التي تنتهي خلال 30 يوماً؟', 'وين مكان باراسيتامول؟'];
}
const KEY = 'madad.assistant.conv';

// المساعد كأيقونة عائمة في كل صفحات المنصة
export function AssistantWidget() {
  const loc = useLocation(); const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [conv, setConvState] = useState<string | null>(() => { try { return sessionStorage.getItem(KEY); } catch { return null; } });
  const [msgs, setMsgs] = useState<Msg[]>([]); const [loaded, setLoaded] = useState(false);
  const setConv = (id: string | null) => { setConvState(id); try { id ? sessionStorage.setItem(KEY, id) : sessionStorage.removeItem(KEY); } catch { /* تخزين غير متاح */ } };
  useEffect(() => { if (open && conv && !loaded) loadConversation(conv).then(setMsgs).catch(() => setConv(null)).finally(() => setLoaded(true)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [open]);
  if (loc.pathname.startsWith('/assistant')) return null;
  return <>
    {open && <div role="dialog" aria-label="المساعد الذكي" className="fixed z-50 inset-0 sm:inset-auto sm:left-5 sm:bottom-24 sm:w-[400px] sm:h-[min(600px,calc(100dvh-140px))] bg-white sm:rounded-[20px] border border-line shadow-2xl flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 bg-ink-800 text-white px-4 h-14 shrink-0">
        <span className="grid place-items-center size-8 rounded-full bg-mint-400 text-ink-800"><MessageCircle size={17} /></span>
        <div className="flex-1 min-w-0"><p className="font-display font-semibold leading-5">المساعد الذكي</p><p className="text-[11px] text-ink-100 leading-4 truncate">يعرف كل صفحات المنصة وبياناتها ضمن صلاحياتك</p></div>
        <button className="p-2 rounded-[10px] hover:bg-white/10" onClick={() => { setConv(null); setMsgs([]); }} aria-label="محادثة جديدة" title="محادثة جديدة"><Plus size={18} /></button>
        <Link to={conv ? `/assistant?c=${conv}` : '/assistant'} onClick={() => setOpen(false)} className="p-2 rounded-[10px] hover:bg-white/10" aria-label="فتح بالحجم الكامل" title="فتح بالحجم الكامل"><Maximize2 size={17} /></Link>
        <button className="p-2 rounded-[10px] hover:bg-white/10" onClick={() => setOpen(false)} aria-label="إغلاق المساعد"><X size={19} /></button>
      </div>
      <AssistantChat compact conv={conv} setConv={(id) => setConv(id)} msgs={msgs} setMsgs={setMsgs} starters={startersFor(loc.pathname)} page={loc.pathname}
        onNavigate={() => { if (window.matchMedia('(max-width: 639px)').matches) setOpen(false); }}
        onNewConversation={() => qc.invalidateQueries({ queryKey: ['assistant', 'convs'] })} />
    </div>}
    <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'إغلاق المساعد الذكي' : 'فتح المساعد الذكي'} title="المساعد الذكي"
      className={`fixed z-50 left-5 bottom-5 size-14 rounded-full shadow-xl grid place-items-center transition-transform hover:scale-105 ${open ? 'bg-white text-ink-800 border border-line max-sm:hidden' : 'bg-ink-800 text-white'}`}>
      {open ? <X size={24} /> : <MessageCircle size={26} />}
      {!open && <span className="absolute -top-0.5 -right-0.5 size-4 rounded-full bg-mint-400 border-2 border-white" aria-hidden />}
    </button>
  </>;
}
