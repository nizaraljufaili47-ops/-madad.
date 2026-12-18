// توزيع تجريبي لأماكن الأدوية على الرفوف لكل فرع في مؤسسات العرض (يُضاف فقط للأدوية التي ليس لها مكان)
// الرفوف العادية A..F (4 مستويات × 6 خانات)، والأدوية المبردة في الثلاجة F1..F2، والمراقبة في الخزانة C1
import type pg from 'pg';

export async function seedShelves(c: pg.Client) {
  const insts = (await c.query(`SELECT id, code FROM midad.institutions WHERE is_demo`)).rows;
  for (const inst of insts) {
    await c.query(`SELECT set_config('app.institution_id',$1,false)`, [inst.id]);
    const branches = (await c.query(`SELECT id FROM midad.branches WHERE institution_id=$1 ORDER BY code`, [inst.id])).rows;
    let added = 0;
    for (const br of branches) {
      const locs = (await c.query(`SELECT id, kind FROM midad.storage_locations WHERE branch_id=$1 AND is_active`, [br.id])).rows;
      const locOf = (k: string) => locs.find((l: any) => l.kind === k)?.id ?? locs.find((l: any) => l.kind === 'shelf')?.id ?? null;
      const used = new Set((await c.query(`SELECT shelf_no||'-'||level||'-'||slot k FROM midad.medicine_shelf_slots WHERE branch_id=$1`, [br.id])).rows.map((r: any) => r.k));
      const meds = (await c.query(`
        SELECT m.id, m.storage_requirement st, m.is_controlled ctl FROM midad.medicines m
         WHERE m.institution_id=$1 AND m.is_active
           AND NOT EXISTS (SELECT 1 FROM midad.medicine_shelf_slots s WHERE s.branch_id=$2 AND s.medicine_id=m.id)
           AND EXISTS (SELECT 1 FROM midad.branch_medicine_settings bs WHERE bs.branch_id=$2 AND bs.medicine_id=m.id)
         ORDER BY m.category_id NULLS LAST, m.name_ar`, [inst.id, br.id])).rows;
      const next = (shelves: string[], levels: number, slots: number) => {
        for (const s of shelves) for (let l = 1; l <= levels; l++) for (let k = 1; k <= slots; k++) { const key = `${s}-${l}-${k}`; if (!used.has(key)) { used.add(key); return [s, l, k] as const; } }
        return null;
      };
      for (const m of meds) {
        const cold = ['fridge', 'freezer'].includes(m.st);
        const spot = cold ? next(['F1', 'F2'], 3, 6) : m.ctl ? next(['C1'], 3, 6) : next(['A', 'B', 'C', 'D', 'E', 'F'], 4, 6);
        if (!spot) continue;
        await c.query(`INSERT INTO midad.medicine_shelf_slots (institution_id, branch_id, medicine_id, location_id, shelf_no, level, slot)
                       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [inst.id, br.id, m.id, cold ? locOf('fridge') : m.ctl ? locOf('controlled_cabinet') : locOf('shelf'), spot[0], spot[1], spot[2]]);
        added++;
      }
    }
    console.log(`أماكن الرفوف لـ ${inst.code}: أُضيف ${added}`);
  }
  await c.query(`SELECT set_config('app.institution_id','',false)`);
}
