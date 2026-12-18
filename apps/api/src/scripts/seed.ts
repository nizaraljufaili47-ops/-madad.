// بيانات أولية: الصلاحيات والأدوار القياسية + بيانات تجريبية موسومة is_demo
import 'dotenv/config';
import pg from 'pg';
import { resolveDbUrls } from '../config.js';
import { PERMISSIONS, ROLES } from '@madad/shared';
import { hashPassword } from '../core/auth.js';
import { seedPhase1 } from './seed-phase1.js';
import { seedPhase4 } from './seed-phase4.js';
import { seedShelves } from './seed-shelves.js';

const c = new pg.Client({ connectionString: resolveDbUrls().owner });
await c.connect();
const q = (s: string, p: any[] = []) => c.query(s, p);
await q("SET search_path = midad, public");
await q("SELECT set_config('app.platform_admin','on',false)");
await q('BEGIN');

for (const [code, p] of Object.entries(PERMISSIONS))
  await q('INSERT INTO permissions(code,module,name_ar) VALUES($1,$2,$3) ON CONFLICT (code) DO UPDATE SET module=EXCLUDED.module, name_ar=EXCLUDED.name_ar', [code, p.module, p.name]);
const roleIds: Record<string, string> = {};
for (const [code, r] of Object.entries(ROLES)) {
  const { rows } = await q(`INSERT INTO roles(institution_id,code,name_ar,is_system) VALUES(NULL,$1,$2,true)
    ON CONFLICT (institution_id, code) DO UPDATE SET name_ar=EXCLUDED.name_ar RETURNING id`, [code, r.name]);
  roleIds[code] = rows[0].id;
  await q('DELETE FROM role_permissions WHERE role_id=$1', [rows[0].id]);
  for (const p of r.permissions) await q('INSERT INTO role_permissions(role_id,permission_code) VALUES($1,$2)', [rows[0].id, p]);
}

