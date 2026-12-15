// الشعار مستخرج كمتجهات من دليل الهوية دون أي تعديل
export function Logo({ variant = 'horizontal', className = '' }: { variant?: 'horizontal' | 'horizontal-reversed' | 'vertical' | 'symbol'; className?: string }) {
  const file = variant === 'symbol' ? 'madad-symbol' : `madad-logo-${variant}`;
  return <img src={`/brand/${file}.svg`} alt="مَدَد MADAD" className={className} draggable={false} />;
}
