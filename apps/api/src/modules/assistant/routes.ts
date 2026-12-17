// المساعد الذكي: محرك قواعد عربي يجيب من بيانات المنصة فقط، ضمن صلاحيات المستخدم ونطاق فروعه،
// ويذكر مصادر بياناته. لا يستدعي نموذجاً لغوياً خارجياً ولا يخترع أرقاماً.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { NotFound } from '../../core/errors.js';
import { uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

interface Answer { text: string; table?: { columns: string[]; rows: (string | number | null)[][] }; links?: { label: string; href: string }[]; sources: string[]; tool: string; suggestions?: string[] }

export const norm = (s: string) => s.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[؟?!.,،]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
// الكلمات القصيرة (3 أحرف فأقل) تُطابق ككلمة كاملة لتجنب مطابقة جزء من كلمة أخرى
const has = (t: string, words: string[]) => { const toks = t.split(' '); return words.some((w) => { const n = norm(w); return n.length <= 3 && !n.includes(' ') ? toks.includes(n) : t.includes(n); }); };
const STOP = ['كم', 'رصيد', 'الرصيد', 'عندنا', 'لدينا', 'متوفر', 'متوفره', 'هل', 'ما', 'ماهو', 'هو', 'هي', 'من', 'في', 'على', 'عن', 'الى', 'كميه', 'الكميه', 'دواء', 'الدواء', 'توقع', 'تنبؤ', 'استهلاك',
  'الاستهلاك', 'الشهر', 'القادم', 'الجاي', 'صرف', 'المصروف', 'اخر', 'يوم', 'شهر', 'حق', 'مال', 'تبع', 'ابي', 'اريد', 'اعرف', 'عطني', 'اعطني', 'وش', 'ايش', 'شو', 'لو', 'سمحت', 'المتاح', 'متاح', 'باقي', 'الباقي', 'تشغيله', 'دفعه', 'دفعات', 'يحتاج', 'تحتاج', 'يحتاجون', 'وصفه', 'طبيه', 'بدون', 'مراقب', 'يصرف', 'ينصرف'];
const fmt = (n: unknown) => { const x = Number(n ?? 0); return Number.isInteger(x) ? x.toLocaleString('en-US') : x.toLocaleString('en-US', { maximumFractionDigits: 2 }); };
const d10 = (d: unknown) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10) : '');

async function findMedicine(tx: Transaction<any>, text: string) {
  // نزيل «ال» التعريف من الكلمات الطويلة لأن أسماء الأدوية مخزنة بدونها غالباً
  const t = norm(text).split(' ').filter((w) => w.length > 1 && !STOP.includes(w)).map((w) => (w.startsWith('ال') && w.length > 5 ? w.slice(2) : w)).join(' ');
  if (t.length < 3) return null;
  const r = (await sql<any>`SELECT id, name_ar, unit, code, greatest(word_similarity(${t}, lower(name_ar)), word_similarity(${t}, lower(coalesce(name_en,''))), word_similarity(${t}, lower(coalesce(generic_name,''))),
      CASE WHEN lower(code) = ANY(string_to_array(${t}, ' ')) THEN 1 ELSE 0 END) s
    FROM midad.medicines WHERE is_active ORDER BY s DESC LIMIT 3`.execute(tx)).rows;
  return r[0] && Number(r[0].s) >= 0.45 ? { ...r[0], alternatives: r.slice(1).filter((x: any) => Number(x.s) >= 0.45) } : null;
}

