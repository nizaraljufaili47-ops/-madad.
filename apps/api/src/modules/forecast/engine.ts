// محرك التنبؤ: يختار الطريقة حسب كفاية البيانات، ويقارن المرشحين باختبار رجعي (آخر 3 أشهر)، ويحسب فترة ثقة 90%.
// كل القرارات قابلة للتفسير: تُحفظ الطرق المرشحة وأخطاؤها والمؤشرات الموسمية في explanation.

export type Sufficiency = 'insufficient' | 'limited' | 'adequate' | 'strong';
export interface Fit { method: string; label: string; forecast: number[]; fitted: (number | null)[] }
export interface ForecastOut {
  sufficiency: Sufficiency; months: number; method: string; label: string; yhat: number[]; lower: number[]; upper: number[];
  mape: number | null; mae: number | null; candidates: { method: string; label: string; mape: number | null }[];
  seasonal: { indices: number[]; strength: number; isSeasonal: boolean } | null; sigma: number; note: string;
}
const Z90 = 1.645;
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const std = (a: number[]) => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) : 0; };
const r2 = (x: number) => Math.round(x * 100) / 100;

export const METHOD_LABEL: Record<string, string> = {
  insufficient_avg: 'متوسط الفترة المتاحة (بيانات غير كافية)', sma3: 'متوسط متحرك لآخر 3 أشهر', holt: 'تمهيد أسي مزدوج (Holt) للاتجاه',
  seasonal_naive: 'موسمي بسيط (نفس الشهر من العام الماضي مع تعديل المستوى)', holt_winters: 'هولت-وينترز الموسمي (ضربي، دورة 12 شهراً)',
};

