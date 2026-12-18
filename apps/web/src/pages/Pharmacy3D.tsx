import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Search, RotateCcw, MapPin, X, Box as BoxIcon } from 'lucide-react';
import { PageHeader, useApi } from '../components/ui';
import { Empty, ErrorState, Loading } from '../components/States';
import { fmtDate, fmtQty } from '../lib/format';

type Item = { medicine_id: string; code: string; name_ar: string; name_en: string | null; strength: string | null; unit: string; rx_class: string; shelf_no: string; level: number; slot: number;
  note: string | null; location_name: string | null; location_kind: string | null; qty_available: string; qty_on_hand: string; qty_expired: string; nearest_expiry: string | null; days_left: number | null; min_qty: string };
type Status = 'ok' | 'low' | 'soon' | 'expired' | 'out';
const ST: Record<Status, { label: string; color: string; text: string }> = {
  ok: { label: 'متوفر', color: '#3CCB8F', text: '#0E5A3A' },
  low: { label: 'عند الحد الأدنى', color: '#F2C94C', text: '#6B5200' },
  soon: { label: 'ينتهي خلال 90 يوماً', color: '#E9A23B', text: '#7A4A00' },
  expired: { label: 'فيه دفعة منتهية', color: '#C21D30', text: '#7A0F1C' },
  out: { label: 'نافد', color: '#9AA0B8', text: '#3D4260' },
};
const statusOf = (it: Item): Status => {
  const avail = Number(it.qty_available);
  if (Number(it.qty_expired) > 0) return 'expired';
  if (avail <= 0) return 'out';
  if (it.days_left !== null && it.days_left <= 90) return 'soon';
  if (avail <= Number(it.min_qty)) return 'low';
  return 'ok';
};
const FILTERS: [string, string][] = [['all', 'الكل'], ['available', 'المتوفر'], ['soon', 'ينتهي قريباً'], ['expired', 'فيه منتهٍ'], ['out', 'نافد']];
const match = (f: string, s: Status) => f === 'all' || (f === 'available' ? s === 'ok' || s === 'low' || s === 'soon' : f === s);
const FONT = '"IBM Plex Sans Arabic", "Readex Pro", Tahoma, sans-serif';

function webglOk() { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } }

