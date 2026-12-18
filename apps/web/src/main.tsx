import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './styles.css';
import { AuthProvider, useAuth } from './app/auth';
import { AppLayout } from './layout/AppLayout';
import { Login } from './pages/Login';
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
import { DisposalDetail, DisposalEditor, DisposalList } from './pages/Disposal';
import { Approvals, TasksPage } from './pages/Tasks';
import { TransferDetail, TransferList } from './pages/Transfers';
import { PoDetail, Procurement } from './pages/Procurement';
import { RecallDetail, RecallList } from './pages/Recalls';
import { ShiftDetail, ShiftList } from './pages/Shifts';
import { ForecastDetail, ForecastPage } from './pages/Forecast';
import { WastePage } from './pages/Waste';
import { PrescriptionsPage } from './pages/Prescriptions';
import { AssistantPage } from './pages/Assistant';
import { ChangePassword, OrgPage, SettingsPage, UsersPage } from './pages/Admin';
import { Logo } from './components/Logo';
const Pharmacy3DPage = lazy(() => import('./pages/Pharmacy3D').then((m) => ({ default: m.Pharmacy3DPage })));

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  // كلمة مرور مؤقتة: يجب تغييرها قبل استخدام المنصة
  if (user.mustChangePassword) return <div className="min-h-dvh grid place-items-center p-4"><div className="w-full max-w-md"><Logo className="h-10 mb-6" /><ChangePassword forced /></div></div>;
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
              <Route path="/pharmacy-3d" element={<Suspense fallback={<Loading />}><Pharmacy3DPage /></Suspense>} />
              <Route path="/movements" element={<Movements />} />
              <Route path="/movements/counts/:id" element={<CountSheet />} />
              <Route path="/expiry" element={<Expiry />} />
              <Route path="/barcode" element={<BarcodePage />} />
              <Route path="/storage" element={<Storage />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/disposal" element={<DisposalList />} />
              <Route path="/disposal/new" element={<DisposalEditor />} />
              <Route path="/disposal/:id/edit" element={<DisposalEditor />} />
              <Route path="/disposal/:id" element={<DisposalDetail />} />
              <Route path="/approvals" element={<Approvals />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/transfers" element={<TransferList />} />
              <Route path="/transfers/:id" element={<TransferDetail />} />
              <Route path="/procurement" element={<Procurement />} />
              <Route path="/procurement/:id" element={<PoDetail />} />
              <Route path="/recalls" element={<RecallList />} />
              <Route path="/recalls/:id" element={<RecallDetail />} />
              <Route path="/shifts" element={<ShiftList />} />
              <Route path="/shifts/:id" element={<ShiftDetail />} />
              <Route path="/forecast" element={<ForecastPage />} />
              <Route path="/forecast/:id" element={<ForecastDetail />} />
              <Route path="/waste" element={<WastePage />} />
              <Route path="/prescriptions" element={<PrescriptionsPage />} />
              <Route path="/assistant" element={<AssistantPage />} />
              <Route path="/org" element={<OrgPage />} />
              <Route path="/users" element={<UsersPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/account" element={<div><h2 className="font-display text-2xl font-semibold mb-5">حسابي</h2><ChangePassword /></div>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider></ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
