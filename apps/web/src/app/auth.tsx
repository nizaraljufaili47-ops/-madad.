import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionUser } from '@madad/shared';
import { api, ApiError } from '../lib/api';

interface AuthCtx { user: SessionUser | null; loading: boolean; can: (p: string) => boolean;
  login: (email: string, password: string) => Promise<void>; loginDemo: (email: string) => Promise<void>; logout: () => Promise<void>; switchInstitution: (id: string) => Promise<void> }
const Ctx = createContext<AuthCtx>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], retry: false, staleTime: 60_000,
    queryFn: async () => { try { return (await api<{ user: SessionUser }>('/api/auth/me')).user; }
      catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e; } } });
  // تحديث المستخدم دون مسح استعلام «me» نفسه (مسحه يفصل المراقب فلا تنتقل الواجهة بعد الدخول)
  const set = (u: SessionUser | null) => { qc.setQueryData(['me'], u); qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' }); };
  const value: AuthCtx = {
    user: me.data ?? null, loading: me.isLoading,
    can: (p) => !!me.data?.permissions.includes(p),
    login: async (email, password) => set((await api<{ user: SessionUser }>('/api/auth/login', { method: 'POST', body: { email, password } })).user),
    loginDemo: async (email) => set((await api<{ user: SessionUser }>('/api/auth/demo-login', { method: 'POST', body: { email } })).user),
    logout: async () => { await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {}); set(null); },
    switchInstitution: async (id) => set((await api<{ user: SessionUser }>('/api/auth/switch-institution', { method: 'POST', body: { institutionId: id } })).user),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useAuth = () => useContext(Ctx);
