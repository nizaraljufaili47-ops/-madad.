// رسوم بيانية SVG خفيفة متوافقة مع RTL والطباعة (بدون مكتبات خارجية)
import { fmtQty } from '../lib/format';

export function BarChart({ data, height = 160, color = 'bg-ink-700', label }: { data: { x: string; y: number; tip?: string }[]; height?: number; color?: string; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.y));
  return <div>
    <div className="flex items-end gap-1 overflow-hidden" style={{ height }} role="img" aria-label={label}>
      {data.map((d) => <div key={d.x} className="flex-1 group relative flex flex-col justify-end h-full min-w-0">
        <div className={`${color} group-hover:bg-mint-400 rounded-t-[3px] min-h-[2px] transition-colors`} style={{ height: `${(d.y / max) * 100}%` }} />
        <span className="pointer-events-none absolute bottom-full mb-1 left-1/2 -translate-x-1/2 hidden group-hover:block whitespace-nowrap bg-ink-800 text-white text-xs rounded px-2 py-1 z-10">{d.tip ?? `${d.x}: ${fmtQty(d.y)}`}</span></div>)}
    </div>
    <div className="flex justify-between text-[11px] text-slate mt-1.5"><span>{data[0]?.x}</span><span>{data[data.length - 1]?.x}</span></div>
  </div>;
}

// سلسلة تاريخية + توقع مع نطاق ثقة. المحور الأفقي يُرسم من اليمين (الأقدم) إلى اليسار (الأحدث) ليتوافق مع القراءة العربية
export function ForecastChart({ history, forecast, height = 240 }: { history: { m: string; q: number }[]; forecast: { m: string; yhat: number; lo: number; hi: number }[]; height?: number }) {
  const all = [...history.map((h) => h.q), ...forecast.map((f) => f.hi)];
  const max = Math.max(1, ...all) * 1.08; const n = history.length + forecast.length; const W = 720, H = height, P = 28;
  const x = (i: number) => W - P - (i * (W - 2 * P)) / Math.max(n - 1, 1);
  const y = (v: number) => H - P - (v / max) * (H - 2 * P);
  const hp = history.map((h, i) => `${x(i)},${y(h.q)}`).join(' ');
  const off = history.length;
  const fline = [history.length ? `${x(off - 1)},${y(history[off - 1].q)}` : '', ...forecast.map((f, i) => `${x(off + i)},${y(f.yhat)}`)].filter(Boolean).join(' ');
  const band = forecast.length ? [...forecast.map((f, i) => `${x(off + i)},${y(f.hi)}`), ...forecast.map((f, i) => `${x(off + i)},${y(f.lo)}`).reverse()].join(' ') : '';
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return <figure>
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" direction="ltr" style={{ direction: "ltr" }} role="img" aria-label="الاستهلاك الشهري السابق والتوقع مع نطاق الثقة">
      {ticks.map((t) => <g key={t}><line x1={P} x2={W - P} y1={y(t)} y2={y(t)} stroke="#E6E0D3" /><text x={W - 2} y={y(t) + 4} fontSize="10" fill="#5E6382" textAnchor="end">{Math.round(t)}</text></g>)}
      {band && <polygon points={band} fill="#3CCB8F" opacity="0.18" />}
      <polyline points={hp} fill="none" stroke="#1B1E4B" strokeWidth="2.25" strokeLinejoin="round" />
      {history.map((h, i) => <circle key={h.m} cx={x(i)} cy={y(h.q)} r="2.5" fill="#1B1E4B"><title>{h.m}: {fmtQty(h.q)}</title></circle>)}
      {fline && <polyline points={fline} fill="none" stroke="#24AE74" strokeWidth="2.25" strokeDasharray="6 4" />}
      {forecast.map((f, i) => <circle key={f.m} cx={x(off + i)} cy={y(f.yhat)} r="3.5" fill="#24AE74"><title>{f.m}: {fmtQty(f.yhat)} ({fmtQty(f.lo)}–{fmtQty(f.hi)})</title></circle>)}
      {[...history.map((h) => h.m), ...forecast.map((f) => f.m)].map((m, i) => (i % Math.ceil(n / 9) === 0 || i === n - 1) && <text key={m} x={x(i)} y={H - 8} fontSize="10" fill="#5E6382" textAnchor="middle">{m}</text>)}
    </svg>
    <figcaption className="flex flex-wrap gap-4 text-xs text-slate mt-1"><span className="flex items-center gap-1.5"><span className="w-4 h-0.5 bg-ink-800" />الاستهلاك الفعلي</span>
      <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-mint-500" />التوقع</span><span className="flex items-center gap-1.5"><span className="w-4 h-3 bg-mint-400/25" />نطاق الثقة 90%</span></figcaption>
  </figure>;
}

export function MiniBars({ values, labels, highlight }: { values: number[]; labels: string[]; highlight?: number }) {
  const max = Math.max(1.0001, ...values);
  return <div className="flex items-end gap-1 h-24" role="img" aria-label="المؤشرات الموسمية الشهرية">
    {values.map((v, i) => <div key={i} className="flex-1 flex flex-col items-center justify-end h-full group relative">
      <div className={`w-full rounded-t-[3px] ${v >= 1.15 ? 'bg-amber-400' : v <= 0.85 ? 'bg-ink-200' : 'bg-ink-500'} ${highlight === i ? 'ring-2 ring-mint-400' : ''}`} style={{ height: `${(v / max) * 100}%` }} />
      <span className="text-[10px] text-slate mt-1">{labels[i]}</span>
      <span className="pointer-events-none absolute bottom-full mb-1 hidden group-hover:block bg-ink-800 text-white text-xs rounded px-2 py-1 whitespace-nowrap">{Math.round(v * 100)}%</span></div>)}
  </div>;
}
