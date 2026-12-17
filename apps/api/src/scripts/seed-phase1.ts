// بيانات تجريبية للمرحلة الأولى: أدوية ودفعات بصلاحيات متنوعة وحركات تاريخية وقراءات حرارة.
// تُضاف مرة واحدة لكل مؤسسة تجريبية (تتخطى المؤسسة إن كان لديها أدوية).
import type pg from 'pg';

let seed = 20261216;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const ri = (a: number, b: number) => Math.floor(a + rnd() * (b - a + 1));
const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);

// تصنيف مبدئي للعرض التجريبي (يطابق الترحيل 010)؛ يراجعه الصيدلي المسؤول
const OTC_CODES = ['PAR500', 'IBU400', 'LOR10', 'CET5S', 'ORS', 'DICGEL', 'FES200', 'ASP81', 'HYD1C', 'LAC'];
type Med = [code: string, name: string, en: string, generic: string, cat: string, form: string, strength: string, unit: string, storage: string, cost: number, daily: number, controlled?: boolean];
const MEDS: Med[] = [
  ['PAR500', 'باراسيتامول 500 ملغ', 'Paracetamol 500 mg', 'Paracetamol', 'مسكنات وخافضات حرارة', 'أقراص', '500 mg', 'علبة', 'room', 0.35, 14],
  ['IBU400', 'إيبوبروفين 400 ملغ', 'Ibuprofen 400 mg', 'Ibuprofen', 'مسكنات وخافضات حرارة', 'أقراص', '400 mg', 'علبة', 'room', 0.6, 8],
  ['AMX500', 'أموكسيسيلين 500 ملغ', 'Amoxicillin 500 mg', 'Amoxicillin', 'مضادات حيوية', 'كبسولات', '500 mg', 'علبة', 'room', 0.9, 9],
  ['AMC625', 'أموكسيسيلين/كلافولانات 625 ملغ', 'Amoxicillin/Clavulanate 625 mg', 'Co-amoxiclav', 'مضادات حيوية', 'أقراص', '625 mg', 'علبة', 'room', 2.4, 5],
  ['AZI250', 'أزيثرومايسين 250 ملغ', 'Azithromycin 250 mg', 'Azithromycin', 'مضادات حيوية', 'أقراص', '250 mg', 'علبة', 'room', 1.8, 3],
  ['CRO1G', 'سيفترياكسون 1 غ', 'Ceftriaxone 1 g', 'Ceftriaxone', 'مضادات حيوية', 'حقن', '1 g', 'فيال', 'room', 0.75, 6],
  ['MET500', 'ميتفورمين 500 ملغ', 'Metformin 500 mg', 'Metformin', 'أدوية السكري', 'أقراص', '500 mg', 'علبة', 'room', 0.45, 10],
  ['INSGLA', 'أنسولين غلارجين 100 وحدة/مل', 'Insulin Glargine 100 U/mL', 'Insulin glargine', 'أدوية السكري', 'قلم حقن', '100 U/mL', 'قلم', 'fridge', 6.5, 4],
  ['INSASP', 'أنسولين أسبارت 100 وحدة/مل', 'Insulin Aspart 100 U/mL', 'Insulin aspart', 'أدوية السكري', 'قلم حقن', '100 U/mL', 'قلم', 'fridge', 5.9, 3],
  ['AML5', 'أملوديبين 5 ملغ', 'Amlodipine 5 mg', 'Amlodipine', 'أدوية القلب والضغط', 'أقراص', '5 mg', 'علبة', 'room', 0.5, 7],
  ['LOS50', 'لوسارتان 50 ملغ', 'Losartan 50 mg', 'Losartan', 'أدوية القلب والضغط', 'أقراص', '50 mg', 'علبة', 'room', 0.8, 5],
  ['ATO20', 'أتورفاستاتين 20 ملغ', 'Atorvastatin 20 mg', 'Atorvastatin', 'أدوية القلب والضغط', 'أقراص', '20 mg', 'علبة', 'room', 0.95, 6],
  ['OME20', 'أوميبرازول 20 ملغ', 'Omeprazole 20 mg', 'Omeprazole', 'الجهاز الهضمي', 'كبسولات', '20 mg', 'علبة', 'room', 0.55, 8],
  ['SAL100', 'سالبوتامول بخاخ 100 مكغ', 'Salbutamol inhaler 100 mcg', 'Salbutamol', 'الجهاز التنفسي', 'بخاخ', '100 mcg', 'بخاخ', 'room', 1.2, 4],
  ['BUD200', 'بوديزونايد بخاخ 200 مكغ', 'Budesonide inhaler 200 mcg', 'Budesonide', 'الجهاز التنفسي', 'بخاخ', '200 mcg', 'بخاخ', 'room', 3.4, 2],
  ['LOR10', 'لوراتادين 10 ملغ', 'Loratadine 10 mg', 'Loratadine', 'مضادات الحساسية', 'أقراص', '10 mg', 'علبة', 'room', 0.4, 5],
  ['CET5S', 'سيتريزين شراب 5 ملغ/5 مل', 'Cetirizine syrup', 'Cetirizine', 'مضادات الحساسية', 'شراب', '5 mg/5 mL', 'عبوة', 'room', 0.85, 3],
  ['ORS', 'أملاح الإرواء الفموية', 'Oral rehydration salts', 'ORS', 'الجهاز الهضمي', 'مسحوق', '20.5 g', 'كيس', 'room', 0.15, 12],
  ['VD50K', 'فيتامين د3 50000 وحدة', 'Vitamin D3 50,000 IU', 'Cholecalciferol', 'الفيتامينات والمكملات', 'كبسولات', '50000 IU', 'علبة', 'room', 1.1, 4],
  ['FOL5', 'حمض الفوليك 5 ملغ', 'Folic acid 5 mg', 'Folic acid', 'الفيتامينات والمكملات', 'أقراص', '5 mg', 'علبة', 'room', 0.25, 5],
  ['FES200', 'كبريتات الحديدوز 200 ملغ', 'Ferrous sulfate 200 mg', 'Ferrous sulfate', 'الفيتامينات والمكملات', 'أقراص', '200 mg', 'علبة', 'room', 0.3, 4],
  ['FLUVAC', 'لقاح الإنفلونزا الموسمية', 'Seasonal influenza vaccine', 'Influenza vaccine', 'اللقاحات', 'حقن', '0.5 mL', 'جرعة', 'fridge', 3.2, 6],
  ['ENO40', 'إينوكسابارين 40 ملغ', 'Enoxaparin 40 mg', 'Enoxaparin', 'مضادات التخثر', 'حقن', '40 mg/0.4 mL', 'حقنة', 'room', 2.1, 5],
  ['HEP5K', 'هيبارين 5000 وحدة', 'Heparin 5000 IU', 'Heparin', 'مضادات التخثر', 'حقن', '5000 IU/mL', 'أمبولة', 'room', 1.05, 3],
  ['DICGEL', 'ديكلوفيناك جل 1%', 'Diclofenac gel 1%', 'Diclofenac', 'مسكنات وخافضات حرارة', 'جل', '1%', 'أنبوب', 'room', 0.7, 3],
  ['MTZ500', 'ميترونيدازول 500 ملغ', 'Metronidazole 500 mg', 'Metronidazole', 'مضادات حيوية', 'أقراص', '500 mg', 'علبة', 'room', 0.5, 3],
  ['CIP500', 'سيبروفلوكساسين 500 ملغ', 'Ciprofloxacin 500 mg', 'Ciprofloxacin', 'مضادات حيوية', 'أقراص', '500 mg', 'علبة', 'room', 0.85, 3],
  ['CLO75', 'كلوبيدوجريل 75 ملغ', 'Clopidogrel 75 mg', 'Clopidogrel', 'مضادات التخثر', 'أقراص', '75 mg', 'علبة', 'room', 1.3, 3],
  ['ASP81', 'أسبرين 81 ملغ', 'Aspirin 81 mg', 'Acetylsalicylic acid', 'مضادات التخثر', 'أقراص', '81 mg', 'علبة', 'room', 0.2, 6],
  ['FUR40', 'فوروسيميد 40 ملغ', 'Furosemide 40 mg', 'Furosemide', 'أدوية القلب والضغط', 'أقراص', '40 mg', 'علبة', 'room', 0.3, 3],
  ['PRD5', 'بريدنيزولون 5 ملغ', 'Prednisolone 5 mg', 'Prednisolone', 'الكورتيكوستيرويدات', 'أقراص', '5 mg', 'علبة', 'room', 0.35, 3],
  ['HYD1C', 'هيدروكورتيزون كريم 1%', 'Hydrocortisone cream 1%', 'Hydrocortisone', 'الكورتيكوستيرويدات', 'كريم', '1%', 'أنبوب', 'room', 0.6, 2],
  ['OND4', 'أوندانسيترون 4 ملغ', 'Ondansetron 4 mg', 'Ondansetron', 'الجهاز الهضمي', 'أقراص', '4 mg', 'علبة', 'room', 1.6, 2],
  ['NS500', 'محلول ملحي 0.9% 500 مل', 'Sodium chloride 0.9% 500 mL', 'Sodium chloride', 'المحاليل الوريدية', 'محلول وريدي', '0.9%', 'كيس', 'room', 0.45, 15],
  ['MOR10', 'مورفين 10 ملغ حقن', 'Morphine 10 mg/mL', 'Morphine', 'الأدوية المراقبة', 'حقن', '10 mg/mL', 'أمبولة', 'room', 0.9, 2, true],
  ['TRA50', 'ترامادول 50 ملغ', 'Tramadol 50 mg', 'Tramadol', 'الأدوية المراقبة', 'كبسولات', '50 mg', 'علبة', 'room', 0.7, 2, true],
  ['LAC', 'لاكتولوز شراب', 'Lactulose syrup', 'Lactulose', 'الجهاز الهضمي', 'شراب', '3.3 g/5 mL', 'عبوة', 'room', 1.4, 2],
  ['B12INJ', 'فيتامين ب12 حقن', 'Cyanocobalamin injection', 'Cyanocobalamin', 'الفيتامينات والمكملات', 'حقن', '1000 mcg/mL', 'أمبولة', 'room', 0.4, 2],
  ['CHLED', 'قطرة عين كلورامفينيكول 0.5%', 'Chloramphenicol eye drops 0.5%', 'Chloramphenicol', 'العيون', 'قطرة', '0.5%', 'عبوة', 'fridge', 0.65, 2],
  ['OXY10', 'أوكسيتوسين 10 وحدات حقن', 'Oxytocin 10 IU', 'Oxytocin', 'أدوية النساء والولادة', 'حقن', '10 IU/mL', 'أمبولة', 'fridge', 0.55, 1],
];
const SUPPLIERS = ['شركة المستودع الدوائي الوطني (تجريبي)', 'مؤسسة الخليج للأدوية (تجريبي)', 'الشركة العمانية للتجهيزات الطبية (تجريبي)'];

