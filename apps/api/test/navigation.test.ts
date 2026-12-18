import { describe, expect, it } from 'vitest';
import { NAV, ROLES, canSee } from '@madad/shared';
const visible = (role: string) => NAV.filter((n) => canSee(n, ROLES[role].permissions)).map((n) => n.key);
describe('القائمة الجانبية حسب الدور', () => {
  it('مدير النظام يرى الأقسام الاثنين والعشرين كلها', () => expect(visible('system_admin')).toHaveLength(22));
  it('الصيدلي لا يرى إدارة المؤسسات والمستخدمين والإعدادات', () => {
    const v = visible('pharmacist'); for (const k of ['org', 'users', 'settings']) expect(v).not.toContain(k);
    for (const k of ['inventory', 'expiry', 'disposal', 'storage']) expect(v).toContain(k);
  });
  it('إدارة المؤسسة ترى تقارير التخلص والتحويلات للاعتماد', () => {
    const v = visible('institution_admin'); expect(v).toContain('disposal'); expect(v).toContain('transfers');
  });
  it('الجهة المختصة بالاستلام ترى التقارير والموافقات والمهام فقط', () =>
    expect(visible('disposal_receiver').sort()).toEqual(['approvals', 'dashboard', 'disposal', 'tasks']));
});