export function Pharmacy3DPage() {
  const [sp, setSp] = useSearchParams();
  const [branch, setBranch] = useState(sp.get('branch') ?? '');
  const q = useApi<any>(['shelves', branch], `/api/shelves${branch ? `?branchId=${branch}` : ''}`);
  const [sel, setSel] = useState<string | null>(sp.get('medicine'));
  const [filter, setFilter] = useState('all'); const [search, setSearch] = useState('');
  const items: Item[] = q.data?.items ?? [];
  const selected = items.find((i) => i.medicine_id === sel) ?? null;
  const counts = useMemo(() => items.reduce((a: Record<string, number>, i) => { const s = statusOf(i); a[s] = (a[s] ?? 0) + 1; return a; }, {}), [items]);
  const matches = search.trim().length >= 2 ? items.filter((i) => [i.name_ar, i.name_en ?? '', i.code].some((x) => x.toLowerCase().includes(search.trim().toLowerCase()))).slice(0, 8) : [];
  const gl = useMemo(webglOk, []);
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => { let ok = true; const done = () => ok && setFontsReady(true); const t = setTimeout(done, 1500);
    Promise.all([document.fonts.load(`700 34px "IBM Plex Sans Arabic"`), document.fonts.load(`800 58px "IBM Plex Sans Arabic"`)]).then(done, done);
    return () => { ok = false; clearTimeout(t); }; }, []);
  const pick = (id: string | null) => { setSel(id); const n = new URLSearchParams(sp); if (id) n.set('medicine', id); else n.delete('medicine'); setSp(n, { replace: true }); };

  return <div>
    <PageHeader title="الصيدلية ثلاثية الأبعاد" subtitle="الرفوف كما هي في الفرع، وعلى كل علبة اسم الدواء المتوفر في مكانه. اسحب للتدوير، وعجلة الفأرة للتقريب، واضغط أي علبة لعرض رصيدها وصلاحيتها" />
    {q.isLoading ? <Loading /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : <>
      <div className="flex flex-wrap gap-2 items-center mb-3">
        {q.data.branches.length > 1 && <select aria-label="الفرع" className="md-input w-auto" value={q.data.branchId} onChange={(e) => { setBranch(e.target.value); pick(null); }}>
          {q.data.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name_ar}</option>)}</select>}
        <div className="relative flex-1 min-w-56 max-w-md">
          <Search size={17} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate pointer-events-none" />
          <input className="md-input w-full pr-9" placeholder="ابحث عن دواء ليُضاء مكانه…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="بحث عن دواء في الرفوف"
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) { pick(matches[0].medicine_id); setSearch(''); } }} />
          {matches.length > 0 && <ul className="absolute z-20 mt-1 w-full bg-white rounded-[14px] border border-line shadow-lg overflow-hidden text-sm">{matches.map((m) => <li key={m.medicine_id}>
            <button className="w-full text-right px-3 py-2 hover:bg-sand flex justify-between gap-2" onClick={() => { pick(m.medicine_id); setSearch(''); }}><span className="truncate">{m.name_ar}</span><span className="text-xs text-slate shrink-0" dir="ltr">{m.shelf_no}-{m.level}-{m.slot}</span></button></li>)}</ul>}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="تصفية العلب">{FILTERS.map(([v, l]) => <button key={v} onClick={() => setFilter(v)} aria-pressed={filter === v}
          className={`rounded-full px-3 min-h-9 text-sm border ${filter === v ? 'bg-ink-800 text-white border-ink-800' : 'bg-white border-line hover:border-ink-200'}`}>{l}</button>)}</div>
      </div>
      {!items.length ? <Empty title="لا توجد أدوية لها مكان محدد على الرفوف في هذا الفرع" hint="حدّد مكان الدواء من بطاقته في المخزون (رقم الرف، المستوى، الخانة) ليظهر هنا." /> : <>
        {gl ? !fontsReady ? <div className="h-[62dvh] min-h-[420px] rounded-[20px] border border-line bg-[#EEF0F6] grid place-items-center text-sm text-slate">جارٍ تجهيز المجسم…</div> : <Scene items={items} shelves={q.data.shelves} selected={sel} filter={filter} onPick={pick} /> :
          <div className="md-card p-4 text-sm text-slate">المتصفح لا يدعم العرض ثلاثي الأبعاد (WebGL). القائمة أدناه تعرض نفس الأماكن.</div>}
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs" aria-label="دليل الألوان">{(Object.keys(ST) as Status[]).map((k) => <span key={k} className="inline-flex items-center gap-1.5">
          <i className="size-3 rounded-[4px] inline-block" style={{ background: ST[k].color }} />{ST[k].label} <b>{counts[k] ?? 0}</b></span>)}</div>
        {selected && <Detail it={selected} onClose={() => pick(null)} />}
        {q.data.unplaced?.length > 0 && <p className="mt-3 text-sm rounded-[12px] bg-amber-50 text-amber-800 border border-amber-200 px-3 py-2">
          {q.data.unplaced.length} دواء في المخزون بلا مكان محدد: {q.data.unplaced.slice(0, 6).map((u: any, k: number) => <span key={u.medicine_id}>{k ? '، ' : ''}<Link className="underline" to={`/inventory/${u.medicine_id}`}>{u.name_ar}</Link></span>)}{q.data.unplaced.length > 6 ? '…' : ''}</p>}
        <ShelfList items={items} filter={filter} sel={sel} onPick={pick} />
      </>}
    </>}
  </div>;
}

