import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, CameraOff, ScanBarcode, PackagePlus, PackageMinus, Link2 } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useAuth } from '../app/auth';
import { Badge, Field, FormError, MedicinePicker, PageHeader, Spinner, expiryTone, statusBadge, useToast, type MedOption } from '../components/ui';
import { DispenseDialog, ReceiveDialog } from '../components/StockDialogs';
import { api, ApiError } from '../lib/api';
import { daysLabel, fmtDate, fmtQty } from '../lib/format';

export function BarcodePage() {
  const { can } = useAuth(); const toast = useToast();
  const [code, setCode] = useState(''); const [result, setResult] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false); const [camera, setCamera] = useState(false); const [camErr, setCamErr] = useState<string | null>(null);
  const [dlg, setDlg] = useState(''); const [linkMed, setLinkMed] = useState<MedOption | null>(null);
  const video = useRef<HTMLVideoElement>(null); const controls = useRef<{ stop: () => void } | null>(null); const input = useRef<HTMLInputElement>(null);

  const lookup = async (c: string) => {
    const v = c.trim(); if (v.length < 3) return;
    setLoading(true); setErr(null);
    try { setResult(await api(`/api/barcode/lookup?code=${encodeURIComponent(v)}`)); setCode(''); }
    catch (e) { setErr((e as Error).message); } finally { setLoading(false); input.current?.focus(); }
  };
  useEffect(() => {
    if (!camera) { controls.current?.stop(); controls.current = null; return; }
    let cancelled = false;
    (async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        const reader = new BrowserMultiFormatReader();
        const c = await reader.decodeFromVideoDevice(undefined, video.current!, (res) => {
          if (res && !cancelled) { navigator.vibrate?.(60); lookup(res.getText()); setCamera(false); }
        });
        if (cancelled) c.stop(); else controls.current = c;
      } catch (e: any) {
        setCamErr(e?.name === 'NotAllowedError' ? 'لم يُسمح باستخدام الكاميرا. فعّل الإذن من إعدادات المتصفح، أو استخدم قارئ الباركود أو الإدخال اليدوي.' : 'تعذّر تشغيل الكاميرا على هذا الجهاز. استخدم قارئ الباركود أو الإدخال اليدوي.');
        setCamera(false);
      }
    })();
    return () => { cancelled = true; controls.current?.stop(); };
  }, [camera]); // eslint-disable-line

  const link = useMutation({ mutationFn: () => api('/api/barcode/link', { method: 'POST', body: { medicineId: linkMed!.id, barcode: result.code } }),
    onSuccess: () => { toast('ok', 'تم ربط الباركود بالدواء'); setLinkMed(null); lookup(result.code); } });
  const med: MedOption | null = result?.medicine ?? null;
  return <div className="max-w-3xl">
    <PageHeader title="إدارة الباركود" subtitle="امسح بالكاميرا أو بقارئ باركود خارجي أو اكتب الرمز يدوياً. يدعم EAN وCode128 وGS1 DataMatrix" />
    <div className="md-card p-5 space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); lookup(code); }} className="flex gap-2">
        <div className="relative flex-1"><ScanBarcode size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate" />
          <input ref={input} className="md-input pr-10 text-left" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} autoFocus
            placeholder="Scan or type barcode" aria-label="الباركود" /></div>
        <button className="md-btn-primary" disabled={loading}>{loading ? <Spinner /> : 'بحث'}</button>
        <button type="button" className="md-btn-secondary" onClick={() => { setCamErr(null); setCamera(!camera); }} aria-label={camera ? 'إيقاف الكاميرا' : 'تشغيل الكاميرا'}>
          {camera ? <CameraOff size={18} /> : <Camera size={18} />}<span className="hidden sm:inline">{camera ? 'إيقاف' : 'الكاميرا'}</span></button>
      </form>
      <p className="text-xs text-slate">قارئ الباركود الخارجي يعمل كلوحة مفاتيح: ضع المؤشر في الحقل وامسح مباشرة.</p>
      {camera && <div className="relative rounded-[12px] overflow-hidden bg-ink-900 aspect-video"><video ref={video} className="w-full h-full object-cover" muted playsInline />
        <div className="absolute inset-x-10 top-1/2 h-0.5 bg-mint-400/80" /></div>}
      <FormError message={camErr ?? err} />
    </div>
    {result && <div className="md-card p-5 mt-4 space-y-4">
      <div className="text-xs text-slate" dir="ltr" style={{ textAlign: 'right' }}>{result.code}</div>
      {result.parsed.isGs1 && <div className="flex flex-wrap gap-2 text-sm">
        <Badge tone="ink">GS1</Badge>{result.parsed.gtin && <span>GTIN: <b dir="ltr">{result.parsed.gtin}</b></span>}
        {result.parsed.batch && <span>التشغيلة: <b dir="ltr">{result.parsed.batch}</b></span>}{result.parsed.expiry && <span>الانتهاء: <b>{fmtDate(result.parsed.expiry)}</b></span>}</div>}
      {med ? <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><Link to={`/inventory/${med.id}`} className="font-display text-xl font-semibold hover:underline">{med.name_ar}</Link>
            <div className="text-sm text-slate">{med.code} · {med.dosage_form}{med.strength ? ` · ${med.strength}` : ''}</div></div>
          <div className="flex gap-2">{can('inventory.receive') && <button className="md-btn-secondary" onClick={() => setDlg('in')}><PackagePlus size={18} />استلام</button>}
            {can('inventory.dispense') && <button className="md-btn-confirm" onClick={() => setDlg('out')}><PackageMinus size={18} />صرف</button>}</div></div>
        {result.matchedBatch && <p className="text-sm bg-mint-50 rounded-[10px] px-3 py-2">التشغيلة الممسوحة موجودة في المخزون: <b dir="ltr">{result.matchedBatch.batch_no}</b> · {fmtQty(result.matchedBatch.qty_on_hand)} {med.unit}</p>}
        {result.parsed.batch && !result.matchedBatch && <p className="text-sm bg-amber-50 rounded-[10px] px-3 py-2">التشغيلة <b dir="ltr">{result.parsed.batch}</b> غير موجودة في مخزونك. يمكنك استلامها الآن.</p>}
        <ul className="divide-y divide-line text-sm border border-line rounded-[12px]">{result.batches.length ? result.batches.map((b: any) => {
          const d = Math.round((new Date(b.exp_date).getTime() - Date.now()) / 86400_000);
          return <li key={b.batch_id + b.location_id} className="px-3 py-2 flex justify-between gap-2 items-center"><span><b dir="ltr">{b.batch_no}</b> <span className="text-xs text-slate">{b.branch_name} · {b.location_name}</span></span>
            <span className="flex items-center gap-2">{statusBadge(b.status)}<Badge tone={expiryTone(d)}>{daysLabel(d)}</Badge><b>{fmtQty(b.qty_on_hand)}</b></span></li>; })
          : <li className="px-3 py-3 text-slate">لا يوجد رصيد لهذا الدواء في نطاقك.</li>}</ul>
      </> : <div className="space-y-3">
        <p className="font-medium">هذا الباركود غير مربوط بأي دواء.</p>
        {can('barcode.manage') ? <form onSubmit={(e) => { e.preventDefault(); link.mutate(); }} className="space-y-3">
          <Field label="اربطه بدواء موجود"><MedicinePicker value={linkMed} onChange={setLinkMed} /></Field>
          <FormError message={link.error ? (link.error as ApiError).message : null} />
          <button className="md-btn-primary" disabled={!linkMed || link.isPending}><Link2 size={16} />ربط الباركود</button></form>
          : <p className="text-sm text-slate">اطلب من مسؤول الصيدلية ربطه بالدواء الصحيح.</p>}</div>}
    </div>}
    {med && <ReceiveDialog open={dlg === 'in'} onClose={() => setDlg('')} medicine={med} prefill={{ batchNo: result?.parsed.batch, expDate: result?.parsed.expiry }} />}
    {med && <DispenseDialog open={dlg === 'out'} onClose={() => setDlg('')} medicine={med} />}
  </div>;
}