function sma(y: number[], h: number): Fit {
  const fitted = y.map((_, i) => (i >= 3 ? mean(y.slice(i - 3, i)) : null));
  const f = mean(y.slice(-3));
  return { method: 'sma3', label: METHOD_LABEL.sma3, forecast: Array(h).fill(f), fitted };
}
function holtFit(y: number[], a: number, b: number) {
  let l = y[0], t = y.length > 1 ? y[1] - y[0] : 0; const fitted: (number | null)[] = [null]; let sse = 0;
  for (let i = 1; i < y.length; i++) {
    const p = l + t; fitted.push(p); sse += (y[i] - p) ** 2;
    const nl = a * y[i] + (1 - a) * (l + t); t = b * (nl - l) + (1 - b) * t; l = nl;
  }
  return { l, t, fitted, sse };
}
function holt(y: number[], h: number): Fit {
  let best = { a: 0.3, b: 0.1, sse: Infinity };
  for (const a of [0.1, 0.2, 0.3, 0.5, 0.7]) for (const b of [0.01, 0.05, 0.1, 0.2]) { const r = holtFit(y, a, b); if (r.sse < best.sse) best = { a, b, sse: r.sse }; }
  const r = holtFit(y, best.a, best.b);
  // تخميد الاتجاه لتجنب التضخيم في الأفق الأبعد
  const fc = Array.from({ length: h }, (_, k) => { let s = 0; for (let j = 1; j <= k + 1; j++) s += 0.9 ** j; return Math.max(r.l + s * r.t, 0); });
  return { method: 'holt', label: METHOD_LABEL.holt, forecast: fc, fitted: r.fitted };
}
// مؤشرات موسمية كلاسيكية: نسبة كل شهر إلى المتوسط المتحرك المركزي 12 شهراً
export function seasonalIndices(y: number[], startMonth: number) {
  const n = y.length; const ratios: number[][] = Array.from({ length: 12 }, () => []);
  for (let i = 6; i < n - 6; i++) {
    let s = 0; for (let j = i - 6; j <= i + 6; j++) s += (j === i - 6 || j === i + 6 ? 0.5 : 1) * y[j];
    const cma = s / 12; if (cma > 0) ratios[(startMonth + i) % 12].push(y[i] / cma);
  }
  let idx = ratios.map((r) => (r.length ? mean(r) : 1));
  const m = mean(idx); idx = idx.map((x) => x / (m || 1));
  // قوة الموسمية: نسبة التباين الذي تفسره المؤشرات من تباين السلسلة بعد إزالة الاتجاه
  const detr: number[] = [], resid: number[] = [];
  for (let i = 6; i < n - 6; i++) {
    let s = 0; for (let j = i - 6; j <= i + 6; j++) s += (j === i - 6 || j === i + 6 ? 0.5 : 1) * y[j];
    const cma = s / 12; if (cma <= 0) continue; const r = y[i] / cma; detr.push(r); resid.push(r / idx[(startMonth + i) % 12]);
  }
  const strength = detr.length > 6 ? Math.max(0, 1 - std(resid) ** 2 / (std(detr) ** 2 || 1)) : 0;
  return { indices: idx.map(r2), strength: r2(Math.min(strength, 0.99)) };
}
function seasonalNaive(y: number[], h: number): Fit {
  const fitted = y.map((_, i) => (i >= 15 ? y[i - 12] * (mean(y.slice(Math.max(0, i - 3), i)) / (mean(y.slice(Math.max(0, i - 15), i - 12)) || 1)) : null));
  const lvl = mean(y.slice(-3)) / (mean(y.slice(-15, -12)) || 1);
  return { method: 'seasonal_naive', label: METHOD_LABEL.seasonal_naive, forecast: Array.from({ length: h }, (_, k) => Math.max(y[y.length - 12 + (k % 12)] * lvl, 0)), fitted };
}
function hwFit(y: number[], a: number, b: number, g: number) {
  const L = 12; let l = mean(y.slice(0, L)); const nxt = y.slice(L, 2 * L); let t = nxt.length ? (mean(nxt) - l) / ((L + nxt.length) / 2) : 0;
  const s = y.slice(0, L).map((x) => (l > 0 ? x / l : 1));
  const fitted: (number | null)[] = Array(L).fill(null); let sse = 0;
  for (let i = L; i < y.length; i++) {
    const si = s[i % L]; const p = (l + t) * si; fitted.push(p); sse += (y[i] - p) ** 2;
    const nl = a * (si > 0 ? y[i] / si : y[i]) + (1 - a) * (l + t);
    t = b * (nl - l) + (1 - b) * t; s[i % L] = g * (nl > 0 ? y[i] / nl : si) + (1 - g) * si; l = nl;
  }
  return { l, t, s, fitted, sse };
}
function holtWinters(y: number[], h: number): Fit {
  let best = { a: 0.3, b: 0.05, g: 0.2, sse: Infinity };
  for (const a of [0.1, 0.2, 0.3, 0.5]) for (const b of [0.01, 0.05, 0.1]) for (const g of [0.05, 0.2, 0.4]) { const r = hwFit(y, a, b, g); if (r.sse < best.sse) best = { a, b, g, sse: r.sse }; }
  const r = hwFit(y, best.a, best.b, best.g); const n = y.length;
  return { method: 'holt_winters', label: METHOD_LABEL.holt_winters, forecast: Array.from({ length: h }, (_, k) => Math.max((r.l + (k + 1) * r.t * 0.9) * r.s[(n + k) % 12], 0)), fitted: r.fitted };
}
const mapeOf = (act: number[], fc: number[]) => { const p = act.map((a, i) => (a > 0 ? Math.abs(a - fc[i]) / a : null)).filter((x): x is number => x !== null); return p.length ? mean(p) * 100 : null; };

/**
 * y: مجاميع شهرية مكتملة (الأقدم أولاً)، startMonth: رقم شهر أول قيمة (0=يناير)، days: عدد أيام السجل الفعلية
 */
