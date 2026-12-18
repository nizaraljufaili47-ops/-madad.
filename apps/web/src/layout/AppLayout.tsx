import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Menu, X, LogOut, ChevronDown, KeyRound } from 'lucide-react';
import { Bell } from '../components/Bell';
import { NAV, RELEASED_PHASE, canSee } from '@madad/shared';
import { useAuth } from '../app/auth';
import { Logo } from '../components/Logo';
import { Icon } from '../components/Icon';
import { AssistantWidget } from '../components/AssistantWidget';


export function AppLayout() {
  const { user, logout, switchInstitution } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const items = NAV.filter((n) => canSee(n, user!.permissions));
  const current = NAV.find((n) => (n.path === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.path))) ?? (loc.pathname === '/account' ? { label: 'حسابي' } : undefined);
  const insts = [...new Map(user!.memberships.map((m) => [m.institutionId, m.institutionName])).entries()];
  const roles = user!.memberships.filter((m) => m.institutionId === user!.institution?.id);

  const sidebar = (
    <nav aria-label="القائمة الرئيسية" className="flex h-full flex-col bg-sand">
      <div className="flex items-center justify-between px-5 pt-5 pb-4">
        <Logo className="h-9 w-auto" />
        <button className="lg:hidden p-2 rounded-[12px] hover:bg-white" onClick={() => setOpen(false)} aria-label="إغلاق القائمة"><X size={20} /></button>
      </div>
      <ul className="flex-1 overflow-y-auto px-3 pb-4 space-y-0.5">
        {items.map((n) => (
          <li key={n.key}>
            <NavLink to={n.path} end={n.path === '/'} onClick={() => setOpen(false)}
              className={({ isActive }) => `flex items-center gap-3 rounded-[12px] px-3 min-h-10 text-[15px] transition-colors ${
                isActive ? 'bg-ink-800 text-white' : 'text-ink-800 hover:bg-white'}`}>
              {({ isActive }) => (<>
                <Icon name={n.icon} className={isActive ? 'text-mint-400' : 'text-slate'} />
                <span className="flex-1">{n.label}</span>
                {n.phase > RELEASED_PHASE && (
                  <span title={`قيد التطوير — المرحلة ${n.phase}`} className={`grid place-items-center size-5 text-[11px] rounded-full ${isActive ? 'bg-ink-600 text-ink-100' : 'bg-white text-slate border border-line'}`}>{n.phase}</span>)}
              </>)}
            </NavLink>
          </li>))}
      </ul>
      <div className="border-t border-line px-5 py-3 text-xs text-slate">مَدَد · الإصدار 1.0<br />جميع الوحدات مفعّلة</div>
    </nav>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[272px_1fr]">
      <aside className="hidden lg:block sticky top-0 h-dvh border-l border-line">{sidebar}</aside>
      {open && (<div className="fixed inset-0 z-40 lg:hidden">
        <div className="absolute inset-0 bg-ink-900/40" onClick={() => setOpen(false)} />
        <div className="absolute inset-y-0 right-0 w-[86%] max-w-[300px] shadow-xl">{sidebar}</div></div>)}

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-canvas/95 backdrop-blur px-4 lg:px-8 h-16">
          <button className="lg:hidden p-2 -mr-2 rounded-[12px] hover:bg-white" onClick={() => setOpen(true)} aria-label="فتح القائمة"><Menu size={22} /></button>
          <h1 className="font-display font-semibold text-lg truncate">{current?.label ?? 'مَدَد'}</h1>
          <div className="flex-1" />
          {user!.institution?.isDemo && <span className="hidden sm:inline-flex items-center rounded-full bg-amber-50 text-amber-700 border border-amber-200 px-3 text-xs leading-6">بيانات تجريبية</span>}
          {insts.length > 1 ? (
            <label className="relative hidden md:block">
              <span className="sr-only">المؤسسة</span>
              <select className="md-input min-h-10 pl-8 appearance-none text-sm" value={user!.institution?.id}
                onChange={(e) => switchInstitution(e.target.value)}>
                {insts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate" />
            </label>
          ) : <span className="hidden md:block text-sm text-slate truncate max-w-64">{user!.institution?.name}</span>}
          <Bell />
          <div className="flex items-center gap-3 border-r border-line pr-3">
            <div className="hidden sm:block text-left leading-5">
              <div className="text-sm font-medium">{user!.fullName}</div>
              <div className="text-xs text-slate">{roles.map((r) => r.roleName + (r.branchName ? ` · ${r.branchName}` : '')).join('، ')}</div>
            </div>
            <NavLink to="/account" className="p-2 rounded-[12px] hover:bg-white text-slate hover:text-ink-800" aria-label="حسابي وكلمة المرور" title="حسابي وكلمة المرور"><KeyRound size={19} strokeWidth={1.75} /></NavLink>
            <button className="p-2 rounded-[12px] hover:bg-white text-slate hover:text-ink-800" onClick={logout} aria-label="تسجيل الخروج" title="تسجيل الخروج"><LogOut size={20} className="-scale-x-100" /></button>
          </div>
        </header>
        <main className="px-4 lg:px-8 py-6"><Outlet /></main>
        {user!.permissions.includes('assistant.use') && <AssistantWidget />}
      </div>
    </div>
  );
}