const demo = process.argv.includes('--no-demo') ? false : true;
if (demo) {
  const pw = await hashPassword(process.env.DEMO_PASSWORD ?? 'Madad@Demo2026');
  const inst = async (code: string, name: string, sector: string) => {
    const { rows } = await q(`INSERT INTO institutions(code,name_ar,sector,is_demo) VALUES($1,$2,$3,true)
      ON CONFLICT (code) DO UPDATE SET name_ar=EXCLUDED.name_ar RETURNING id`, [code, name, sector]);
    await q('INSERT INTO institution_settings(institution_id) VALUES($1) ON CONFLICT DO NOTHING', [rows[0].id]);
    return rows[0].id as string;
  };
  const gov = await inst('DEMO-GOV', 'مستشفى الوادي المرجعي (تجريبي)', 'government');
  const prv = await inst('DEMO-PRV', 'صيدليات الريف (تجريبي)', 'private');

  const branch = async (i: string, code: string, name: string, kind: string, gov_: string) => {
    const { rows } = await q(`INSERT INTO branches(institution_id,code,name_ar,kind,governorate) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,code) DO UPDATE SET name_ar=EXCLUDED.name_ar RETURNING id`, [i, code, name, kind, gov_]);
    return rows[0].id as string;
  };
  const b1 = await branch(gov, 'MAIN', 'الصيدلية الرئيسية', 'hospital_pharmacy', 'مسقط');
  const b2 = await branch(gov, 'OPD', 'صيدلية العيادات الخارجية', 'hospital_pharmacy', 'مسقط');
  const b3 = await branch(gov, 'WH', 'المستودع الدوائي', 'warehouse', 'مسقط');
  const p1 = await branch(prv, 'B01', 'فرع الخوض', 'pharmacy', 'مسقط');
  const p2 = await branch(prv, 'B02', 'فرع صحار', 'pharmacy', 'شمال الباطنة');

  const loc = async (i: string, b: string, code: string, name: string, kind: string, min: number | null, max: number | null) =>
    q(`INSERT INTO storage_locations(institution_id,branch_id,code,name_ar,kind,min_temp_c,max_temp_c) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (branch_id,code) DO NOTHING`, [i, b, code, name, kind, min, max]);
  for (const [i, b] of [[gov, b1], [gov, b2], [gov, b3], [prv, p1], [prv, p2]]) {
    await loc(i, b, 'SHELF', 'الرفوف العامة', 'shelf', 15, 25);
    await loc(i, b, 'FRIDGE', 'الثلاجة الدوائية', 'fridge', 2, 8);
    await loc(i, b, 'QUAR', 'منطقة العزل', 'quarantine_area', null, null);
  }

  const user = async (email: string, name: string, memberships: [string, string, string | null][]) => {
    const { rows } = await q(`INSERT INTO users(email,full_name_ar,password_hash,is_demo) VALUES($1,$2,$3,true)
      ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, full_name_ar=EXCLUDED.full_name_ar RETURNING id`, [email, name, pw]);
    for (const [i, role, b] of memberships)
      await q(`INSERT INTO user_memberships(user_id,institution_id,role_id,branch_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [rows[0].id, i, roleIds[role], b]);
  };
  await user('pharmacist@demo.madad.om', 'مريم البلوشية', [[gov, 'pharmacist', b1]]);
  await user('manager@demo.madad.om', 'أحمد الحارثي', [[gov, 'pharmacy_manager', b1]]);
  await user('admin.inst@demo.madad.om', 'سالم الكندي', [[gov, 'institution_admin', null]]);
  await user('receiver@demo.madad.om', 'جهة استلام النفايات الدوائية', [[gov, 'disposal_receiver', null]]);
  await user('procurement@demo.madad.om', 'خالد الرواحي', [[gov, 'procurement_officer', null]]);
  await user('branch@demo.madad.om', 'فاطمة الشكيلية', [[gov, 'branch_manager', b2]]);
  await user('sysadmin@demo.madad.om', 'مدير النظام', [[gov, 'system_admin', null], [prv, 'system_admin', null]]);
  await user('private@demo.madad.om', 'هدى العامرية', [[prv, 'pharmacy_manager', p1]]);

  // قالب موافقات افتراضي لتقارير التخلص (قابل للتعديل لكل مؤسسة)
  for (const i of [gov, prv]) {
    // لا يُمس القالب إذا خصّصته المؤسسة (أي إصدار موجود)
    const exists = (await q(`SELECT 1 FROM workflow_templates WHERE institution_id=$1 AND doc_type='disposal_report' LIMIT 1`, [i])).rowCount;
    if (exists) continue;
    const { rows } = await q(`INSERT INTO workflow_templates(institution_id,doc_type,name_ar) VALUES($1,'disposal_report','الدورة الافتراضية') RETURNING id`, [i]);
    const t = rows[0].id;
    const steps: [number, string, string, string, string, string, boolean, boolean, string[]][] = [
      [1, 'review', 'المراجعة', 'pharmacy_manager', 'submitted', 'under_review', true, false, []],
      [2, 'approve', 'الاعتماد', 'pharmacy_manager', 'under_review', 'approved', true, true, []],
      [3, 'refer', 'الإحالة للجهة المختصة', 'institution_admin', 'approved', 'referred', false, false, []],
      [4, 'schedule_pickup', 'تحديد موعد الاستلام', 'disposal_receiver', 'referred', 'awaiting_pickup', false, false, []],
      [5, 'receive', 'توثيق الاستلام', 'disposal_receiver', 'awaiting_pickup', 'received', false, false, ['محضر استلام موقّع']],
      [6, 'close', 'الإغلاق', 'institution_admin', 'received', 'completed', false, false, []],
    ];
    for (const s of steps)
      await q(`INSERT INTO workflow_steps(institution_id,template_id,step_order,code,name_ar,actor_role_code,status_on_enter,status_on_done,can_return,can_reject,required_documents)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (template_id,step_order) DO NOTHING`, [i, t, ...s]);
  }
}
if (demo) { await seedPhase1(c); await seedPhase4(c); await seedShelves(c); }
await q('COMMIT');
console.log('تم إدراج البيانات الأولية' + (demo ? ' والتجريبية' : ''));
await c.end();
