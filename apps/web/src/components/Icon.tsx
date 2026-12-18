import { Home, Package, ArrowLeftRight, CalendarClock, ScanBarcode, FileX2, ClipboardCheck, Building2, Truck, Undo2,
  Thermometer, Repeat, TrendingUp, PiggyBank, Pill, BarChart3, Bell, Users, Settings, Stethoscope, Box, type LucideProps } from 'lucide-react';
// أيقونات مؤقتة بنفس مواصفات الدليل (خط 1.75، أطراف دائرية، لون واحد) حتى إرفاق حزمة 07-icons
const MAP: Record<string, React.ComponentType<LucideProps>> = {
  home: Home, inventory: Package, movements: ArrowLeftRight, expiry: CalendarClock, barcode: ScanBarcode, disposal: FileX2,
  approvals: ClipboardCheck, branches: Building2, supplier: Truck, recall: Undo2, thermometer: Thermometer, shift: Repeat,
  forecast: TrendingUp, savings: PiggyBank, capsule: Pill, reports: BarChart3, 'alert-bell': Bell, user: Users, settings: Settings, prescription: Stethoscope, cube: Box,
};
export function Icon({ name, ...p }: { name: string } & LucideProps) {
  const C = MAP[name] ?? Package;
  return <C strokeWidth={1.75} size={20} aria-hidden {...p} />;
}