async function answer(tx: Transaction<any>, req: FastifyRequest, message: string): Promise<Answer> {
  const t = norm(message); const p = req.auth!.permissions; const sc = req.auth!.branchScope ?? null;
  const scopeNote = sc ? 'ضمن فروعك المصرّح بها' : 'على مستوى المؤسسة';
  const deny = (what: string): Answer => ({ text: `ليست لديك صلاحية الاطلاع على ${what}. هذا يتبع دورك في المؤسسة.`, sources: [], tool: 'permission_denied' });
  const med = await findMedicine(tx, message);

  if (has(t, ['مساعده', 'ماذا تستطيع', 'وش تقدر', 'ايش تقدر', 'help', 'مرحبا', 'السلام عليكم', 'هلا']) && !med)
    return { tool: 'help', sources: [], text: 'أجيب من بيانات المنصة مباشرة وضمن صلاحياتك. جرّب مثلاً:',
      suggestions: ['كم رصيد باراسيتامول؟', 'ما الأدوية التي تنتهي خلال 30 يوماً؟', 'ما النواقص الآن؟', 'توقع استهلاك أموكسيسيلين الشهر القادم', 'ما مهامي المعلقة؟', 'ما حجم الهدر هذا العام؟', 'هل يوجد انحراف حرارة؟', 'ماذا أطلب من المورد؟'] };

  // ضابط: لا تشخيص ولا توصيات علاجية
  if (has(t, ['جرعه', 'جرعة', 'اعالج', 'علاج', 'تشخيص', 'اعراض', 'المريض ياخذ', 'هل يناسب', 'حامل', 'تداخل دوائي', 'بديل علاجي']))
    return { tool: 'clinical_refusal', sources: [], text: 'لا أقدّم تشخيصاً أو توصيات علاجية أو جرعات. أنا مساعد إداري لبيانات المخزون والتقارير. للقرار السريري ارجع إلى المراجع المعتمدة والطبيب أو الصيدلي المسؤول.' };
  if (has(t, ['تقرير استهلاك', 'جهز تقرير', 'جهز لي تقرير', 'تقرير الشهر'])) {
    if (!p.has('reports.view')) return deny('التقارير');
    const first = new Date(); first.setDate(1); const from = first.toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
    const rows = (await sql<any>`SELECT m.name_ar, sum(-mv.qty_delta) q, m.unit FROM midad.stock_movements mv JOIN midad.medicines m ON m.id = mv.medicine_id
      WHERE mv.movement_type = 'dispense' AND mv.performed_at::date >= ${from}::date AND (${sc}::uuid[] IS NULL OR mv.branch_id = ANY(${sc}::uuid[])) GROUP BY 1,3 ORDER BY 2 DESC LIMIT 15`.execute(tx)).rows;
    const tot = (await sql<any>`SELECT count(DISTINCT medicine_id)::int n, coalesce(sum(-qty_delta),0) q FROM midad.stock_movements WHERE movement_type = 'dispense' AND performed_at::date >= ${from}::date AND (${sc}::uuid[] IS NULL OR branch_id = ANY(${sc}::uuid[]))`.execute(tx)).rows[0];
    return { tool: 'consumption_report', sources: [`حركات الصرف من ${from} إلى ${to}`], text: `مسودة تقرير استهلاك الشهر الحالي (${from} – ${to}) ${scopeNote}: صُرف ${fmt(tot.q)} وحدة من ${tot.n} صنفاً. أعلى الأصناف صرفاً:`,
      table: rows.length ? { columns: ['الدواء', 'الكمية', 'الوحدة'], rows: rows.map((r: any) => [r.name_ar, fmt(r.q), r.unit]) } : undefined,
      links: [{ label: 'تقرير الاستهلاك الكامل (Excel)', href: `/api/reports/center/consumption_monthly?format=xlsx&from=${from}&to=${to}` }, { label: 'عرضه في مركز التقارير', href: `/reports?report=consumption_monthly&from=${from}&to=${to}` }] };
  }
  if (has(t, ['قيمه', 'قيمة']) && has(t, ['تخلص', 'اتلاف', 'هدر'])) {
    if (!p.has('reports.view')) return deny('التقارير');
    const first = new Date(); first.setDate(1); const from = first.toISOString().slice(0, 10);
    const r = (await sql<any>`SELECT coalesce(sum(-qty_delta),0) q, coalesce(round(sum(-qty_delta*coalesce(unit_cost,0)),3),0) v, count(DISTINCT ref_id)::int n FROM midad.stock_movements
      WHERE movement_type = 'disposal' AND performed_at::date >= ${from}::date AND (${sc}::uuid[] IS NULL OR branch_id = ANY(${sc}::uuid[]))`.execute(tx)).rows[0];
    return { tool: 'disposal_value', sources: [`حركات التخلص المسجلة عند الاستلام الفعلي منذ ${from}`], text: `قيمة الأدوية التي تم التخلص منها فعلياً هذا الشهر ${scopeNote}: ${fmt(r.v)} ر.ع (${fmt(r.q)} وحدة في ${r.n} عملية استلام). التقارير غير المستلمة بعد لا تُحتسب.`,
      links: [{ label: 'تقرير الأدوية المتخلص منها', href: '/reports?report=disposed' }] };
  }
  if (has(t, ['ارتفاع الطلب', 'يرتفع الطلب', 'زياده الطلب', 'زيادة الطلب', 'الموسم'])) {
    if (!p.has('forecast.view')) return deny('التنبؤ');
    const run = await tx.selectFrom('forecast_runs').select(['id', 'finished_at']).where('status', '=', 'succeeded').orderBy('finished_at', 'desc').executeTakeFirst();
    if (!run) return { tool: 'forecast_rise', sources: [], text: 'لم يُشغَّل التنبؤ بعد في مؤسستك.', links: [{ label: 'لوحة التنبؤ', href: '/forecast' }] };
    const rows = (await sql<any>`WITH last AS (SELECT branch_id, medicine_id, sum(qty) q FROM midad.consumption_daily WHERE day >= current_date - 30 GROUP BY 1,2)
      SELECT m.name_ar, b.name_ar br, f.yhat, coalesce(last.q,0) last30, round(100 * (f.yhat - coalesce(last.q,0)) / nullif(last.q,0)) pct
        FROM midad.forecast_results f JOIN midad.medicines m ON m.id = f.medicine_id JOIN midad.branches b ON b.id = f.branch_id LEFT JOIN last ON last.branch_id = f.branch_id AND last.medicine_id = f.medicine_id
       WHERE f.run_id = ${run.id} AND f.period_start = (SELECT min(period_start) + interval '1 month' FROM midad.forecast_results WHERE run_id = ${run.id})::date AND f.sufficiency IN ('adequate','strong')
         AND coalesce(last.q,0) > 10 AND f.yhat > last.q * 1.15 AND (${sc}::uuid[] IS NULL OR f.branch_id = ANY(${sc}::uuid[])) ORDER BY pct DESC LIMIT 12`.execute(tx)).rows;
    return { tool: 'forecast_rise', sources: [`نموذج التنبؤ (${d10(run.finished_at)})`, 'استهلاك آخر 30 يوماً'], text: rows.length ? 'أدوية يُتوقع ارتفاع طلبها الشهر القادم بأكثر من 15% عن آخر 30 يوماً (من الأصناف ذات البيانات الكافية فقط):' : 'لا يُتوقع ارتفاع لافت في الطلب الشهر القادم ضمن الأصناف ذات البيانات الكافية.',
      table: rows.length ? { columns: ['الدواء', 'الفرع', 'آخر 30 يوماً', 'المتوقع', 'التغير %'], rows: rows.map((r: any) => [r.name_ar, r.br, fmt(r.last30), fmt(r.yhat), `+${r.pct}`]) } : undefined,
      links: [{ label: 'لوحة التنبؤ', href: '/forecast?filter=seasonal' }] };
  }
  if (has(t, ['طلبات الشراء', 'طلبات شراء', 'غير المكتمله', 'لم تصل'])) {
    if (!['procurement.request', 'procurement.approve', 'procurement.receive'].some((x) => p.has(x))) return deny('طلبات الشراء');
    const rows = (await sql<any>`SELECT po.number, s.name_ar sup, po.status, po.expected_at FROM midad.purchase_orders po JOIN midad.suppliers s ON s.id = po.supplier_id
      WHERE po.status IN ('new','under_review','approved','sent','partially_received') AND (${sc}::uuid[] IS NULL OR po.branch_id = ANY(${sc}::uuid[])) ORDER BY po.created_at LIMIT 15`.execute(tx)).rows;
    const L: Record<string, string> = { new: 'جديد', under_review: 'قيد المراجعة', approved: 'معتمد', sent: 'مرسل للمورد', partially_received: 'استلام جزئي' };
    return { tool: 'open_pos', sources: ['طلبات الشراء'], text: rows.length ? `${rows.length} طلب شراء غير مكتمل:` : 'لا توجد طلبات شراء غير مكتملة.',
      table: rows.length ? { columns: ['الرقم', 'المورد', 'الحالة', 'التوريد المتوقع'], rows: rows.map((r: any) => [r.number, r.sup, L[r.status], d10(r.expected_at) || '—']) } : undefined, links: [{ label: 'الشراء والتوريد', href: '/procurement' }] };
  }
  if (has(t, ['وصفه', 'وصفة', 'بدون وصفه', 'otc', 'مراقب'])) {
    if (!p.has('inventory.view')) return deny('المخزون');
    const L: Record<string, string> = { otc: 'يُصرف بدون وصفة طبية', prescription: 'لا يُصرف إلا بوصفة طبية', controlled: 'دواء مراقب: يتطلب وصفة خاصة ومرجع المريض' };
    if (med) {
      const r = (await sql<any>`SELECT rx_class FROM midad.medicines WHERE id = ${med.id}`.execute(tx)).rows[0];
      return { tool: 'rx_class', sources: ['تصنيف الصرف في بطاقة الدواء (يحدده الصيدلي المسؤول في مؤسستك)'], text: `«${med.name_ar}»: ${L[r.rx_class]}.`, links: [{ label: 'قائمة الوصفات الطبية', href: `/prescriptions${r.rx_class === 'prescription' ? '' : `?tab=${r.rx_class}`}` }] };
    }
    const cls = has(t, ['بدون']) ? 'otc' : has(t, ['مراقب']) ? 'controlled' : 'prescription';
    const rows = (await sql<any>`SELECT name_ar FROM midad.medicines WHERE is_active AND rx_class = ${cls} ORDER BY name_ar LIMIT 30`.execute(tx)).rows;
    return { tool: 'rx_list', sources: ['تصنيف الصرف في بطاقات الأدوية'], text: `الأدوية التي ${cls === 'otc' ? 'تُصرف بدون وصفة' : cls === 'controlled' ? 'تُصنف مراقبة' : 'تحتاج وصفة طبية'} (${rows.length}${rows.length === 30 ? '+' : ''}): ${rows.map((r: any) => r.name_ar).join('، ')}.`,
      links: [{ label: 'فتح القائمة كاملة', href: `/prescriptions${cls === 'prescription' ? '' : `?tab=${cls}`}` }] };
  }
  if (has(t, ['مهامي', 'مهام', 'بانتظاري', 'المعلق', 'ماذا علي', 'وش علي'])) {
    const r = await req.server.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: req.headers.cookie ?? '' } });
    const items = (r.json().items ?? []) as any[];
    return { tool: 'tasks', sources: ['مركز المهام (تقارير التخلص، التحويلات، طلبات الشراء، الجرد، الانحرافات الحرارية، المناوبات)'],
      text: items.length ? `لديك ${items.length} مهمة بانتظار إجراء منك${items.some((i) => i.overdue) ? '، بعضها متأخر عن المدة المحددة' : ''}:` : 'لا توجد مهام بانتظارك الآن.',
      table: items.length ? { columns: ['المهمة', 'المرجع', 'منذ'], rows: items.slice(0, 15).map((i) => [i.title, i.ref, d10(i.since)]) } : undefined, links: [{ label: 'فتح المهام', href: '/tasks' }] };
  }
  if (has(t, ['سحب', 'مسحوب', 'استدعاء'])) {
    const rows = (await sql<any>`SELECT r.number, m.name_ar, array_to_string(r.batch_numbers, '، ') b, r.status, r.id FROM midad.recalls r JOIN midad.medicines m ON m.id = r.medicine_id WHERE r.status <> 'closed' ORDER BY r.created_at DESC LIMIT 10`.execute(tx)).rows;
    return { tool: 'recalls', sources: ['سجل إشعارات سحب الأدوية'], text: rows.length ? `يوجد ${rows.length} إشعار سحب مفتوح:` : 'لا توجد إشعارات سحب مفتوحة.',
      table: rows.length ? { columns: ['الرقم', 'الدواء', 'التشغيلات'], rows: rows.map((r: any) => [r.number, r.name_ar, r.b]) } : undefined, links: [{ label: 'سحب الأدوية', href: '/recalls' }] };
  }
  if (has(t, ['حراره', 'ثلاجه', 'تبريد', 'انحراف', 'مجمد'])) {
    if (!p.has('storage.record') && !p.has('storage.assess')) return deny('مراقبة التخزين');
    const rows = (await sql<any>`SELECT l.name_ar, b.name_ar br, l.min_temp_c, l.max_temp_c, (SELECT temp_c FROM midad.temperature_readings r WHERE r.location_id = l.id ORDER BY measured_at DESC LIMIT 1) last,
        (SELECT measured_at FROM midad.temperature_readings r WHERE r.location_id = l.id ORDER BY measured_at DESC LIMIT 1) at,
        (SELECT status FROM midad.temperature_excursions e WHERE e.location_id = l.id AND e.status <> 'closed' LIMIT 1) exc
      FROM midad.storage_locations l JOIN midad.branches b ON b.id = l.branch_id WHERE l.is_active AND l.kind IN ('fridge','freezer') AND (${sc}::uuid[] IS NULL OR l.branch_id = ANY(${sc}::uuid[])) ORDER BY 2,1`.execute(tx)).rows;
    const bad = rows.filter((r: any) => r.exc);
    return { tool: 'storage', sources: ['قراءات الحرارة', 'سجل الانحرافات الحرارية'], text: bad.length ? `يوجد ${bad.length} موقع مبرد عليه انحراف غير مغلق (${scopeNote}):` : `لا يوجد انحراف حراري مفتوح ${scopeNote}. آخر القراءات:`,
      table: { columns: ['الموقع', 'الفرع', 'آخر قراءة °م', 'المدى', 'الحالة'], rows: rows.map((r: any) => [r.name_ar, r.br, r.last === null ? '—' : fmt(r.last), `${fmt(r.min_temp_c)}–${fmt(r.max_temp_c)}`, r.exc ? (r.exc === 'open' ? 'انحراف مستمر' : 'بانتظار التقييم') : 'ضمن المدى']) },
      links: [{ label: 'مراقبة التخزين', href: '/storage' }] };
  }
  if (has(t, ['تخلص', 'اتلاف', 'نفايات'])) {
    const ok = ['disposal.create', 'disposal.review', 'disposal.approve', 'disposal.refer', 'disposal.view_all'].some((x) => p.has(x));
    if (!ok) return deny('تقارير التخلص');
    const rows = (await sql<any>`SELECT status, count(*)::int n FROM midad.disposal_reports WHERE status NOT IN ('completed','rejected','cancelled') AND (${sc}::uuid[] IS NULL OR branch_id = ANY(${sc}::uuid[])) GROUP BY 1`.execute(tx)).rows;
    const L: Record<string, string> = { draft: 'مسودة', submitted: 'مرسل', under_review: 'قيد المراجعة', returned: 'معاد للتعديل', approved: 'معتمد', referred: 'محال', awaiting_pickup: 'بانتظار الاستلام', received: 'مستلم' };
    return { tool: 'disposal', sources: ['تقارير التخلص'], text: rows.length ? 'تقارير التخلص المفتوحة حسب الحالة:' : 'لا توجد تقارير تخلص مفتوحة.',
      table: rows.length ? { columns: ['الحالة', 'العدد'], rows: rows.map((r: any) => [L[r.status] ?? r.status, r.n]) } : undefined, links: [{ label: 'تقارير التخلص', href: '/disposal' }] };
  }
  if (has(t, ['هدر', 'خساير', 'خسائر', 'تالف'])) {
    if (!p.has('forecast.view')) return deny('تحليل الهدر');
    const r = await req.server.inject({ method: 'GET', url: '/api/waste', headers: { cookie: req.headers.cookie ?? '' } });
    const w = r.json();
    return { tool: 'waste', sources: ['سجل حركات المخزون (تخلص، تلف، فقد تحويل، فروقات جرد)', 'تواريخ انتهاء الدفعات ومعدل الاستهلاك'],
      text: `خلال آخر 12 شهراً (${scopeNote}): الهدر الفعلي ${fmt(w.actual?.value)} ر.ع (${fmt(w.actual?.qty)} وحدة). الهدر المحتمل: ${fmt(w.potential?.value)} ر.ع (${fmt(w.potential?.qty)} وحدة) ستنتهي قبل استهلاكها بالمعدل الحالي.`,
      table: w.potential?.items?.length ? { columns: ['الدواء', 'التشغيلة', 'تنتهي', 'معرّض للهدر'], rows: w.potential.items.slice(0, 8).map((i: any) => [i.name_ar, i.batch_no, d10(i.exp_date), i.at_risk]) } : undefined,
      links: [{ label: 'تحليل الهدر', href: '/waste' }] };
  }
  if (has(t, ['راكد', 'لا يتحرك', 'اعاده توزيع', 'توزيع'])) {
    if (!p.has('forecast.view')) return deny('المخزون الراكد');
    const r = await req.server.inject({ method: 'GET', url: '/api/dead-stock', headers: { cookie: req.headers.cookie ?? '' } }); const d = r.json();
    return { tool: 'dead_stock', sources: ['سجل الصرف', 'أرصدة الدفعات', 'معدلات الاستهلاك في الفروع'], text: `أصناف راكدة (بلا صرف منذ ${d.deadStockDays} يوماً): ${d.dead?.length ?? 0}. اقتراحات نقل بين الفروع: ${d.suggestions?.length ?? 0}.`,
      table: d.suggestions?.length ? { columns: ['الدواء', 'من', 'إلى', 'الكمية'], rows: d.suggestions.slice(0, 8).map((s: any) => [s.name_ar, s.from_branch, s.to_branch, s.qty]) } : undefined, links: [{ label: 'الراكد وإعادة التوزيع', href: '/waste?tab=dead' }] };
  }
  if (has(t, ['اطلب', 'شراء', 'طلبيه', 'اقتراح', 'المورد'])) {
    if (!p.has('procurement.request')) return deny('اقتراحات الشراء');
    const r = await req.server.inject({ method: 'GET', url: '/api/procurement/suggestions', headers: { cookie: req.headers.cookie ?? '' } }); const items = r.json().items ?? [];
    return { tool: 'purchase_suggestions', sources: ['حدود المخزون لكل فرع', 'الأرصدة المتاحة', 'طلبات الشراء المفتوحة', 'معدل الصرف لآخر 30 يوماً'],
      text: items.length ? `${items.length} صنفاً وصل حد إعادة الطلب. الكمية المقترحة = الحد الأعلى − المتاح − الكمية تحت الطلب:` : 'لا توجد أصناف تحتاج طلب شراء الآن.',
      table: items.length ? { columns: ['الدواء', 'الفرع', 'المتاح', 'المقترح'], rows: items.slice(0, 12).map((i: any) => [i.name_ar, i.branch_name, fmt(i.available), i.suggested_qty]) } : undefined, links: [{ label: 'إنشاء طلب شراء', href: '/procurement?tab=suggest' }] };
  }
  if (has(t, ['تحويل', 'تحويلات'])) {
    if (!['transfers.request', 'transfers.approve', 'transfers.dispatch'].some((x) => p.has(x))) return deny('التحويلات');
    const rows = (await sql<any>`SELECT t.number, f.name_ar fr, d.name_ar tr, t.status FROM midad.transfers t JOIN midad.branches f ON f.id = t.from_branch_id JOIN midad.branches d ON d.id = t.to_branch_id
      WHERE t.status IN ('pending_approval','approved','dispatched','partially_received') AND (${sc}::uuid[] IS NULL OR t.from_branch_id = ANY(${sc}::uuid[]) OR t.to_branch_id = ANY(${sc}::uuid[])) ORDER BY t.updated_at DESC LIMIT 10`.execute(tx)).rows;
    const L: Record<string, string> = { pending_approval: 'بانتظار الموافقة', approved: 'معتمد', dispatched: 'في الطريق', partially_received: 'استلام جزئي' };
    return { tool: 'transfers', sources: ['التحويلات بين الفروع'], text: rows.length ? `${rows.length} تحويل مفتوح:` : 'لا توجد تحويلات مفتوحة.',
      table: rows.length ? { columns: ['الرقم', 'من', 'إلى', 'الحالة'], rows: rows.map((r: any) => [r.number, r.fr, r.tr, L[r.status]]) } : undefined, links: [{ label: 'التحويلات', href: '/transfers' }] };
  }
  if (has(t, ['توقع', 'تنبؤ', 'الشهر القادم', 'الشهر الجاي', 'كم نحتاج', 'نحتاج'])) {
    if (!p.has('forecast.view')) return deny('التنبؤ');
    if (!med) return { tool: 'forecast', sources: [], text: 'اذكر اسم الدواء، مثلاً: «توقع استهلاك سالبوتامول الشهر القادم».', links: [{ label: 'لوحة التنبؤ', href: '/forecast' }] };
    const run = await tx.selectFrom('forecast_runs').select(['id', 'finished_at']).where('status', '=', 'succeeded').orderBy('finished_at', 'desc').executeTakeFirst();
    if (!run) return { tool: 'forecast', sources: [], text: 'لم يُشغَّل التنبؤ بعد في مؤسستك. يمكن لمن يملك الصلاحية تشغيله من صفحة التنبؤ.', links: [{ label: 'لوحة التنبؤ', href: '/forecast' }] };
    const rows = (await sql<any>`SELECT b.name_ar, r.period_start, r.yhat, r.yhat_lower, r.yhat_upper, r.method, r.sufficiency FROM midad.forecast_results r JOIN midad.branches b ON b.id = r.branch_id
      WHERE r.run_id = ${run.id} AND r.medicine_id = ${med.id} AND (${sc}::uuid[] IS NULL OR r.branch_id = ANY(${sc}::uuid[])) ORDER BY r.period_start, b.name_ar`.execute(tx)).rows;
    const next = rows.filter((r: any) => d10(r.period_start) === d10(rows[0]?.period_start));
    const SUF: Record<string, string> = { insufficient: 'بيانات غير كافية', limited: 'بيانات محدودة', adequate: 'بيانات كافية', strong: 'بيانات قوية' };
    return { tool: 'forecast', sources: [`نتائج تشغيل التنبؤ بتاريخ ${d10(run.finished_at)}`, 'سجل الاستهلاك التاريخي'],
      text: rows.length ? `توقع استهلاك «${med.name_ar}» لشهر ${d10(rows[0].period_start).slice(0, 7)} (فترة ثقة 90%):` : `لا يوجد تنبؤ لـ«${med.name_ar}» في نطاقك.`,
      table: next.length ? { columns: ['الفرع', 'المتوقع', 'المدى 90%', 'كفاية البيانات'], rows: next.map((r: any) => [r.name_ar, fmt(r.yhat), `${fmt(r.yhat_lower)}–${fmt(r.yhat_upper)}`, SUF[r.sufficiency]]) } : undefined,
      links: [{ label: 'تفاصيل التنبؤ والطريقة', href: `/forecast/${med.id}` }] };
  }
  if (has(t, ['ينتهي', 'تنتهي', 'صلاحيه', 'منتهي', 'انتهاء'])) {
    if (!p.has('expiry.view')) return deny('الصلاحية');
    const m = t.match(/(\d{1,3})\s*(يوم|ايام)/); const days = m ? Math.min(Number(m[1]), 365) : 30;
    const rows = (await sql<any>`SELECT m.name_ar, b.batch_no, b.exp_date, br.name_ar br, sum(sb.qty_on_hand) q FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id
      JOIN midad.branches br ON br.id = sb.branch_id WHERE sb.qty_on_hand > 0 AND b.exp_date <= current_date + ${days}::int AND (${med?.id ?? null}::uuid IS NULL OR m.id = ${med?.id ?? null})
      AND (${sc}::uuid[] IS NULL OR sb.branch_id = ANY(${sc}::uuid[])) GROUP BY 1,2,3,4 ORDER BY 3 LIMIT 25`.execute(tx)).rows;
    const expired = rows.filter((r: any) => d10(r.exp_date) < new Date().toISOString().slice(0, 10)).length;
    return { tool: 'expiry', sources: ['تواريخ انتهاء الدفعات', 'الأرصدة الحالية'], text: rows.length ? `${rows.length} دفعة ${med ? `من «${med.name_ar}» ` : ''}منتهية أو تنتهي خلال ${days} يوماً ${scopeNote}${expired ? ` (منها ${expired} منتهية فعلاً)` : ''}:` : `لا توجد دفعات تنتهي خلال ${days} يوماً ${scopeNote}.`,
      table: rows.length ? { columns: ['الدواء', 'التشغيلة', 'الانتهاء', 'الفرع', 'الكمية'], rows: rows.map((r: any) => [r.name_ar, r.batch_no, d10(r.exp_date), r.br, fmt(r.q)]) } : undefined, links: [{ label: 'متابعة الصلاحية', href: '/expiry' }] };
  }
  if (has(t, ['نواقص', 'نقص', 'نفد', 'ناقص', 'قليل', 'الحد الادني'])) {
    if (!p.has('inventory.view')) return deny('المخزون');
    const rows = (await sql<any>`WITH a AS (SELECT branch_id, medicine_id, sum(qty_available) av FROM midad.v_branch_medicine_stock GROUP BY 1,2)
      SELECT m.name_ar, b.name_ar br, coalesce(a.av,0) av, s.min_qty FROM midad.branch_medicine_settings s JOIN midad.medicines m ON m.id = s.medicine_id JOIN midad.branches b ON b.id = s.branch_id
      LEFT JOIN a ON a.branch_id = s.branch_id AND a.medicine_id = s.medicine_id WHERE s.min_qty > 0 AND coalesce(a.av,0) <= s.min_qty AND (${sc}::uuid[] IS NULL OR s.branch_id = ANY(${sc}::uuid[]))
      ORDER BY coalesce(a.av,0) / s.min_qty LIMIT 25`.execute(tx)).rows;
    return { tool: 'low_stock', sources: ['الأرصدة المتاحة (بعد استبعاد المنتهي والمعزول والمحجوز)', 'الحد الأدنى لكل فرع'], text: rows.length ? `${rows.length} صنفاً عند الحد الأدنى أو دونه ${scopeNote}:` : `لا توجد نواقص ${scopeNote}.`,
      table: rows.length ? { columns: ['الدواء', 'الفرع', 'المتاح', 'الحد الأدنى'], rows: rows.map((r: any) => [r.name_ar, r.br, fmt(r.av), fmt(r.min_qty)]) } : undefined, links: [{ label: 'المخزون', href: '/inventory?status=low' }] };
  }
  if (med && has(t, ['استهلاك', 'صرف', 'المصروف', 'مبيعات'])) {
    if (!p.has('inventory.view')) return deny('المخزون');
    const rows = (await sql<any>`SELECT b.name_ar, sum(-mv.qty_delta) q, count(*)::int n FROM midad.stock_movements mv JOIN midad.branches b ON b.id = mv.branch_id
      WHERE mv.medicine_id = ${med.id} AND mv.movement_type = 'dispense' AND mv.performed_at > now() - interval '30 days' AND (${sc}::uuid[] IS NULL OR mv.branch_id = ANY(${sc}::uuid[])) GROUP BY 1 ORDER BY 2 DESC`.execute(tx)).rows;
    const tot = rows.reduce((s: number, r: any) => s + Number(r.q), 0);
    return { tool: 'consumption', sources: ['سجل حركات الصرف لآخر 30 يوماً'], text: `صُرف من «${med.name_ar}» خلال آخر 30 يوماً ${fmt(tot)} ${med.unit} (≈${fmt(tot / 30)} يومياً) ${scopeNote}.`,
      table: rows.length ? { columns: ['الفرع', 'الكمية', 'عدد عمليات الصرف'], rows: rows.map((r: any) => [r.name_ar, fmt(r.q), r.n]) } : undefined, links: [{ label: 'سجل الحركات', href: `/inventory/${med.id}` }] };
  }
  if (med) {
    if (!p.has('inventory.view')) return deny('المخزون');
    const rows = (await sql<any>`SELECT b.name_ar br, v.qty_on_hand, v.qty_available, v.qty_expired, v.qty_quarantined, v.nearest_expiry FROM midad.v_branch_medicine_stock v JOIN midad.branches b ON b.id = v.branch_id
      WHERE v.medicine_id = ${med.id} AND (${sc}::uuid[] IS NULL OR v.branch_id = ANY(${sc}::uuid[])) ORDER BY 1`.execute(tx)).rows;
    const tot = rows.reduce((s: number, r: any) => s + Number(r.qty_available ?? 0), 0);
    const alt = med.alternatives?.length ? ` (هل تقصد أيضاً: ${med.alternatives.map((a: any) => a.name_ar).join('، ')}؟)` : '';
    return { tool: 'stock', sources: ['أرصدة الدفعات الحالية (المتاح يستبعد المنتهي والمعزول والمسحوب والمحجوز)'],
      text: `المتاح للصرف من «${med.name_ar}»: ${fmt(tot)} ${med.unit} ${scopeNote}.${alt}`,
      table: rows.length ? { columns: ['الفرع', 'المتاح', 'إجمالي الرصيد', 'منتهي', 'معزول/مسحوب', 'أقرب انتهاء'], rows: rows.map((r: any) => [r.br, fmt(r.qty_available), fmt(r.qty_on_hand), fmt(r.qty_expired), fmt(r.qty_quarantined), d10(r.nearest_expiry)]) } : undefined,
      links: [{ label: 'تفاصيل الدواء', href: `/inventory/${med.id}` }] };
  }
  return { tool: 'unknown', sources: [], text: 'لم أفهم السؤال بما يكفي للإجابة من بيانات المنصة. أستطيع الإجابة عن: الأرصدة، الصلاحية، النواقص، الاستهلاك، التنبؤ، الهدر، الراكد، التحويلات، الشراء، التخلص، الحرارة، السحب، ومهامك.',
    suggestions: ['كم رصيد أنسولين غلارجين؟', 'ما الذي ينتهي خلال 60 يوماً؟', 'ما النواقص؟', 'ما مهامي؟'] };
}

