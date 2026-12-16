import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Pencil, KeyRound, Unlock, Copy } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, Modal, PageHeader, Pagination, Table, Tabs, useApi, useToast } from '../components/ui';
import { ConfirmDialog, Section } from '../components/Doc';
import { Empty, ErrorState, Loading } from '../components/States';
import { api, ApiError, qs } from '../lib/api';
import { fmtDate, fmtDateTime, fmtOMR, fmtQty } from '../lib/format';
import { BRANCH_KIND, LOC_KIND, SECTOR } from '../lib/labels';

const useSave = () => { const qc = useQueryClient(); const toast = useToast();
  return async (fn: () => Promise<unknown>, keys: string[], ok = 'تم الحفظ') => { await fn(); keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast('ok', ok); }; };

// ================= المؤسسات والفروع =================
export function OrgPage() {
  const q = useApi<any>(['admin-org'], '/api/admin/org'); const { switchInstitution } = useAuth();
  const save = useSave(); const [inst, setInst] = useState<any>(null); const [br, setBr] = useState<any>(null); const [loc, setLoc] = useState<any>(null); const [dep, setDep] = useState<any>(null); const [newInst, setNewInst] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const d = q.data; const stat = (id: string) => d.stats.find((s: any) => s.branch_id === id) ?? {};
  return <div className="space-y-4">
    <PageHeader title="المؤسسات والفروع" subtitle="بيانات المؤسسة، الصيدليات والفروع والأقسام ومواقع التخزين، وإحصائيات مستقلة لكل فرع"
      actions={d.canCreateInstitution && <button className="md-btn-secondary" onClick={() => setNewInst(true)}><Plus size={18} />مؤسسة جديدة</button>} />
    <Section title={d.institution.name_ar} actions={<button className="md-btn-secondary min-h-9 text-sm" onClick={() => setInst({ nameAr: d.institution.name_ar, nameEn: d.institution.name_en ?? '', address: d.institution.address ?? '', phone: d.institution.phone ?? '', email: d.institution.email ?? '' })}><Pencil size={14} />تعديل</button>}>
      <div className="flex flex-wrap gap-2 text-sm"><Badge tone="ink">{SECTOR[d.institution.sector]}</Badge><Badge>{d.institution.code}</Badge>{d.institution.is_demo && <Badge tone="amber">تجريبية</Badge>}
        <span className="text-slate">{[d.institution.address, d.institution.phone, d.institution.email].filter(Boolean).join(' · ')}</span></div>
      {d.myInstitutions.length > 1 && <p className="text-xs text-slate mt-2">مؤسساتك: {d.myInstitutions.map((m: any) => <button key={m.id} className="hover:underline ml-2" onClick={() => switchInstitution(m.id)}>{m.name}</button>)}</p>}</Section>
    <Section title={`الفروع والصيدليات (${d.branches.length})`} actions={<button className="md-btn-primary min-h-9 text-sm" onClick={() => setBr({ code: '', nameAr: '', kind: 'pharmacy', parentId: '', governorate: '', wilayat: '', isActive: true })}><Plus size={16} />فرع</button>}>
      <Table head={['الفرع', 'الرمز', 'النوع', 'يتبع', 'الموقع', 'المستخدمون', 'قيمة المخزون', 'منتهٍ', 'صرف 30 يوماً', 'تقارير مفتوحة', '']}>
        {d.branches.map((b: any) => { const s = stat(b.id); return <tr key={b.id} className={b.is_active ? '' : 'opacity-60'}><td className="px-3 py-2.5 font-medium">{b.name_ar}{!b.is_active && <Badge>معطل</Badge>}</td><td className="px-3 py-2.5" dir="ltr" style={{ textAlign: 'right' }}>{b.code}</td>
          <td className="px-3 py-2.5 text-slate">{BRANCH_KIND[b.kind]}</td><td className="px-3 py-2.5 text-slate">{b.parent_name ?? '—'}</td><td className="px-3 py-2.5 text-slate text-xs">{[b.governorate, b.wilayat].filter(Boolean).join(' / ') || '—'}</td>
          <td className="px-3 py-2.5">{b.users}</td><td className="px-3 py-2.5 whitespace-nowrap">{fmtOMR(s.value)}</td><td className="px-3 py-2.5">{fmtQty(s.expired)}</td><td className="px-3 py-2.5">{s.dispenses_30d ?? 0}</td><td className="px-3 py-2.5">{s.open_reports ?? 0}</td>
          <td className="px-3 py-2.5"><button className="p-2 hover:bg-sand rounded-[10px]" aria-label="تعديل" onClick={() => setBr({ id: b.id, code: b.code, nameAr: b.name_ar, kind: b.kind, parentId: b.parent_id ?? '', governorate: b.governorate ?? '', wilayat: b.wilayat ?? '', isActive: b.is_active })}><Pencil size={15} /></button></td></tr>; })}</Table></Section>
    <div className="grid lg:grid-cols-[1.5fr_1fr] gap-4">
      <Section title="مواقع التخزين" actions={<button className="md-btn-secondary min-h-9 text-sm" onClick={() => setLoc({ branchId: d.branches[0]?.id, code: '', nameAr: '', kind: 'shelf', minTemp: '', maxTemp: '', sensorRef: '', departmentId: '', isActive: true })}><Plus size={16} />موقع</button>}>
        <Table head={['الموقع', 'الفرع', 'النوع', 'المدى °م', '']}>{d.locations.map((l: any) => <tr key={l.id} className={l.is_active ? '' : 'opacity-60'}><td className="px-3 py-2">{l.name_ar} <span className="text-xs text-slate" dir="ltr">{l.code}</span></td>
          <td className="px-3 py-2 text-slate">{d.branches.find((b: any) => b.id === l.branch_id)?.name_ar}</td><td className="px-3 py-2">{LOC_KIND[l.kind]}</td><td className="px-3 py-2">{l.min_temp_c !== null ? `${Number(l.min_temp_c)}–${Number(l.max_temp_c)}` : '—'}</td>
          <td className="px-3 py-2"><button className="p-2 hover:bg-sand rounded-[10px]" aria-label="تعديل" onClick={() => setLoc({ id: l.id, branchId: l.branch_id, code: l.code, nameAr: l.name_ar, kind: l.kind, minTemp: l.min_temp_c ?? '', maxTemp: l.max_temp_c ?? '', sensorRef: l.sensor_ref ?? '', departmentId: l.department_id ?? '', isActive: l.is_active })}><Pencil size={15} /></button></td></tr>)}</Table></Section>
      <Section title="الأقسام" actions={<button className="md-btn-secondary min-h-9 text-sm" onClick={() => setDep({ branchId: d.branches[0]?.id, nameAr: '' })}><Plus size={16} />قسم</button>}>
        {d.departments.length ? <ul className="divide-y divide-line text-sm">{d.departments.map((x: any) => <li key={x.id} className="py-2 flex items-center gap-2"><span className="flex-1">{x.name_ar} <span className="text-xs text-slate">· {d.branches.find((b: any) => b.id === x.branch_id)?.name_ar}</span></span>
          {!x.is_active && <Badge>معطل</Badge>}<button className="text-xs text-ink-500 hover:underline" onClick={() => save(() => api(`/api/admin/departments/${x.id}`, { method: 'PUT', body: { nameAr: x.name_ar, isActive: !x.is_active } }), ['admin-org'])}>{x.is_active ? 'تعطيل' : 'تفعيل'}</button></li>)}</ul> : <p className="text-sm text-slate">لا توجد أقسام.</p>}</Section></div>

    <FormDialog open={!!inst} title="بيانات المؤسسة" onClose={() => setInst(null)} onSave={() => save(() => api('/api/admin/institution', { method: 'PUT', body: inst }), ['admin-org'])}>
      {inst && <><Field label="الاسم بالعربية" required><input className="md-input" value={inst.nameAr} onChange={(e) => setInst({ ...inst, nameAr: e.target.value })} /></Field>
        <Field label="الاسم بالإنجليزية"><input className="md-input" dir="ltr" value={inst.nameEn} onChange={(e) => setInst({ ...inst, nameEn: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="الهاتف"><input className="md-input" dir="ltr" value={inst.phone} onChange={(e) => setInst({ ...inst, phone: e.target.value })} /></Field><Field label="البريد"><input className="md-input" dir="ltr" value={inst.email} onChange={(e) => setInst({ ...inst, email: e.target.value })} /></Field></div>
        <Field label="العنوان"><input className="md-input" value={inst.address} onChange={(e) => setInst({ ...inst, address: e.target.value })} /></Field></>}</FormDialog>
    <FormDialog open={!!br} title={br?.id ? 'تعديل الفرع' : 'فرع جديد'} onClose={() => setBr(null)} onSave={() => save(() => br.id ? api(`/api/admin/branches/${br.id}`, { method: 'PUT', body: { ...br, parentId: br.parentId || null } }) : api('/api/admin/branches', { method: 'POST', body: { ...br, parentId: br.parentId || null } }), ['admin-org', 'branches'])}>
      {br && <><div className="grid grid-cols-[1fr_120px] gap-3"><Field label="اسم الفرع" required><input className="md-input" value={br.nameAr} onChange={(e) => setBr({ ...br, nameAr: e.target.value })} /></Field><Field label="الرمز" required><input className="md-input" dir="ltr" value={br.code} onChange={(e) => setBr({ ...br, code: e.target.value })} /></Field></div>
        <div className="grid grid-cols-2 gap-3"><Field label="النوع"><select className="md-input" value={br.kind} onChange={(e) => setBr({ ...br, kind: e.target.value })}>{Object.entries(BRANCH_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="يتبع إدارة / فرع"><select className="md-input" value={br.parentId} onChange={(e) => setBr({ ...br, parentId: e.target.value })}><option value="">—</option>{d.branches.filter((b: any) => b.id !== br.id).map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
          <Field label="المحافظة"><input className="md-input" value={br.governorate} onChange={(e) => setBr({ ...br, governorate: e.target.value })} /></Field><Field label="الولاية"><input className="md-input" value={br.wilayat} onChange={(e) => setBr({ ...br, wilayat: e.target.value })} /></Field></div>
        {br.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={br.isActive} onChange={(e) => setBr({ ...br, isActive: e.target.checked })} />فرع نشط</label>}
        {!br.id && <p className="text-xs text-slate">يُنشأ للفرع تلقائياً موقعا «الرفوف الرئيسية» و«منطقة العزل».</p>}</>}</FormDialog>
    <FormDialog open={!!loc} title={loc?.id ? 'تعديل موقع التخزين' : 'موقع تخزين جديد'} onClose={() => setLoc(null)} onSave={() => save(() => { const body = { ...loc, minTemp: loc.minTemp === '' ? null : Number(loc.minTemp), maxTemp: loc.maxTemp === '' ? null : Number(loc.maxTemp), departmentId: loc.departmentId || null };
      return loc.id ? api(`/api/admin/locations/${loc.id}`, { method: 'PUT', body }) : api('/api/admin/locations', { method: 'POST', body }); }, ['admin-org', 'locations'])}>
      {loc && <><div className="grid grid-cols-2 gap-3"><Field label="الفرع"><select className="md-input" disabled={!!loc.id} value={loc.branchId} onChange={(e) => setLoc({ ...loc, branchId: e.target.value })}>{d.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
        <Field label="النوع"><select className="md-input" value={loc.kind} onChange={(e) => setLoc({ ...loc, kind: e.target.value })}>{Object.entries(LOC_KIND).filter(([k]) => k !== 'in_transit').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="الاسم" required><input className="md-input" value={loc.nameAr} onChange={(e) => setLoc({ ...loc, nameAr: e.target.value })} /></Field><Field label="الرمز" required><input className="md-input" dir="ltr" value={loc.code} onChange={(e) => setLoc({ ...loc, code: e.target.value })} /></Field>
        <Field label="أدنى حرارة °م"><input className="md-input" inputMode="decimal" value={loc.minTemp} onChange={(e) => setLoc({ ...loc, minTemp: e.target.value })} /></Field><Field label="أعلى حرارة °م"><input className="md-input" inputMode="decimal" value={loc.maxTemp} onChange={(e) => setLoc({ ...loc, maxTemp: e.target.value })} /></Field>
        <Field label="القسم"><select className="md-input" value={loc.departmentId} onChange={(e) => setLoc({ ...loc, departmentId: e.target.value })}><option value="">—</option>{d.departments.filter((x: any) => x.branch_id === loc.branchId).map((x: any) => <option key={x.id} value={x.id}>{x.name_ar}</option>)}</select></Field>
        <Field label="معرّف الحساس"><input className="md-input" dir="ltr" value={loc.sensorRef} onChange={(e) => setLoc({ ...loc, sensorRef: e.target.value })} /></Field></div>
        {loc.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={loc.isActive} onChange={(e) => setLoc({ ...loc, isActive: e.target.checked })} />موقع نشط</label>}</>}</FormDialog>
    <FormDialog open={!!dep} title="قسم جديد" onClose={() => setDep(null)} onSave={() => save(() => api('/api/admin/departments', { method: 'POST', body: dep }), ['admin-org'])}>
      {dep && <><Field label="الفرع"><select className="md-input" value={dep.branchId} onChange={(e) => setDep({ ...dep, branchId: e.target.value })}>{d.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field>
        <Field label="اسم القسم" required><input className="md-input" value={dep.nameAr} onChange={(e) => setDep({ ...dep, nameAr: e.target.value })} /></Field></>}</FormDialog>
    <NewInstitution open={newInst} onClose={() => setNewInst(false)} />
  </div>;
}

function NewInstitution({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { switchInstitution } = useAuth(); const toast = useToast();
  const [f, setF] = useState({ code: '', nameAr: '', sector: 'government', branchName: 'الصيدلية الرئيسية' });
  return <FormDialog open={open} title="إنشاء مؤسسة صحية جديدة" onClose={onClose} onSave={async () => { const r = await api<any>('/api/admin/institutions', { method: 'POST', body: f }); toast('ok', 'أُنشئت المؤسسة؛ جارٍ الانتقال إليها'); await switchInstitution(r.id); }}>
    <Field label="اسم المؤسسة" required><input className="md-input" value={f.nameAr} onChange={(e) => setF({ ...f, nameAr: e.target.value })} /></Field>
    <div className="grid grid-cols-2 gap-3"><Field label="الرمز (إنجليزي)" required><input className="md-input" dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
      <Field label="القطاع"><select className="md-input" value={f.sector} onChange={(e) => setF({ ...f, sector: e.target.value })}><option value="government">حكومي</option><option value="private">خاص</option></select></Field></div>
    <Field label="اسم الفرع الرئيسي"><input className="md-input" value={f.branchName} onChange={(e) => setF({ ...f, branchName: e.target.value })} /></Field>
    <p className="text-xs text-slate">تُنشأ المؤسسة ببيانات معزولة تماماً، وإعدادات افتراضية، وقالب موافقات مستقل قابل للتخصيص، وتُضاف أنت مديراً للنظام فيها.</p></FormDialog>;
}

function FormDialog({ open, title, onClose, onSave, children, wide }: { open: boolean; title: string; onClose: () => void; onSave: () => Promise<unknown>; children: React.ReactNode; wide?: boolean }) {
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setErr(null); }, [open]);
  return <Modal open={open} onClose={onClose} title={title} wide={wide}><form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setErr(null); setBusy(true); try { await onSave(); onClose(); } catch (x) { setErr(x instanceof ApiError ? x.message : 'تعذّر الحفظ'); } finally { setBusy(false); } }}>
    {children}<FormError message={err} /><div className="flex justify-end gap-2"><button type="button" className="md-btn-secondary" onClick={onClose}>إلغاء</button><button className="md-btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'حفظ'}</button></div></form></Modal>;
}

// ================= المستخدمون والصلاحيات =================
export function UsersPage() {
  const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') ?? 'users';
  const [search, setSearch] = useState(''); const q = useApi<any>(['admin-users', search], `/api/admin/users${qs({ search })}`);
  const br = useApi<any>(['branches'], '/api/org/branches'); const save = useSave(); const toast = useToast(); const { user } = useAuth();
  const [add, setAdd] = useState<any>(null); const [edit, setEdit] = useState<any>(null); const [role, setRole] = useState<any>(null); const [secret, setSecret] = useState<{ email: string; pw: string } | null>(null); const [reset, setReset] = useState<any>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={(q.error as Error).message} />;
  const roles = q.data.roles as any[]; const branches = br.data?.items ?? [];
  const modules = [...new Set((q.data.permissions as any[]).map((p) => p.module))];
  const MOD: Record<string, string> = { dashboard: 'اللوحة', inventory: 'المخزون', counts: 'الجرد', expiry: 'الصلاحية', barcode: 'الباركود', storage: 'التخزين', disposal: 'التخلص', procurement: 'الشراء', transfers: 'التحويل', recalls: 'السحب', shifts: 'المناوبات', forecast: 'التنبؤ', assistant: 'المساعد', reports: 'التقارير', tasks: 'المهام', org: 'المؤسسة', users: 'المستخدمون', settings: 'الإعدادات' };
  return <div>
    <PageHeader title="المستخدمون والصلاحيات" subtitle="إنشاء الحسابات وتحديد الدور والفرع لكل مستخدم، وأدوار مخصصة بصلاحيات محددة" actions={tab === 'users' ? <button className="md-btn-primary" onClick={() => setAdd({ email: '', fullName: '', phone: '', roleId: roles.find((r) => r.code === 'pharmacist')?.id, branchId: branches[0]?.id ?? '' })}><Plus size={18} />مستخدم</button>
      : <button className="md-btn-primary" onClick={() => setRole({ code: '', nameAr: '', permissions: [] })}><Plus size={18} />دور مخصص</button>} />
    <Tabs value={tab} onChange={(v) => setSp(v === 'users' ? {} : { tab: v })} items={[{ value: 'users', label: `المستخدمون (${q.data.items.length})` }, { value: 'roles', label: `الأدوار (${roles.length})` }]} />
    {tab === 'users' ? <>
      <input className="md-input max-w-md mb-3" placeholder="ابحث بالاسم أو البريد" value={search} onChange={(e) => setSearch(e.target.value)} />
      <Table head={['المستخدم', 'البريد', 'الأدوار والفروع', 'آخر دخول', 'الحالة', '']} empty={!q.data.items.length && <Empty title="لا يوجد مستخدمون" />}>
        {q.data.items.map((u: any) => { const active = u.memberships.some((m: any) => m.is_active); return <tr key={u.id} className={active ? '' : 'opacity-60'}>
          <td className="px-3 py-2.5 font-medium">{u.full_name_ar}{u.must_change_password && <div className="text-xs text-amber-700">بانتظار تغيير كلمة المرور</div>}</td><td className="px-3 py-2.5 text-slate" dir="ltr" style={{ textAlign: 'right' }}>{u.email}</td>
          <td className="px-3 py-2.5"><div className="flex flex-wrap gap-1">{u.memberships.map((m: any) => <Badge key={m.id} tone={m.is_active ? 'ink' : 'gray'}>{m.role_name}{m.branch_name ? ` · ${m.branch_name}` : ' · كل الفروع'}</Badge>)}</div></td>
          <td className="px-3 py-2.5 text-slate text-xs whitespace-nowrap">{u.last_login_at ? fmtDateTime(u.last_login_at) : 'لم يدخل'}</td>
          <td className="px-3 py-2.5">{u.locked ? <Badge tone="red">مقفل مؤقتاً</Badge> : active ? <Badge tone="mint">نشط</Badge> : <Badge>معطل</Badge>}</td>
          <td className="px-3 py-2.5 whitespace-nowrap"><button className="p-2 hover:bg-sand rounded-[10px]" aria-label="تعديل" title="تعديل" onClick={() => setEdit({ id: u.id, fullName: u.full_name_ar, phone: u.phone ?? '', memberships: u.memberships.map((m: any) => ({ id: m.id, roleId: m.role_id, branchId: m.branch_id ?? '', isActive: m.is_active })) })}><Pencil size={15} /></button>
            {u.id !== user!.id && <button className="p-2 hover:bg-sand rounded-[10px]" aria-label="إعادة تعيين كلمة المرور" title="إعادة تعيين كلمة المرور" onClick={() => setReset(u)}><KeyRound size={15} /></button>}
            {u.locked && <button className="p-2 hover:bg-sand rounded-[10px]" aria-label="فك القفل" title="فك القفل" onClick={() => save(() => api(`/api/admin/users/${u.id}/unlock`, { method: 'POST', body: {} }), ['admin-users'], 'فُك القفل')}><Unlock size={15} /></button>}</td></tr>; })}
      </Table></> :
      <div className="grid md:grid-cols-2 gap-3">{roles.map((r) => <div key={r.id} className="md-card p-4"><div className="flex items-center gap-2 mb-2"><b>{r.name_ar}</b><span className="text-xs text-slate" dir="ltr">{r.code}</span>{r.is_system ? <Badge>قياسي</Badge> : <Badge tone="mint">مخصص</Badge>}<div className="flex-1" />
        {r.editable && <button className="p-2 hover:bg-sand rounded-[10px]" aria-label="تعديل" onClick={() => setRole({ id: r.id, code: r.code, nameAr: r.name_ar, permissions: r.permissions })}><Pencil size={15} /></button>}</div>
        <div className="flex flex-wrap gap-1">{r.permissions.map((p: string) => <span key={p} className="text-[11px] rounded-full bg-sand px-2 py-0.5">{q.data.permissions.find((x: any) => x.code === p)?.name ?? p}</span>)}</div></div>)}</div>}

    <FormDialog open={!!add} title="مستخدم جديد" onClose={() => setAdd(null)} onSave={async () => { const r = await api<any>('/api/admin/users', { method: 'POST', body: { ...add, branchId: add.branchId || null } });
      if (r.temporaryPassword) setSecret({ email: add.email, pw: r.temporaryPassword }); else toast('ok', 'الحساب موجود مسبقاً وأُضيف لمؤسستك بكلمة مروره الحالية'); save(async () => {}, ['admin-users'], 'أُنشئ المستخدم'); }}>
      {add && <><Field label="الاسم الكامل" required><input className="md-input" value={add.fullName} onChange={(e) => setAdd({ ...add, fullName: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="البريد الإلكتروني" required><input className="md-input" dir="ltr" type="email" value={add.email} onChange={(e) => setAdd({ ...add, email: e.target.value })} /></Field><Field label="الهاتف"><input className="md-input" dir="ltr" value={add.phone} onChange={(e) => setAdd({ ...add, phone: e.target.value })} /></Field>
          <Field label="الدور" required><select className="md-input" value={add.roleId} onChange={(e) => setAdd({ ...add, roleId: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name_ar}</option>)}</select></Field>
          <Field label="الفرع" hint="«كل الفروع» لأدوار الإدارة"><select className="md-input" value={add.branchId} onChange={(e) => setAdd({ ...add, branchId: e.target.value })}><option value="">كل الفروع</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select></Field></div>
        <p className="text-xs text-slate">تُنشأ كلمة مرور مؤقتة تُعرض مرة واحدة، ويُطلب من المستخدم تغييرها عند أول دخول.</p></>}</FormDialog>
    <FormDialog open={!!edit} title="تعديل المستخدم" wide onClose={() => setEdit(null)} onSave={() => save(() => api(`/api/admin/users/${edit.id}`, { method: 'PUT', body: { ...edit, memberships: edit.memberships.map((m: any) => ({ ...m, branchId: m.branchId || null })) } }), ['admin-users'])}>
      {edit && <><div className="grid grid-cols-2 gap-3"><Field label="الاسم" required><input className="md-input" value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} /></Field><Field label="الهاتف"><input className="md-input" dir="ltr" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field></div>
        <div className="md-label">الأدوار في هذه المؤسسة</div>
        {edit.memberships.map((m: any, i: number) => <div key={i} className="grid grid-cols-[1fr_1fr_auto_auto] gap-2 items-center">
          <select className="md-input" value={m.roleId} onChange={(e) => setEdit({ ...edit, memberships: edit.memberships.map((x: any, j: number) => (j === i ? { ...x, roleId: e.target.value } : x)) })} aria-label="الدور">{roles.map((r) => <option key={r.id} value={r.id}>{r.name_ar}</option>)}</select>
          <select className="md-input" value={m.branchId} onChange={(e) => setEdit({ ...edit, memberships: edit.memberships.map((x: any, j: number) => (j === i ? { ...x, branchId: e.target.value } : x)) })} aria-label="الفرع"><option value="">كل الفروع</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select>
          <label className="flex items-center gap-1 text-sm"><input type="checkbox" className="size-4" checked={m.isActive} onChange={(e) => setEdit({ ...edit, memberships: edit.memberships.map((x: any, j: number) => (j === i ? { ...x, isActive: e.target.checked } : x)) })} />نشط</label>
          <button type="button" className="text-xs text-red-700" disabled={edit.memberships.length === 1} onClick={() => setEdit({ ...edit, memberships: edit.memberships.filter((_: any, j: number) => j !== i) })}>حذف</button></div>)}
        <button type="button" className="text-sm text-ink-500 hover:underline" onClick={() => setEdit({ ...edit, memberships: [...edit.memberships, { roleId: roles[0].id, branchId: '', isActive: true }] })}>+ إضافة دور</button>
        <p className="text-xs text-slate">إلغاء تفعيل كل الأدوار يعطّل الحساب في هذه المؤسسة ويُنهي جلساته.</p></>}</FormDialog>
    <FormDialog open={!!role} title={role?.id ? 'تعديل الدور' : 'دور مخصص جديد'} wide onClose={() => setRole(null)} onSave={() => save(() => role.id ? api(`/api/admin/roles/${role.id}`, { method: 'PUT', body: { nameAr: role.nameAr, permissions: role.permissions } }) : api('/api/admin/roles', { method: 'POST', body: role }), ['admin-users'])}>
      {role && <><div className="grid grid-cols-2 gap-3"><Field label="اسم الدور" required><input className="md-input" value={role.nameAr} onChange={(e) => setRole({ ...role, nameAr: e.target.value })} /></Field>
        <Field label="الرمز (إنجليزي صغير)" required><input className="md-input" dir="ltr" disabled={!!role.id} value={role.code} onChange={(e) => setRole({ ...role, code: e.target.value })} /></Field></div>
        <div className="grid sm:grid-cols-2 gap-3 max-h-[50dvh] overflow-y-auto">{modules.map((mod) => <fieldset key={mod} className="rounded-[12px] border border-line p-3"><legend className="text-sm font-medium px-1">{MOD[mod] ?? mod}</legend>
          {q.data.permissions.filter((p: any) => p.module === mod).map((p: any) => <label key={p.code} className="flex items-center gap-2 text-sm py-0.5"><input type="checkbox" className="size-4" checked={role.permissions.includes(p.code)}
            onChange={(e) => setRole({ ...role, permissions: e.target.checked ? [...role.permissions, p.code] : role.permissions.filter((x: string) => x !== p.code) })} />{p.name}</label>)}</fieldset>)}</div></>}</FormDialog>
    <ConfirmDialog open={!!reset} onClose={() => setReset(null)} title="إعادة تعيين كلمة المرور" text={`ستُنشأ كلمة مرور مؤقتة لـ ${reset?.full_name_ar} وتُنهى جلساته الحالية.`} confirmLabel="إعادة التعيين"
      onConfirm={async () => { const r = await api<any>(`/api/admin/users/${reset.id}/reset-password`, { method: 'POST', body: {} }); setSecret({ email: reset.email, pw: r.temporaryPassword }); }} />
    <Modal open={!!secret} onClose={() => setSecret(null)} title="كلمة المرور المؤقتة">{secret && <div className="space-y-3"><p className="text-sm">سلّمها للمستخدم بطريقة آمنة. لن تظهر مرة أخرى، وسيُطلب تغييرها عند أول دخول.</p>
      <div className="rounded-[12px] bg-sand p-3 text-sm"><div className="text-slate text-xs">البريد</div><div dir="ltr">{secret.email}</div><div className="text-slate text-xs mt-2">كلمة المرور</div><div dir="ltr" className="font-mono text-lg">{secret.pw}</div></div>
      <button className="md-btn-secondary" onClick={() => { navigator.clipboard?.writeText(secret.pw); toast('ok', 'نُسخت'); }}><Copy size={16} />نسخ</button></div>}</Modal>
  </div>;
}

// ================= الإعدادات =================
export function SettingsPage() {
  const { can } = useAuth(); const [sp, setSp] = useSearchParams();
  const items = [...(can('settings.manage') ? [{ value: 'general', label: 'إعدادات المؤسسة' }] : []), ...(can('workflows.manage') ? [{ value: 'workflow', label: 'سير الموافقات' }] : []), ...(can('audit.view') ? [{ value: 'audit', label: 'سجل التدقيق' }] : []), { value: 'account', label: 'حسابي' }];
  const tab = sp.get('tab') ?? items[0].value;
  return <div><PageHeader title="الإعدادات" subtitle="سياسات المؤسسة، تخصيص الموافقات، سجل التدقيق، وكلمة المرور" />
    <Tabs value={tab} onChange={(v) => setSp({ tab: v })} items={items} />
    {tab === 'general' ? <General /> : tab === 'workflow' ? <Workflow /> : tab === 'audit' ? <Audit /> : <ChangePassword />}</div>;
}

function General() {
  const q = useApi<any>(['admin-settings'], '/api/admin/settings'); const save = useSave(); const [f, setF] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const s = q.data?.settings; if (s) setF({ fefoPolicy: s.fefo_policy, expiryWarnDays: s.expiry_warn_days.join('، '), defaultLeadTimeDays: s.default_lead_time_days, serviceLevel: Number(s.service_level), deadStockDays: s.dead_stock_days }); }, [q.data]);
  if (!f) return <Loading />;
  return <form className="md-card p-5 space-y-4 max-w-2xl" onSubmit={async (e) => { e.preventDefault(); setErr(null);
    try { await save(() => api('/api/admin/settings', { method: 'PUT', body: { ...f, expiryWarnDays: String(f.expiryWarnDays).split(/[،,\s]+/).filter(Boolean).map(Number) } }), ['admin-settings']); } catch (x) { setErr((x as Error).message); } }}>
    <Field label="سياسة الصرف حسب الأقرب انتهاءً (FEFO)" hint="«إلزامي»: تجاوز الترتيب يحتاج صلاحية وسبباً موثقاً"><select className="md-input" value={f.fefoPolicy} onChange={(e) => setF({ ...f, fefoPolicy: e.target.value })}><option value="enforce">إلزامي</option><option value="suggest">مقترح فقط</option><option value="off">معطل</option></select></Field>
    <Field label="أيام التنبيه قبل الانتهاء" hint="مثال: 30، 60، 90"><input className="md-input" value={f.expiryWarnDays} onChange={(e) => setF({ ...f, expiryWarnDays: e.target.value })} /></Field>
    <div className="grid sm:grid-cols-3 gap-3"><Field label="مدة التوريد الافتراضية (يوم)"><input className="md-input" inputMode="numeric" value={f.defaultLeadTimeDays} onChange={(e) => setF({ ...f, defaultLeadTimeDays: e.target.value })} /></Field>
      <Field label="مستوى الخدمة" hint="لحساب مخزون الأمان (0.80–0.995)"><input className="md-input" inputMode="decimal" value={f.serviceLevel} onChange={(e) => setF({ ...f, serviceLevel: e.target.value })} /></Field>
      <Field label="الركود بعد (يوم بلا صرف)"><input className="md-input" inputMode="numeric" value={f.deadStockDays} onChange={(e) => setF({ ...f, deadStockDays: e.target.value })} /></Field></div>
    <FormError message={err} /><button className="md-btn-primary">حفظ الإعدادات</button></form>;
}

function Workflow() {
  const q = useApi<any>(['admin-wf'], '/api/admin/workflows'); const save = useSave(); const [steps, setSteps] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (q.data) setSteps(q.data.steps.map((s: any) => ({ code: s.code, nameAr: s.name_ar, actorRoleCode: s.actor_role_code, canReturn: s.can_return, canReject: s.can_reject, requiredDocuments: (s.required_documents ?? []).join('، '), slaHours: s.sla_hours ?? '' }))); }, [q.data]);
  if (q.isLoading) return <Loading />;
  const up = (i: number, k: string, v: any) => setSteps(steps.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  return <div className="space-y-3">
    <p className="text-sm text-slate">تخصيص مراحل تقرير التخلص لمؤسستك: من يراجع، من يعتمد، من يحيل، من يستلم، والمستندات المطلوبة قبل الإغلاق، والمدة المحددة لكل مرحلة. كل حفظ ينشئ إصداراً جديداً (الحالي: {q.data.template?.version})، والتقارير القائمة تكمل على إصدارها.</p>
    <div className="md-card overflow-x-auto"><table className="w-full text-sm"><thead className="bg-sand/60 text-xs text-slate"><tr>{['#', 'المرحلة', 'الدور المسؤول', 'إعادة', 'رفض', 'مستندات مطلوبة', 'المدة (ساعة)'].map((h) => <th key={h} className="text-right font-medium px-3 py-2">{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-line">{steps.map((s, i) => <tr key={s.code}><td className="px-3 py-2">{i + 1}</td><td className="px-3 py-2"><input className="md-input min-h-9" value={s.nameAr} onChange={(e) => up(i, 'nameAr', e.target.value)} /></td>
        <td className="px-3 py-2"><select className="md-input min-h-9" value={s.actorRoleCode} onChange={(e) => up(i, 'actorRoleCode', e.target.value)}>{q.data.roles.map((r: any) => <option key={r.code} value={r.code}>{r.name_ar}</option>)}</select></td>
        <td className="px-3 py-2 text-center"><input type="checkbox" className="size-4" checked={s.canReturn} onChange={(e) => up(i, 'canReturn', e.target.checked)} aria-label="يسمح بالإعادة" /></td>
        <td className="px-3 py-2 text-center"><input type="checkbox" className="size-4" checked={s.canReject} onChange={(e) => up(i, 'canReject', e.target.checked)} aria-label="يسمح بالرفض" /></td>
        <td className="px-3 py-2"><input className="md-input min-h-9" value={s.requiredDocuments} onChange={(e) => up(i, 'requiredDocuments', e.target.value)} placeholder="مفصولة بفاصلة" /></td>
        <td className="px-3 py-2"><input className="md-input min-h-9 w-20" inputMode="numeric" value={s.slaHours} onChange={(e) => up(i, 'slaHours', e.target.value)} /></td></tr>)}</tbody></table></div>
    <FormError message={err} />
    <button className="md-btn-primary" onClick={async () => { setErr(null); try { await save(() => api('/api/admin/workflows/disposal_report', { method: 'PUT', body: { steps: steps.map((s) => ({ ...s, requiredDocuments: String(s.requiredDocuments).split(/[،,]+/).map((x) => x.trim()).filter(Boolean), slaHours: s.slaHours === '' ? null : Number(s.slaHours) })) } }), ['admin-wf'], 'حُفظ إصدار جديد من سير الموافقات'); } catch (x) { setErr((x as Error).message); } }}>حفظ كإصدار جديد</button>
  </div>;
}

function Audit() {
  const [f, setF] = useState({ action: '', entityType: '', search: '', from: '', to: '' }); const [page, setPage] = useState(1); const [open, setOpen] = useState<any>(null);
  const q = useApi<any>(['audit', f, page], `/api/admin/audit${qs({ ...f, page, pageSize: 30 })}`);
  return <div>
    <div className="flex flex-wrap gap-2 mb-3"><select className="md-input w-auto" value={f.action} onChange={(e) => { setF({ ...f, action: e.target.value }); setPage(1); }} aria-label="الإجراء"><option value="">كل الإجراءات</option>{(q.data?.facets.actions ?? []).map((a: string) => <option key={a}>{a}</option>)}</select>
      <select className="md-input w-auto" value={f.entityType} onChange={(e) => { setF({ ...f, entityType: e.target.value }); setPage(1); }} aria-label="الكيان"><option value="">كل الكيانات</option>{(q.data?.facets.entities ?? []).map((a: string) => <option key={a}>{a}</option>)}</select>
      <input type="date" className="md-input w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="من" /><input type="date" className="md-input w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="إلى" />
      <input className="md-input flex-1 min-w-40" placeholder="ابحث باسم المستخدم أو المعرّف" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} /></div>
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} /> : <>
      <Table head={['الوقت', 'المستخدم', 'الإجراء', 'الكيان', 'المعرّف', 'IP', '']}>{q.data.items.map((a: any) => <tr key={a.id}><td className="px-3 py-2 whitespace-nowrap text-slate">{fmtDateTime(a.created_at)}</td><td className="px-3 py-2">{a.actor_name ?? '—'}</td>
        <td className="px-3 py-2"><Badge tone="ink">{a.action}</Badge></td><td className="px-3 py-2 text-slate">{a.entity_type}</td><td className="px-3 py-2 text-xs text-slate" dir="ltr" style={{ textAlign: 'right' }}>{String(a.entity_id ?? '').slice(0, 8)}</td>
        <td className="px-3 py-2 text-xs text-slate" dir="ltr" style={{ textAlign: 'right' }}>{a.ip ?? ''}</td><td className="px-3 py-2">{(a.before_data || a.after_data) && <button className="text-xs text-ink-500 hover:underline" onClick={() => setOpen(a)}>التفاصيل</button>}</td></tr>)}</Table>
      <Pagination page={page} pageSize={30} total={q.data.total} onPage={setPage} /></>}
    <Modal open={!!open} onClose={() => setOpen(null)} title="تفاصيل السجل" wide>{open && <div className="grid md:grid-cols-2 gap-3 text-xs">
      <div><div className="md-label">قبل</div><pre dir="ltr" className="bg-sand/60 rounded-[12px] p-3 overflow-auto max-h-96 whitespace-pre-wrap">{JSON.stringify(open.before_data, null, 2) ?? '—'}</pre></div>
      <div><div className="md-label">بعد</div><pre dir="ltr" className="bg-sand/60 rounded-[12px] p-3 overflow-auto max-h-96 whitespace-pre-wrap">{JSON.stringify(open.after_data, null, 2) ?? '—'}</pre></div></div>}</Modal>
  </div>;
}

export function ChangePassword({ forced }: { forced?: boolean }) {
  const toast = useToast(); const qc = useQueryClient(); const { user } = useAuth();
  const [f, setF] = useState({ current: '', next: '', confirm: '' }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  return <form className="md-card p-5 space-y-4 max-w-md" onSubmit={async (e) => { e.preventDefault(); setErr(null); if (f.next !== f.confirm) return setErr('كلمتا المرور الجديدتان غير متطابقتين');
    setBusy(true); try { await api('/api/auth/password', { method: 'POST', body: { current: f.current, next: f.next } }); toast('ok', 'تم تغيير كلمة المرور'); setF({ current: '', next: '', confirm: '' }); qc.invalidateQueries({ queryKey: ['me'] }); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'تعذّر التغيير'); } finally { setBusy(false); } }}>
    {forced && <p className="text-sm">مرحباً {user?.fullName}. لأمان حسابك، غيّر كلمة المرور المؤقتة قبل المتابعة.</p>}
    {user?.isDemo && !forced && <p className="text-xs text-amber-700">حسابات العرض التجريبي مشتركة؛ يُفضّل عدم تغيير كلمة مرورها.</p>}
    <Field label="كلمة المرور الحالية" required><input type="password" autoComplete="current-password" className="md-input" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
    <Field label="كلمة المرور الجديدة" required hint="10 أحرف على الأقل، حروف وأرقام"><input type="password" autoComplete="new-password" className="md-input" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
    <Field label="تأكيد كلمة المرور الجديدة" required><input type="password" autoComplete="new-password" className="md-input" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
    <FormError message={err} /><button className="md-btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'تغيير كلمة المرور'}</button></form>;
}