function Detail({ it, onClose }: { it: Item; onClose: () => void }) {
  const s = statusOf(it);
  return <div className="md-card p-4 mt-3 flex flex-wrap gap-4 items-start" aria-live="polite">
    <span className="grid place-items-center size-11 rounded-[14px] text-white shrink-0" style={{ background: ST[s].color }}><MapPin size={20} /></span>
    <div className="flex-1 min-w-56">
      <div className="flex items-center gap-2 flex-wrap"><h3 className="font-display font-semibold text-lg">{it.name_ar}</h3><span className="text-xs rounded-full px-2 leading-6" style={{ background: ST[s].color + '26', color: ST[s].text }}>{ST[s].label}</span></div>
      <p className="text-sm mt-1"><b>رف {it.shelf_no}</b> · المستوى <b>{it.level}</b> · الخانة <b>{it.slot}</b>{it.location_name ? ` · ${it.location_name}` : ''}{it.note ? ` · ${it.note}` : ''}</p>
      <p className="text-sm text-slate mt-1">المتاح للصرف <b className="text-ink-800">{fmtQty(it.qty_available)}</b> {it.unit}{Number(it.qty_expired) > 0 ? ` · منتهٍ ${fmtQty(it.qty_expired)}` : ''}{it.nearest_expiry ? ` · أقرب انتهاء ${fmtDate(it.nearest_expiry)}` : ''}</p>
    </div>
    <div className="flex gap-2"><Link to={`/inventory/${it.medicine_id}`} className="md-btn-secondary min-h-10 text-sm">بطاقة الدواء</Link>
      <button className="p-2 rounded-[12px] hover:bg-sand" onClick={onClose} aria-label="إلغاء التحديد"><X size={18} /></button></div>
  </div>;
}

