import type { Permission } from './permissions';
// القائمة الجانبية كما في القسم «رابعاً» من الوثيقة. phase = المرحلة التي تُبنى فيها الوحدة.
export interface NavItem { key: string; label: string; path: string; icon: string; permission: Permission | Permission[]; phase: number }
export const NAV: NavItem[] = [
  { key: 'dashboard', label: 'لوحة التحكم', path: '/', icon: 'home', permission: 'dashboard.view', phase: 1 },
  { key: 'inventory', label: 'المخزون الدوائي', path: '/inventory', icon: 'inventory', permission: 'inventory.view', phase: 1 },
  { key: 'pharmacy3d', label: 'الصيدلية ثلاثية الأبعاد', path: '/pharmacy-3d', icon: 'cube', permission: 'inventory.view', phase: 1 },
  { key: 'movements', label: 'حركة الأدوية والجرد', path: '/movements', icon: 'movements', permission: 'inventory.view', phase: 1 },
  { key: 'prescriptions', label: 'الوصفات الطبية', path: '/prescriptions', icon: 'prescription', permission: 'inventory.view', phase: 1 },
  { key: 'expiry', label: 'متابعة الصلاحية', path: '/expiry', icon: 'expiry', permission: 'expiry.view', phase: 1 },
  { key: 'barcode', label: 'إدارة الباركود', path: '/barcode', icon: 'barcode', permission: 'barcode.use', phase: 1 },
  { key: 'disposal', label: 'تقارير التخلص', path: '/disposal', icon: 'disposal', permission: ['disposal.create', 'disposal.review', 'disposal.approve', 'disposal.refer', 'disposal.receive', 'disposal.view_all'], phase: 2 },
  { key: 'approvals', label: 'الموافقات والإجراءات', path: '/approvals', icon: 'approvals', permission: 'tasks.view', phase: 2 },
  { key: 'transfers', label: 'التحويل بين الفروع', path: '/transfers', icon: 'branches', permission: ['transfers.request', 'transfers.approve', 'transfers.dispatch'], phase: 3 },
  { key: 'procurement', label: 'الشراء والتوريد', path: '/procurement', icon: 'supplier', permission: ['procurement.request', 'procurement.approve', 'procurement.receive', 'suppliers.manage'], phase: 3 },
  { key: 'recalls', label: 'المسحوبة والمسترجعة', path: '/recalls', icon: 'recall', permission: 'recalls.manage', phase: 3 },
  { key: 'storage', label: 'ظروف التخزين', path: '/storage', icon: 'thermometer', permission: ['storage.record', 'storage.assess'], phase: 1 },
  { key: 'shifts', label: 'تسليم المناوبات', path: '/shifts', icon: 'shift', permission: 'shifts.handover', phase: 3 },
  { key: 'forecast', label: 'التنبؤ بالاحتياجات', path: '/forecast', icon: 'forecast', permission: 'forecast.view', phase: 4 },
  { key: 'waste', label: 'الهدر والمخزون الراكد', path: '/waste', icon: 'savings', permission: 'forecast.view', phase: 4 },
  { key: 'assistant', label: 'المساعد الذكي', path: '/assistant', icon: 'capsule', permission: 'assistant.use', phase: 4 },
  { key: 'reports', label: 'التقارير والإحصائيات', path: '/reports', icon: 'reports', permission: 'reports.view', phase: 1 },
  { key: 'tasks', label: 'المهام والإشعارات', path: '/tasks', icon: 'alert-bell', permission: 'tasks.view', phase: 2 },
  { key: 'org', label: 'المؤسسات والفروع', path: '/org', icon: 'branches', permission: 'org.manage', phase: 5 },
  { key: 'users', label: 'المستخدمون والصلاحيات', path: '/users', icon: 'user', permission: 'users.manage', phase: 5 },
  { key: 'settings', label: 'الإعدادات', path: '/settings', icon: 'settings', permission: 'settings.manage', phase: 5 },
];
// المرحلة المكتملة حالياً في هذا الإصدار (تُرفع عند اجتياز اختبارات كل مرحلة)
export const RELEASED_PHASE = 5;

export const canSee = (item: NavItem, perms: readonly string[]) =>
  (Array.isArray(item.permission) ? item.permission : [item.permission]).some((p) => perms.includes(p));
