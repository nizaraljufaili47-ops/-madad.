import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { api } from '../lib/api';
import { Navigate } from 'react-router-dom';
import { Loader2, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useAuth } from '../app/auth';
import { ApiError } from '../lib/api';
import { Logo } from '../components/Logo';

export function Login() {
  const { user, login, loginDemo } = useAuth();
  const demo = useQuery({ queryKey: ['demo-accounts'], queryFn: () => api<{ enabled: boolean; items: { email: string; name: string; role: string; branch: string | null; institution: string }[] }>('/api/auth/demo-accounts'), staleTime: Infinity, retry: false });
  const [picking, setPicking] = useState(''); const [other, setOther] = useState(false);
  const quick = async (e: string) => { setError(null); setPicking(e); try { await loginDemo(e); } catch (err) { setError(err instanceof ApiError ? err.message : 'تعذّر الدخول'); } finally { setPicking(''); } };
  const hasDemo = !!demo.data?.enabled && demo.data.items.length > 0;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [show, setShow] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  if (user) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null); setBusy(true);
    try { await login(email.trim(), password); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'تعذّر تسجيل الدخول'); }
    finally { setBusy(false); }
  }

  return (
    <div className="min-h-dvh grid lg:grid-cols-[1fr_1.1fr]">
      <section className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-[420px]">
          <Logo className="h-11 w-auto mb-10" />
          <h2 className="font-display text-[32px] leading-tight font-semibold mb-2">تسجيل الدخول</h2>
          {hasDemo && !other ? <>
            <p className="text-slate mb-6">اختر الحساب للدخول مباشرة. نسخة عرض تجريبية ببيانات وهمية.</p>
            <ul className="space-y-2">{demo.data!.items.map((a) => <li key={a.email}>
              <button type="button" disabled={!!picking} onClick={() => quick(a.email)} className="w-full flex items-center gap-3 text-right rounded-[12px] border border-line bg-white px-4 py-3 hover:border-ink-300 hover:bg-sand/40 disabled:opacity-60">
                <span className="grid place-items-center size-10 rounded-full bg-ink-50 text-ink-700 font-display font-semibold shrink-0">{a.name.charAt(0)}</span>
                <span className="flex-1 min-w-0"><span className="block font-medium">{a.role}{demo.data!.items.filter((x) => x.role === a.role).length > 1 && a.institution !== demo.data!.items[0].institution && <span className="text-slate font-normal"> — {a.institution}</span>}</span><span className="block text-xs text-slate truncate">{a.name} · {a.branch ?? a.institution}</span></span>
                {picking === a.email ? <Loader2 size={18} className="animate-spin text-slate" /> : <ChevronLeft size={18} className="text-slate" />}</button></li>)}</ul>
            {error && <div role="alert" className="mt-4 rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
            <button type="button" className="mt-6 text-sm text-ink-500 hover:underline" onClick={() => setOther(true)}>الدخول بحساب آخر (بالبريد وكلمة المرور)</button>
          </> : <>
          <p className="text-slate mb-8">أدخل بيانات حسابك في المؤسسة الصحية.</p>
          <form onSubmit={submit} className="space-y-5" noValidate>
            <div>
              <label htmlFor="email" className="md-label">البريد الإلكتروني</label>
              <input id="email" type="email" dir="ltr" autoComplete="username" required className="md-input text-left"
                value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.om" />
            </div>
            <div>
              <label htmlFor="password" className="md-label">كلمة المرور</label>
              <div className="relative">
                <input id="password" type={show ? 'text' : 'password'} dir="ltr" autoComplete="current-password" required
                  className="md-input text-left pl-11" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 text-slate hover:text-ink-800">{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
              </div>
            </div>
            {error && <div role="alert" className="rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
            <button type="submit" className="md-btn-primary w-full" disabled={busy || !email || !password}>
              {busy && <Loader2 size={18} className="animate-spin" />}دخول</button>
          </form>
          {hasDemo && <button type="button" className="mt-6 text-sm text-ink-500 hover:underline" onClick={() => setOther(false)}>العودة لاختيار حساب تجريبي</button>}
          </>}
        </div>
      </section>
      <section className="hidden lg:flex relative overflow-hidden bg-ink-800 text-white items-center justify-center p-12">
        <div className="max-w-md">
          <Logo variant="horizontal-reversed" className="h-16 w-auto mb-12" />
          <p className="font-display text-[40px] leading-[1.3] font-semibold mb-6">نمدّ صيدليتك<br />بذكاء القرار.</p>
          <p className="text-ink-100 leading-8 mb-10">مخزون دوائي موثّق بالدفعة، متابعة للصلاحية قبل فوات الأوان، وتقارير تخلّص إلكترونية تمر بدورة اعتماد واضحة.</p>
          <div className="flex items-center gap-2 text-sm text-ink-200"><ShieldCheck size={18} className="text-mint-400" />دقة · استباق · استدامة</div>
        </div>
        <svg aria-hidden className="absolute -bottom-24 -left-24 opacity-[0.07]" width="420" height="420" viewBox="0 0 100 100">
          <rect x="10" y="20" width="80" height="40" rx="20" fill="none" stroke="#3CCB8F" strokeWidth="8" /></svg>
      </section>
    </div>
  );
}