function ShelfList({ items, filter, sel, onPick }: { items: Item[]; filter: string; sel: string | null; onPick: (id: string) => void }) {
  const shown = items.filter((i) => match(filter, statusOf(i)));
  const groups = [...new Set(shown.map((i) => i.shelf_no))];
  return <details className="md-card mt-4 group">
    <summary className="cursor-pointer px-4 py-3 font-display font-semibold flex items-center gap-2"><BoxIcon size={18} className="text-mint-600" />قائمة الرفوف ({shown.length} دواء)</summary>
    <div className="px-4 pb-4 grid md:grid-cols-2 xl:grid-cols-3 gap-3">{groups.map((g) => <div key={g} className="rounded-[14px] border border-line">
      <div className="px-3 py-2 bg-sand/60 rounded-t-[14px] text-sm font-semibold">رف {g}{shown.find((i) => i.shelf_no === g)?.location_name ? ` · ${shown.find((i) => i.shelf_no === g)!.location_name}` : ''}</div>
      <ul className="divide-y divide-line text-sm">{shown.filter((i) => i.shelf_no === g).map((i) => { const s = statusOf(i); return <li key={i.medicine_id}>
        <button onClick={() => { onPick(i.medicine_id); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className={`w-full text-right px-3 py-1.5 flex items-center gap-2 hover:bg-sand/50 ${sel === i.medicine_id ? 'bg-mint-50' : ''}`}>
          <i className="size-2.5 rounded-full shrink-0" style={{ background: ST[s].color }} aria-hidden /><span className="text-xs text-slate w-14 shrink-0" dir="ltr">{i.level}-{i.slot}</span>
          <span className="flex-1 truncate">{i.name_ar}</span><span className="text-xs text-slate">{fmtQty(i.qty_available)}</span></button></li>; })}</ul></div>)}</div>
  </details>;
}

/* ------------------------------ المشهد ثلاثي الأبعاد ------------------------------ */
const SLOT_W = 0.5, LEVEL_H = 0.64, DEPTH = 0.56, BOX = { w: 0.42, h: 0.48, d: 0.36 };

function drawLabel(ctx: CanvasRenderingContext2D, it: Item, s: Status) {
  const w = 256, h = 292; ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#FDFCF9'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = ST[s].color; ctx.fillRect(0, 0, w, 54);
  ctx.direction = 'rtl'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = s === 'low' ? '#3D3200' : '#ffffff'; ctx.font = `700 26px ${FONT}`; ctx.fillText(ST[s].label, w / 2, 29);
  // اسم الدواء على سطرين كحد أقصى
  ctx.fillStyle = '#1B1E4B'; const words = it.name_ar.split(' '); const lines: string[] = []; let cur = '';
  ctx.font = `700 34px ${FONT}`;
  for (const wd of words) { const t = cur ? `${cur} ${wd}` : wd; if (ctx.measureText(t).width > 232 && cur) { lines.push(cur); cur = wd; } else cur = t; }
  if (cur) lines.push(cur);
  const L = lines.slice(0, 3); if (lines.length > 3) L[2] = L[2] + '…';
  const fs = L.length >= 3 ? 28 : 34; ctx.font = `700 ${fs}px ${FONT}`;
  L.forEach((ln, k) => ctx.fillText(ln, w / 2, 112 + (k - (L.length - 1) / 2) * (fs + 6)));
  ctx.fillStyle = '#4A4E6E'; ctx.font = `600 24px ${FONT}`; ctx.fillText(`متاح ${fmtQty(it.qty_available)}`, w / 2, 214);
  ctx.fillStyle = '#E6E0D3'; ctx.fillRect(0, 244, w, 48);
  ctx.fillStyle = '#1B1E4B'; ctx.font = `700 26px ${FONT}`; ctx.direction = 'ltr'; ctx.fillText(`${it.shelf_no}-${it.level}-${it.slot}`, w / 2, 268);
}

function Scene({ items, shelves, selected, filter, onPick }: { items: Item[]; shelves: any[]; selected: string | null; filter: string; onPick: (id: string | null) => void }) {
  const wrap = useRef<HTMLDivElement>(null); const tip = useRef<HTMLDivElement>(null);
  const api = useRef<{ select: (id: string | null) => void; filter: (f: string) => void; reset: () => void } | null>(null);
  const pickRef = useRef(onPick); pickRef.current = onPick;

  useEffect(() => {
    const el = wrap.current!; let disposed = false;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.prepend(renderer.domElement); renderer.domElement.style.display = 'block'; renderer.domElement.setAttribute('aria-hidden', 'true');
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#EEF0F6'); scene.fog = new THREE.Fog('#EEF0F6', 30, 70);
    const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
    const controls = new OrbitControls(cam, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = Math.PI * 0.49; controls.minDistance = 2; controls.maxDistance = 40;
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc9cde0, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(6, 12, 10); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 15, bottom: -5, near: 1, far: 50 }); scene.add(sun);
    const M = (c: string | number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.05, ...o });
    const disposables: { dispose: () => void }[] = [];
    const add = <T extends THREE.Object3D>(o: T, p: THREE.Object3D = scene) => { p.add(o); return o; };
    const boxMesh = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, p: THREE.Object3D) => {
      const g = new THREE.BoxGeometry(w, h, d); disposables.push(g); const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; return add(o, p); };

    // تقسيم الوحدات على الجدران حسب نوع الموقع
    const units = shelves.map((s: any) => ({ ...s, levels: Math.max(3, s.levels), slots: Math.max(4, s.slots) }));
    const wallOf = (k: string | null) => (k === 'fridge' || k === 'freezer' ? 'left' : k === 'controlled_cabinet' || k === 'quarantine_area' ? 'right' : 'back');
    const back = units.filter((u) => wallOf(u.kind) === 'back'), left = units.filter((u) => wallOf(u.kind) === 'left'), right = units.filter((u) => wallOf(u.kind) === 'right');
    const widthOf = (u: any) => u.slots * SLOT_W + 0.24;
    const GAP = 0.45;
    const backW = back.reduce((s, u) => s + widthOf(u), 0) + Math.max(0, back.length - 1) * GAP;
    const halfX = Math.max(backW / 2, 3) + 1.1;
    const navy = M('#1B1E4B', { roughness: 0.45, metalness: 0.2 }), wood = M('#F3EEE4', { roughness: 0.8 }), board = M('#E6E0D3'), white = M('#FBFBF8'), glass = new THREE.MeshPhysicalMaterial({ color: '#cfe8ff', transparent: true, opacity: 0.16, roughness: 0.05, metalness: 0, depthWrite: false });
    disposables.push(navy, wood, board, white, glass);
    // أرضية وجدران
    const floorG = new THREE.PlaneGeometry(80, 80); disposables.push(floorG);
    const floor = add(new THREE.Mesh(floorG, M('#E2E4EE', { roughness: 0.95 }))); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    const wallG = new THREE.PlaneGeometry(halfX * 2 + 2, 6); disposables.push(wallG);
    const wall = add(new THREE.Mesh(wallG, M('#F7F5F0'))); wall.position.set(0, 3, -0.6); wall.receiveShadow = true;

    const slotPos: Record<string, { obj: THREE.Mesh; world: THREE.Vector3; item: Item }> = {};
    const boxes: THREE.Mesh[] = [];
    const labelGeo = new THREE.BoxGeometry(BOX.w, BOX.h, BOX.d); disposables.push(labelGeo);
    const signFor = (u: any) => {
      const c = document.createElement('canvas'); c.width = 512; c.height = 128; const x = c.getContext('2d')!;
      x.fillStyle = '#1B1E4B'; x.beginPath(); x.roundRect(0, 0, 512, 128, 40); x.fill();
      x.fillStyle = '#3CCB8F'; x.fillRect(430, 44, 40, 40);
      x.fillStyle = '#fff'; x.direction = 'rtl'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.font = `800 58px ${FONT}`; x.fillText(`رف ${u.shelfNo}`, 230, 54);
      if (u.location) { x.font = `500 24px ${FONT}`; x.fillStyle = '#C9CCE6'; x.fillText(u.location, 230, 102); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; disposables.push(t);
      const m = new THREE.MeshBasicMaterial({ map: t, transparent: true }); disposables.push(m); return m;
    };
    const signGeo = new THREE.PlaneGeometry(1.6, 0.4); disposables.push(signGeo);

    const buildUnit = (u: any, group: THREE.Group) => {
      const W = widthOf(u), H = u.levels * LEVEL_H + 0.25, kind = u.kind;
      const frame = kind === 'fridge' || kind === 'freezer' ? white : navy;
      boxMesh(W, H, 0.05, kind === 'fridge' || kind === 'freezer' ? M('#E8F1FA') : wood, 0, H / 2, -DEPTH / 2, group);
      [-1, 1].forEach((sd) => boxMesh(0.08, H, DEPTH, frame, sd * (W / 2 - 0.04), H / 2, 0, group));
      boxMesh(W, 0.08, DEPTH, frame, 0, H, 0, group); boxMesh(W, 0.1, DEPTH, frame, 0, 0.05, 0, group);
      for (let l = 1; l <= u.levels; l++) boxMesh(W - 0.1, 0.04, DEPTH - 0.04, board, 0, 0.1 + (l - 1) * LEVEL_H, 0, group);
      if (kind === 'fridge' || kind === 'freezer') { const d = boxMesh(W - 0.1, H - 0.1, 0.02, glass, 0, H / 2, DEPTH / 2, group); d.castShadow = false; boxMesh(W, 0.06, 0.04, M('#9EC9F0', { emissive: '#9EC9F0', emissiveIntensity: 0.6 }), 0, H - 0.08, DEPTH / 2 - 0.05, group); }
      if (kind === 'controlled_cabinet') boxMesh(0.12, 0.16, 0.06, M('#E9A23B', { metalness: 0.6, roughness: 0.3 }), W / 2 - 0.25, H / 2, DEPTH / 2 + 0.02, group);
      const sign = new THREE.Mesh(signGeo, signFor(u)); sign.position.set(0, H + 0.32, 0); group.add(sign);
      for (const it of items.filter((i) => i.shelf_no === u.shelfNo)) {
        const s = statusOf(it);
        const c = document.createElement('canvas'); c.width = 256; c.height = 292; drawLabel(c.getContext('2d')!, it, s);
        const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; disposables.push(tex);
        const side = M(ST[s].color, { roughness: 0.5 }), front = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }); disposables.push(side, front);
        const mesh = new THREE.Mesh(labelGeo, [side, side, side, side, front, side]); mesh.castShadow = mesh.receiveShadow = true;
        // الخانة 1 من اليمين، والمستوى 1 في الأسفل
        mesh.position.set(W / 2 - 0.12 - (it.slot - 0.5) * SLOT_W, 0.12 + (it.level - 1) * LEVEL_H + BOX.h / 2, 0.03);
        mesh.userData = { id: it.medicine_id, status: s }; group.add(mesh); boxes.push(mesh);
        slotPos[it.medicine_id] = { obj: mesh, world: new THREE.Vector3(), item: it };
      }
    };
    let x = backW / 2;
    for (const u of back) { const g = new THREE.Group(); const W = widthOf(u); g.position.set(x - W / 2, 0, 0); x -= W + GAP; buildUnit(u, g); scene.add(g); }
    let z = 0.9;
    for (const u of left) { const g = new THREE.Group(); const W = widthOf(u); g.rotation.y = Math.PI / 2; g.position.set(-halfX, 0, z + W / 2); z += W + GAP; buildUnit(u, g); scene.add(g); }
    z = 0.9;
    for (const u of right) { const g = new THREE.Group(); const W = widthOf(u); g.rotation.y = -Math.PI / 2; g.position.set(halfX, 0, z + W / 2); z += W + GAP; buildUnit(u, g); scene.add(g); }
    scene.updateMatrixWorld(true);
    Object.values(slotPos).forEach((p) => p.obj.getWorldPosition(p.world));

    // مؤشر التحديد
    const markerG = new THREE.ConeGeometry(0.13, 0.3, 20); disposables.push(markerG);
    const marker = add(new THREE.Mesh(markerG, M('#3CCB8F', { emissive: '#3CCB8F', emissiveIntensity: 0.5 }))); marker.rotation.x = Math.PI; marker.visible = false;
    const edgeG = new THREE.EdgesGeometry(new THREE.BoxGeometry(BOX.w + 0.06, BOX.h + 0.06, BOX.d + 0.06)); disposables.push(edgeG);
    const edge = add(new THREE.LineSegments(edgeG, new THREE.LineBasicMaterial({ color: '#1E7A55' }))); edge.visible = false;

    // الكاميرا الافتراضية
    const depthZ = Math.max(z, 3);
    const home = { pos: new THREE.Vector3(0, 3.8, Math.max(6.5, halfX * 1.2 + depthZ * 0.35)), target: new THREE.Vector3(0, 1.4, depthZ * 0.2) };
    cam.position.copy(home.pos); controls.target.copy(home.target);
    let fly: { p0: THREE.Vector3; p1: THREE.Vector3; t0: THREE.Vector3; t1: THREE.Vector3; t: number } | null = null;
    const flyTo = (pos: THREE.Vector3, target: THREE.Vector3) => { fly = { p0: cam.position.clone(), p1: pos, t0: controls.target.clone(), t1: target, t: 0 }; };
    let selId: string | null = null, filt = 'all';
    const applyLook = () => boxes.forEach((b) => {
      const on = match(filt, b.userData.status) || b.userData.id === selId;
      (b.material as THREE.MeshStandardMaterial[]).forEach((m) => { m.transparent = !on; m.opacity = on ? 1 : 0.14; m.emissive?.set(b.userData.id === selId ? '#3CCB8F' : '#000000'); m.emissiveIntensity = b.userData.id === selId ? 0.25 : 0; });
    });
    api.current = {
      select(id) {
        selId = id; const p = id ? slotPos[id] : null; marker.visible = edge.visible = !!p; applyLook();
        if (p) {
          edge.position.copy(p.world); edge.quaternion.copy(p.obj.getWorldQuaternion(new THREE.Quaternion()));
          const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(p.obj.getWorldQuaternion(new THREE.Quaternion()));
          flyTo(p.world.clone().add(normal.multiplyScalar(3.2)).add(new THREE.Vector3(0, 0.9, 0)), p.world.clone());
        }
      },
      filter(f) { filt = f; applyLook(); },
      reset() { flyTo(home.pos.clone(), home.target.clone()); },
    };

    // التفاعل: تمرير وضغط
    const ray = new THREE.Raycaster(); const ptr = new THREE.Vector2(); let downAt = { x: 0, y: 0 }; let hover: THREE.Mesh | null = null;
    const hit = (e: PointerEvent) => { const r = renderer.domElement.getBoundingClientRect(); ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ptr, cam); const h = ray.intersectObjects(boxes, false).find((i) => { const m = (i.object as THREE.Mesh); return match(filt, m.userData.status) || m.userData.id === selId; }); return h ? h.object as THREE.Mesh : null; };
    const onMove = (e: PointerEvent) => {
      const h = hit(e); hover = h; renderer.domElement.style.cursor = h ? 'pointer' : 'grab';
      const t = tip.current; if (!t) return;
      if (h) { const it = slotPos[h.userData.id].item; const r = el.getBoundingClientRect(); t.textContent = `${it.name_ar} · ${it.shelf_no}-${it.level}-${it.slot}`; t.style.left = `${e.clientX - r.left}px`; t.style.top = `${e.clientY - r.top - 14}px`; t.style.opacity = '1'; }
      else t.style.opacity = '0';
    };
    const onDown = (e: PointerEvent) => { downAt = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => { if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) return; const h = hit(e); pickRef.current(h ? h.userData.id : null); };
    const onLeave = () => { if (tip.current) tip.current.style.opacity = '0'; };
    renderer.domElement.addEventListener('pointermove', onMove); renderer.domElement.addEventListener('pointerdown', onDown); renderer.domElement.addEventListener('pointerup', onUp); renderer.domElement.addEventListener('pointerleave', onLeave);

    const resize = () => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%'; cam.aspect = w / h; cam.updateProjectionMatrix(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize();
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      if (disposed) return; const dt = Math.min(clock.getDelta(), 0.05);
      if (fly) { fly.t = Math.min(1, fly.t + dt / 0.9); const k = 1 - Math.pow(1 - fly.t, 3); cam.position.lerpVectors(fly.p0, fly.p1, k); controls.target.lerpVectors(fly.t0, fly.t1, k); if (fly.t >= 1) fly = null; }
      if (marker.visible && selId) { const p = slotPos[selId].world; marker.position.set(p.x, p.y + 0.5 + Math.sin(clock.elapsedTime * 3) * 0.06, p.z); marker.rotation.y += dt * 2; }
      if (hover) hover.scale.setScalar(1.04); boxes.forEach((b) => { if (b !== hover && b.scale.x !== 1) b.scale.setScalar(1); });
      controls.update(); renderer.render(scene, cam);
    });
    return () => {
      disposed = true; renderer.setAnimationLoop(null); ro.disconnect(); controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onMove); renderer.domElement.removeEventListener('pointerdown', onDown); renderer.domElement.removeEventListener('pointerup', onUp); renderer.domElement.removeEventListener('pointerleave', onLeave);
      disposables.forEach((d) => d.dispose()); renderer.dispose(); renderer.domElement.remove(); api.current = null;
    };
  }, [items, shelves]);

  useEffect(() => { api.current?.select(selected); }, [selected, items]);
  useEffect(() => { api.current?.filter(filter); }, [filter, items]);

  return <div ref={wrap} className="relative w-full h-[62dvh] min-h-[420px] rounded-[20px] overflow-hidden border border-line bg-[#EEF0F6]"
    role="img" aria-label={`مجسم ثلاثي الأبعاد لرفوف الصيدلية يضم ${items.length} دواء. القائمة أسفل المجسم تعرض نفس الأماكن نصياً.`}>
    <div ref={tip} className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-[10px] bg-ink-800 text-white text-xs px-2.5 py-1.5 whitespace-nowrap transition-opacity opacity-0" />
    <button onClick={() => api.current?.reset()} className="absolute top-3 left-3 z-10 md-btn-secondary min-h-9 text-sm bg-white/90"><RotateCcw size={15} />إعادة العرض</button>
    <p className="absolute bottom-3 right-3 z-10 text-xs text-slate bg-white/80 rounded-full px-3 py-1">اسحب للتدوير · العجلة أو إصبعان للتقريب</p>
  </div>;
}