export async function assistantRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  app.get('/api/assistant/conversations', auth, async (req) => {
    requirePermission(req, 'assistant.use');
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('assistant_conversations').select(['id', 'title', 'created_at']).where('user_id', '=', req.auth!.userId).orderBy('created_at', 'desc').limit(30).execute() }));
  });
  app.get('/api/assistant/conversations/:id', auth, async (req) => {
    requirePermission(req, 'assistant.use');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await tx.selectFrom('assistant_conversations').selectAll().where('id', '=', id).where('user_id', '=', req.auth!.userId).executeTakeFirst();
      if (!c) throw NotFound('المحادثة غير موجودة');
      const messages = await tx.selectFrom('assistant_messages').select(['id', 'role', 'content', 'tool_name', 'tool_args', 'data_sources', 'created_at']).where('conversation_id', '=', id).orderBy('id').execute();
      return { conversation: c, messages };
    });
  });
  app.post('/api/assistant/ask', auth, async (req) => {
    requirePermission(req, 'assistant.use');
    const b = z.object({ message: z.string().trim().min(1, 'اكتب سؤالك').max(500), conversationId: uuid.optional().nullable() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      let convId = b.conversationId;
      if (convId) { const c = await tx.selectFrom('assistant_conversations').select('id').where('id', '=', convId).where('user_id', '=', req.auth!.userId).executeTakeFirst(); if (!c) throw NotFound('المحادثة غير موجودة'); }
      else convId = (await tx.insertInto('assistant_conversations').values({ institution_id: req.auth!.institutionId, user_id: req.auth!.userId, title: b.message.slice(0, 60) }).returning('id').executeTakeFirstOrThrow()).id;
      await tx.insertInto('assistant_messages').values({ institution_id: req.auth!.institutionId, conversation_id: convId, role: 'user', content: b.message, engine: 'rules' }).execute();
      const a = await answer(tx, req, b.message);
      const at = new Date().toISOString();
      const m = await tx.insertInto('assistant_messages').values({ institution_id: req.auth!.institutionId, conversation_id: convId, role: 'assistant', content: a.text, tool_name: a.tool,
        tool_args: JSON.stringify({ table: a.table ?? null, links: a.links ?? [], suggestions: a.suggestions ?? [] }), data_sources: JSON.stringify({ sources: a.sources, at }), engine: 'rules' }).returning('id').executeTakeFirstOrThrow();
      return { conversationId: convId, messageId: m.id, ...a, at };
    });
  });
}
