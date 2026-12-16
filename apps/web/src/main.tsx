import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NAV } from '@madad/shared';
import './styles.css';
import { AuthProvider, useAuth } from './app/auth';
import { AppLayout } from './layout/AppLayout';
import { Login } from './pages/Login';
import { PhasePage } from './pages/PhasePage';
import { Loading } from './components/States';
import { ToastProvider } from './components/ui';
import { Dashboard } from './pages/Dashboard';
import { Inventory } from './pages/Inventory';
import { MedicineDetail } from './pages/MedicineDetail';
import { Movements, CountSheet } from './pages/Movements';
import { Expiry } from './pages/Expiry';
import { BarcodePage } from './pages/Barcode';
import { Storage } from './pages/Storage';
import { Reports } from './pages/Reports';

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return <AppLayout />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider><AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<Protected />}>
              <Route path="/" element={<Dashboard />} />
              <Route path="/inventory" element={<Inventory />} />
              <Route path="/inventory/:id" element={<MedicineDetail />} />
              <Route path="/movements" element={<Movements />} />
              <Route path="/movements/counts/:id" element={<CountSheet />} />
              <Route path="/expiry" element={<Expiry />} />
              <Route path="/barcode" element={<BarcodePage />} />
              <Route path="/storage" element={<Storage />} />
              <Route path="/reports" element={<Reports />} />
              {NAV.filter((n) => !['dashboard', 'inventory', 'movements', 'expiry', 'barcode', 'storage', 'reports'].includes(n.key))
                .map((n) => <Route key={n.key} path={`${n.path}/*`} element={<PhasePage />} />)}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider></ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
