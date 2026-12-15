import { Loader2, AlertCircle, Inbox } from 'lucide-react';
export const Loading = ({ label = 'جارٍ التحميل…' }: { label?: string }) => (
  <div role="status" className="flex items-center justify-center gap-2 py-16 text-slate"><Loader2 className="animate-spin" size={20} />{label}</div>
);
export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
    <AlertCircle className="text-red-600" size={28} /><p className="text-ink-800">{message}</p>
    {onRetry && <button className="md-btn-secondary" onClick={onRetry}>إعادة المحاولة</button>}
  </div>
);
export const Empty = ({ title, hint }: { title: string; hint?: string }) => (
  <div className="flex flex-col items-center gap-2 py-12 text-center"><Inbox className="text-ink-300" size={32} strokeWidth={1.75} />
    <p className="font-display font-semibold">{title}</p>{hint && <p className="text-sm text-slate max-w-md">{hint}</p>}</div>
);
