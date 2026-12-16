// سجل استهلاك تاريخي (24 شهراً) بموسمية واقعية لتغذية التنبؤ والكشف عن الشذوذ.
// يُضاف مرة واحدة لكل مؤسسة تجريبية (مصدره historical_import)، وآخر 30 يوماً تأتي من سجل الحركات الفعلي.
import type pg from 'pg';

// مؤشرات شهرية (يناير..ديسمبر): شتاء للجهاز التنفسي واللقاح، ربيع للحساسية، صيف للإرواء
const WINTER = [1.6, 1.45, 1.1, 0.85, 0.7, 0.6, 0.6, 0.65, 0.8, 1.05, 1.4, 1.7];
const SPRING = [0.8, 1.0, 1.5, 1.7, 1.4, 0.9, 0.7, 0.7, 0.8, 0.9, 0.85, 0.75];
const SUMMER = [0.6, 0.65, 0.8, 1.0, 1.3, 1.6, 1.75, 1.6, 1.2, 0.85, 0.7, 0.6];
const FLAT = Array(12).fill(1);
const PROFILE: Record<string, number[]> = { SAL100: WINTER, BUD200: WINTER, FLUVAC: WINTER, AZI250: WINTER, AMC625: WINTER, PAR500: WINTER.map((x) => 0.5 + x / 2),
  LOR10: SPRING, CET5S: SPRING, ORS: SUMMER, MTZ500: SUMMER.map((x) => 0.6 + x * 0.4), CIP500: SUMMER.map((x) => 0.6 + x * 0.4) };
const SHORT_HISTORY = ['CLO75', 'ASP81']; // أدوية حديثة بلا سجل كافٍ لإظهار حالة "بيانات غير كافية"

export async function seedPhase4(c: pg.Client) {
  const insts = (await c.query(`SELECT id, code FROM midad.institutions WHERE is_demo AND code IN ('DEMO-GOV','DEMO-PRV')`)).rows;
  for (const inst of insts) {
    await c.query(`SELECT set_config('app.institution_id',$1,false)`, [inst.id]);
    const has = (await c.query(`SELECT count(*)::int n FROM midad.consumption_daily WHERE institution_id=$1 AND source='historical_import'`, [inst.id])).rows[0].n;
    if (has) { console.log(`تخطي سجل الاستهلاك لـ ${inst.code}: موجود مسبقاً`); continue; }
    const meds = (await c.query(`SELECT id, code FROM midad.medicines WHERE institution_id=$1`, [inst.id])).rows;
    const params = meds.map((m: any) => ({ id: m.id, prof: PROFILE[m.code] ?? FLAT, hist: SHORT_HISTORY.includes(m.code) ? 50 : 760, trend: m.code === 'MET500' || m.code === 'VD50K' ? 0.25 : 0, spike: m.code === 'AMX500' }));
    // المعدل الأساسي اليومي من آخر 30 يوماً من الصرف الفعلي لكل فرع/دواء، والسجل يُطابقه في الشهر الحالي ويتبع المؤشر الموسمي في غيره
    for (const p of params) {
      await c.query(`
        WITH base AS (
          SELECT s.branch_id, greatest(coalesce((SELECT sum(-qty_delta)/30.0 FROM midad.stock_movements mv WHERE mv.branch_id = s.branch_id AND mv.medicine_id = s.medicine_id
                   AND mv.movement_type = 'dispense' AND mv.performed_at > now() - interval '31 days'), 0), 0.4) daily
            FROM midad.branch_medicine_settings s WHERE s.medicine_id = $2)
        INSERT INTO midad.consumption_daily (institution_id, branch_id, medicine_id, day, qty, source)
        SELECT $1, base.branch_id, $2, d::date,
               greatest(0, round(base.daily * ($3::numeric[])[extract(month from d)::int] / ($3::numeric[])[extract(month from current_date)::int]
                 * (1 + $5::numeric * (d::date - (current_date - 760)) / 760.0 - $5::numeric)
                 * CASE WHEN extract(isodow from d) IN (5) THEN 0.55 ELSE 1.05 END
                 * CASE WHEN $6 AND d::date BETWEEN current_date - 45 AND current_date - 38 THEN 3.2 ELSE 1 END
                 * (0.65 + random() * 0.7))),
               'historical_import'
          FROM base CROSS JOIN generate_series(current_date - $4::int, current_date - 31, interval '1 day') d
        ON CONFLICT DO NOTHING`, [inst.id, p.id, p.prof, p.hist, p.trend, p.spike]);
    }
    // فائض تجريبي راكد في فرع لا يصرف الصنف، بينما فرع آخر يستهلكه بكثرة — لإظهار اقتراح إعادة التوزيع
    const pick = (await c.query(`
      WITH rate AS (SELECT branch_id, medicine_id, sum(qty)/90.0 d FROM midad.consumption_daily WHERE institution_id=$1 AND day >= current_date - 120 GROUP BY 1,2)
      SELECT r.medicine_id, b.id branch_id, (SELECT id FROM midad.storage_locations l WHERE l.branch_id = b.id AND l.kind = 'shelf' AND l.is_active LIMIT 1) loc, r.d
        FROM rate r JOIN midad.medicines m ON m.id = r.medicine_id AND m.storage_requirement = 'room'
        CROSS JOIN midad.branches b
       WHERE b.institution_id = $1 AND b.is_active AND b.kind <> 'warehouse' AND b.id <> r.branch_id AND r.d > 3
         AND NOT EXISTS (SELECT 1 FROM midad.stock_balances sb JOIN midad.batches bt ON bt.id = sb.batch_id WHERE sb.branch_id = b.id AND bt.medicine_id = r.medicine_id AND sb.qty_on_hand > 0)
         AND EXISTS (SELECT 1 FROM midad.storage_locations l WHERE l.branch_id = b.id AND l.kind = 'shelf')
       ORDER BY r.d DESC LIMIT 1`, [inst.id])).rows[0];
    if (pick) {
      const actor = (await c.query(`SELECT m.user_id FROM midad.user_memberships m JOIN midad.roles r ON r.id = m.role_id WHERE m.institution_id=$1 AND r.code IN ('pharmacy_manager','system_admin') ORDER BY r.code='pharmacy_manager' DESC LIMIT 1`, [inst.id])).rows[0].user_id;
      await c.query(`SELECT set_config('app.user_id',$1,false)`, [actor]);
      const qty = Math.max(Math.round(Number(pick.d) * 45), 60);
      const b = (await c.query(`INSERT INTO midad.batches(institution_id,medicine_id,batch_no,exp_date,unit_cost) VALUES($1,$2,'SURPLUS-01',current_date + 95,
        (SELECT default_unit_price FROM midad.medicines WHERE id=$2)) ON CONFLICT DO NOTHING RETURNING id`, [inst.id, pick.medicine_id])).rows[0];
      if (b) {
        await c.query(`SELECT midad.post_stock_movement($1,$2,'receipt',$3,'فائض مستلم (بيانات تجريبية)','demo_seed',NULL,NULL,NULL,false, now() - interval '120 days')`, [b.id, pick.loc, qty]);
        await c.query(`UPDATE midad.batches SET first_received_at = now() - interval '120 days' WHERE id = $1`, [b.id]);
      }
    }
    const n = (await c.query(`SELECT count(*)::int n FROM midad.consumption_daily WHERE institution_id=$1`, [inst.id])).rows[0].n;
    console.log(`${inst.code}: سجل استهلاك تاريخي ${n} يوماً/صنفاً`);
  }
}