export function forecastSeries(y: number[], startMonth: number, days: number, h = 3): ForecastOut {
  const months = y.length;
  const sufficiency: Sufficiency = days < 90 ? 'insufficient' : months < 12 ? 'limited' : months < 24 ? 'adequate' : 'strong';
  if (sufficiency === 'insufficient') {
    const perDay = y.reduce((s, x) => s + x, 0) / Math.max(days, 1); const f = perDay * 30;
    const sd = Math.max(f * 0.5, 1);
    return { sufficiency, months, method: 'insufficient_avg', label: METHOD_LABEL.insufficient_avg, yhat: Array(h).fill(r2(f)), lower: Array(h).fill(r2(Math.max(f - Z90 * sd, 0))), upper: Array(h).fill(r2(f + Z90 * sd)),
      mape: null, mae: null, candidates: [], seasonal: null, sigma: r2(sd), note: `السجل ${days} يوماً فقط (أقل من 90). التقدير مؤقت بهامش واسع؛ راجعه يدوياً.` };
  }
  const builders: ((s: number[], hh: number) => Fit)[] = [sma, holt];
  if (months >= 15) builders.push(seasonalNaive);
  if (months >= 24) builders.push(holtWinters);
  // اختبار رجعي: تدريب على كل ما عدا آخر 3 أشهر ثم المقارنة بالفعلي
  const hold = Math.min(3, Math.max(1, Math.floor(months / 6)));
  const train = y.slice(0, -hold), test = y.slice(-hold);
  const candidates = builders.map((fn) => {
    if (fn === holtWinters && train.length < 20) return { fn, mape: null as number | null, mae: null as number | null };
    if (fn === seasonalNaive && train.length < 15) return { fn, mape: null, mae: null };
    const f = fn(train, hold); return { fn, mape: mapeOf(test, f.forecast), mae: mean(test.map((a, i) => Math.abs(a - f.forecast[i]))) };
  });
  const ok = candidates.filter((c) => c.mape !== null).sort((a, b) => a.mape! - b.mape!);
  const chosen = ok[0] ?? candidates[0];
  const fit = chosen.fn(y, h);
  const resid = fit.fitted.map((f, i) => (f === null ? null : y[i] - f)).filter((x): x is number => x !== null);
  const sigma = Math.max(std(resid), mean(y) * 0.05, 0.5);
  const seas = months >= 24 ? seasonalIndices(y, startMonth) : null;
  const isSeasonal = !!seas && seas.strength >= 0.35 && Math.max(...seas.indices) - Math.min(...seas.indices) >= 0.35;
  const yhat = fit.forecast.map(r2);
  return { sufficiency, months, method: fit.method, label: fit.label, yhat,
    lower: yhat.map((v, k) => r2(Math.max(v - Z90 * sigma * Math.sqrt(k + 1), 0))), upper: yhat.map((v, k) => r2(v + Z90 * sigma * Math.sqrt(k + 1))),
    mape: chosen.mape === null ? null : r2(chosen.mape), mae: chosen.mae === null ? null : r2(chosen.mae),
    candidates: candidates.map((c) => { const f = c.fn([1], 1); return { method: f.method, label: f.label, mape: c.mape === null ? null : r2(c.mape) }; }),
    seasonal: seas ? { ...seas, isSeasonal } : null, sigma: r2(sigma),
    note: sufficiency === 'limited' ? 'أقل من 12 شهراً من البيانات: لا يمكن تقدير الموسمية بعد.' : sufficiency === 'adequate' ? 'بين 12 و24 شهراً: الموسمية تقديرية.' : 'سجل كافٍ (24 شهراً أو أكثر).' };
}

// مقلوب التوزيع الطبيعي التقريبي لمستوى الخدمة (Acklam مبسط للمدى 0.5..0.999)
export function zFor(p: number) {
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// نقطة إعادة الطلب ومخزون الأمان من التنبؤ
export function reorder(dailyForecast: number, sigmaMonthly: number, leadDays: number, serviceLevel: number, available: number, onOrder: number, reviewDays = 30) {
  const z = zFor(serviceLevel); const sigmaDaily = sigmaMonthly / Math.sqrt(30);
  const safety = z * sigmaDaily * Math.sqrt(leadDays);
  const rop = dailyForecast * leadDays + safety;
  const target = dailyForecast * (leadDays + reviewDays) + safety;
  const qty = Math.max(Math.ceil(target - available - onOrder), 0);
  return { z: r2(z), safety: Math.ceil(safety), reorderPoint: Math.ceil(rop), target: Math.ceil(target), suggested: available + onOrder <= rop ? qty : 0,
    formula: 'نقطة إعادة الطلب = الاستهلاك اليومي المتوقع × مدة التوريد + مخزون الأمان؛ مخزون الأمان = z × الانحراف اليومي × √مدة التوريد' };
}