export async function seedPhase1(c: pg.Client) {
  const insts = (await c.query(`SELECT id, code FROM midad.institutions WHERE is_demo AND code IN ('DEMO-GOV','DEMO-PRV')`)).rows;
  for (const inst of insts) {
    const has = (await c.query('SELECT count(*)::int n FROM midad.medicines WHERE institution_id=$1', [inst.id])).rows[0].n;
    if (has) { console.log(`تخطي ${inst.code}: لديها أدوية مسبقاً`); continue; }
    const actor = (await c.query(`SELECT u.id FROM midad.users u JOIN midad.user_memberships m ON m.user_id=u.id JOIN midad.roles r ON r.id=m.role_id
      WHERE m.institution_id=$1 AND r.code IN ('pharmacy_manager','system_admin') ORDER BY r.code='pharmacy_manager' DESC LIMIT 1`, [inst.id])).rows[0].id;
    await c.query(`SELECT set_config('app.institution_id',$1,false), set_config('app.user_id',$2,false)`, [inst.id, actor]);
    const branches = (await c.query(`SELECT id, code FROM midad.branches WHERE institution_id=$1 ORDER BY code`, [inst.id])).rows;
    const locs = (await c.query(`SELECT id, branch_id, kind FROM midad.storage_locations WHERE institution_id=$1`, [inst.id])).rows;
    const loc = (b: string, cold: boolean) => locs.find((l) => l.branch_id === b && l.kind === (cold ? 'fridge' : 'shelf'))!.id;
    const supIds: string[] = [];
    for (const s of SUPPLIERS) supIds.push((await c.query(`INSERT INTO midad.suppliers(institution_id,name_ar,contact_person,phone,default_lead_time_days) VALUES($1,$2,'قسم المبيعات','+968 2400 0000',$3) RETURNING id`, [inst.id, s, ri(5, 21)])).rows[0].id);
    const cats = new Map<string, string>();
    const meds = inst.code === 'DEMO-GOV' ? MEDS : MEDS.filter((_, i) => i % 3 === 0);
    const medIds: { id: string; m: Med }[] = [];
    for (const m of meds) {
      if (!cats.has(m[4])) cats.set(m[4], (await c.query('INSERT INTO midad.categories(institution_id,name_ar) VALUES($1,$2) RETURNING id', [inst.id, m[4]])).rows[0].id);
      const id = (await c.query(`INSERT INTO midad.medicines(institution_id,code,name_ar,name_en,generic_name,category_id,dosage_form,strength,unit,storage_requirement,is_controlled,default_unit_price,rx_class)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [inst.id, m[0], m[1], m[2], m[3], cats.get(m[4]), m[5], m[6], m[7], m[8], !!m[11], m[9],
          m[11] ? 'controlled' : OTC_CODES.includes(m[0]) ? 'otc' : 'prescription'])).rows[0].id;
      await c.query(`INSERT INTO midad.medicine_barcodes(institution_id,medicine_id,barcode,gtin,symbology) VALUES($1,$2,$3,$4,'ean13')`,
        [inst.id, id, `62${String(9000000000 + medIds.length * 7919).slice(-10)}${medIds.length % 10}`, null]);
      medIds.push({ id, m });
    }
    // دفعات وأرصدة: لكل فرع، بعض الأدوية فقط، بتواريخ انتهاء متنوعة
    const pattern = [-25, -6, 12, 24, 45, 75, 120, 240, 420, 640];
    let bn = 1000;
    for (const br of branches) {
      const isMain = br.code === 'MAIN' || br.code === 'B01';
      for (const [i, { id, m }] of medIds.entries()) {
        if (!isMain && rnd() < 0.45) continue;
        const cold = m[8] === 'fridge';
        // صنفان بلا رصيد في الفرع الرئيسي لإظهار «نفد المخزون»
        if (isMain && (m[0] === 'BUD200' || m[0] === 'OND4')) {
          await c.query(`INSERT INTO midad.branch_medicine_settings(institution_id,branch_id,medicine_id,min_qty,lead_time_days) VALUES($1,$2,$3,$4,14)`, [inst.id, br.id, id, 20]);
          continue;
        }
        const nb = isMain ? ri(1, 3) : 1;
        let total = 0;
        for (let k = 0; k < nb; k++) {
          const off = k === 0 ? pattern[(i + k) % pattern.length] : pattern[ri(6, 9)];
          const exp = day(off); const mfg = day(off - ri(540, 900));
          const qty = Math.round((m[10] * ri(20, 70)) / (k + 1));
          const batch = (await c.query(`INSERT INTO midad.batches(institution_id,medicine_id,batch_no,exp_date,mfg_date,supplier_id,unit_cost)
            VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (institution_id,medicine_id,batch_no,exp_date) DO UPDATE SET unit_cost=EXCLUDED.unit_cost RETURNING id`,
            [inst.id, id, `${m[0].slice(0, 3)}${bn++}`, exp, mfg, supIds[i % 3], (m[9] * (0.9 + rnd() * 0.2)).toFixed(3)])).rows[0].id;
          await c.query(`SELECT midad.post_stock_movement($1,$2,'receipt',$3,'استلام (بيانات تجريبية)','demo_seed',NULL,NULL,NULL,false,$4)`,
            [batch, loc(br.id, cold), qty, new Date(Date.now() - ri(40, 70) * 86400_000)]);
          total += qty;
        }
        const min = Math.round(m[10] * 14);
        await c.query(`INSERT INTO midad.branch_medicine_settings(institution_id,branch_id,medicine_id,min_qty,max_qty,lead_time_days) VALUES($1,$2,$3,$4,$5,$6)`,
          [inst.id, br.id, id, i % 7 === 3 ? Math.max(min, total + 10) : min, min * 4, ri(7, 21)]);
      }
    }
    // صرف تاريخي لآخر 30 يوماً من الدفعات الصالحة الأقرب انتهاءً (FEFO)
    for (let d = 30; d >= 1; d--) {
      for (const br of branches) {
        const rows = (await c.query(`SELECT DISTINCT ON (medicine_id) medicine_id, batch_id, location_id, qty_available FROM midad.v_dispensable_stock
          WHERE branch_id=$1 ORDER BY medicine_id, exp_date`, [br.id])).rows;
        for (const r of rows) {
          const m = medIds.find((x) => x.id === r.medicine_id)!.m;
          const q = Math.min(Math.round(m[10] * (0.4 + rnd() * 1.2) * (br.code === 'MAIN' || br.code === 'B01' ? 1 : 0.4)), Number(r.qty_available) - 1);
          if (q < 1) continue;
          const at = new Date(Date.now() - d * 86400_000 + ri(7, 21) * 3600_000);
          await c.query(`SELECT midad.post_stock_movement($1,$2,'dispense',$3,'صرف (بيانات تجريبية)','demo_seed',NULL,NULL,NULL,false,$4)`, [r.batch_id, r.location_id, -q, at]);
        }
      }
    }
    // قراءات حرارة الثلاجات لآخر 7 أيام، وانحراف واحد في فرع ثانوي قيد التقييم
    const fridges = locs.filter((l) => l.kind === 'fridge');
    for (const f of fridges) for (let h = 7 * 24; h >= 2; h -= 8)
      await c.query(`INSERT INTO midad.temperature_readings(institution_id,location_id,temp_c,humidity,measured_at,source,recorded_by,is_out_of_range) VALUES($1,$2,$3,$4,$5,'manual',$6,false)`,
        [inst.id, f.id, (3.5 + rnd() * 3).toFixed(1), (40 + rnd() * 15).toFixed(0), new Date(Date.now() - h * 3600_000), actor]);
    const exFridge = fridges.find((f) => branches.find((b) => b.id === f.branch_id && !['MAIN', 'B01'].includes(b.code)));
    if (exFridge) {
      const start = new Date(Date.now() - 30 * 3600_000), end = new Date(Date.now() - 26 * 3600_000);
      await c.query(`INSERT INTO midad.temperature_readings(institution_id,location_id,temp_c,measured_at,source,recorded_by,is_out_of_range,notes) VALUES($1,$2,11.4,$3,'manual',$4,true,'انقطاع كهرباء قصير')`, [inst.id, exFridge.id, start, actor]);
      await c.query(`INSERT INTO midad.temperature_readings(institution_id,location_id,temp_c,measured_at,source,recorded_by,is_out_of_range) VALUES($1,$2,5.2,$3,'manual',$4,false)`, [inst.id, exFridge.id, end, actor]);
      const ex = (await c.query(`INSERT INTO midad.temperature_excursions(institution_id,location_id,started_at,ended_at,min_temp_c,max_temp_c,status) VALUES($1,$2,$3,$4,11.4,11.4,'under_assessment') RETURNING id`, [inst.id, exFridge.id, start, end])).rows[0].id;
      const aff = (await c.query(`SELECT sb.batch_id, sb.qty_on_hand FROM midad.stock_balances sb JOIN midad.batches b ON b.id=sb.batch_id WHERE sb.location_id=$1 AND sb.qty_on_hand>0 AND b.status='active'`, [exFridge.id])).rows;
      for (const a of aff) {
        await c.query(`INSERT INTO midad.excursion_affected_batches(institution_id,excursion_id,batch_id,qty_at_time) VALUES($1,$2,$3,$4)`, [inst.id, ex, a.batch_id, a.qty_on_hand]);
        await c.query(`UPDATE midad.batches SET status='quarantined', status_reason='تجاوز حرارة 11.4°C' WHERE id=$1`, [a.batch_id]);
        await c.query(`INSERT INTO midad.batch_status_history(institution_id,batch_id,from_status,to_status,reason,ref_type,ref_id,changed_by) VALUES($1,$2,'active','quarantined','تجاوز حرارة 11.4°C','temperature_excursion',$3,$4)`, [inst.id, a.batch_id, ex, actor]);
      }
    }
    console.log(`${inst.code}: ${medIds.length} دواء مع دفعات وحركات وقراءات حرارة`);
  }
  await c.query(`SELECT set_config('app.institution_id','',false), set_config('app.user_id','',false)`);
}
