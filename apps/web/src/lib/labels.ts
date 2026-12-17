// تسميات الحالات وألوانها لكل أنواع المستندات
type Tone = 'mint' | 'amber' | 'red' | 'ink' | 'gray';
export const DISPOSAL: Record<string, [string, Tone]> = { draft: ['مسودة', 'gray'], submitted: ['بانتظار المراجعة', 'amber'], under_review: ['قيد المراجعة', 'amber'], returned: ['معاد للتعديل', 'red'],
  approved: ['معتمد', 'ink'], referred: ['محال للجهة المختصة', 'ink'], awaiting_pickup: ['بانتظار الاستلام', 'amber'], received: ['تم الاستلام', 'mint'], completed: ['مكتمل ومؤرشف', 'mint'], rejected: ['مرفوض', 'red'], cancelled: ['ملغى', 'gray'] };
export const DISPOSAL_REASON: Record<string, string> = { expired: 'منتهي الصلاحية', damaged: 'تالف', temperature_excursion: 'انحراف حراري', recalled: 'مسحوب', contaminated: 'ملوث', returned_unusable: 'مرتجع غير صالح', other: 'أخرى' };
export const DISPOSAL_ACTION: Record<string, string> = { create: 'إنشاء التقرير', edit: 'تعديل', submit: 'إرسال للمراجعة', start_review: 'بدء المراجعة', approve: 'اعتماد', return: 'إعادة للتعديل', reject: 'رفض',
  refer: 'إحالة', schedule_pickup: 'تحديد موعد الاستلام', receive: 'استلام كامل', partial_receive: 'استلام جزئي', close: 'إغلاق وأرشفة', cancel: 'إلغاء', reopen: 'إعادة فتح' };
export const TRANSFER: Record<string, [string, Tone]> = { pending_approval: ['بانتظار الموافقة', 'amber'], approved: ['معتمد — بانتظار الإرسال', 'ink'], dispatched: ['في الطريق', 'amber'], partially_received: ['استلام جزئي', 'amber'],
  received: ['مستلم', 'mint'], rejected: ['مرفوض', 'red'], cancelled: ['ملغى', 'gray'], draft: ['مسودة', 'gray'] };
export const PO: Record<string, [string, Tone]> = { new: ['جديد', 'gray'], under_review: ['قيد المراجعة', 'amber'], approved: ['معتمد', 'ink'], sent: ['مرسل للمورد', 'amber'], partially_received: ['استلام جزئي', 'amber'],
  completed: ['مكتمل', 'mint'], rejected: ['مرفوض', 'red'], cancelled: ['ملغى', 'gray'] };
export const RECALL: Record<string, [string, Tone]> = { open: ['جديد', 'red'], in_progress: ['قيد التنفيذ', 'amber'], closed: ['مغلق', 'mint'] };
export const RECALL_SEVERITY: Record<string, string> = { class_1: 'الفئة الأولى (خطر جسيم)', class_2: 'الفئة الثانية', class_3: 'الفئة الثالثة', unspecified: 'غير محددة' };
export const RECALL_ACTION: Record<string, string> = { quarantined: 'عُزل بانتظار الإعادة', returned_to_supplier: 'أُعيد للمورد', handed_to_authority: 'سُلّم للجهة المختصة', destroyed: 'أُتلف', none_found: 'لم يوجد' };
export const SHIFT: Record<string, [string, Tone]> = { draft: ['مسودة', 'gray'], submitted: ['بانتظار الاستلام', 'amber'], acknowledged: ['اطّلع عليها المستلم', 'ink'], accepted: ['مستلمة', 'mint'] };
export const PRIORITY: Record<string, [string, Tone]> = { urgent: ['عاجل', 'red'], high: ['مرتفع', 'amber'], normal: ['عادي', 'gray'], low: ['منخفض', 'gray'] };
export const ITEM_KIND: Record<string, string> = { low_stock: 'نقص مخزون', pending_order: 'طلب لم يصل', pending_report: 'تقرير منتظر', storage_issue: 'مشكلة تخزين', task: 'مهمة', note: 'ملاحظة', incomplete_operation: 'عملية غير مكتملة' };
export const SUFFICIENCY: Record<string, [string, Tone]> = { insufficient: ['بيانات غير كافية', 'red'], limited: ['بيانات محدودة', 'amber'], adequate: ['بيانات كافية', 'ink'], strong: ['بيانات قوية', 'mint'] };
export const SECTOR: Record<string, string> = { government: 'حكومي', private: 'خاص' };
export const BRANCH_KIND: Record<string, string> = { pharmacy: 'صيدلية', hospital_pharmacy: 'صيدلية مستشفى', health_center: 'مركز صحي', warehouse: 'مستودع', administration: 'إدارة' };
export const LOC_KIND: Record<string, string> = { shelf: 'رفوف', room: 'غرفة', fridge: 'ثلاجة', freezer: 'مجمد', controlled_cabinet: 'خزانة مراقبة', quarantine_area: 'منطقة عزل', in_transit: 'قيد النقل' };
export const NOTE_KIND: Record<string, string> = { low_stock: 'نقص', expiry: 'صلاحية', temp_excursion: 'حرارة', recall: 'سحب', dead_stock: 'راكد', season: 'موسم', anomaly: 'استهلاك غير معتاد',
  disposal_submitted: 'تقرير تخلص', disposal_returned: 'تقرير تخلص', disposal_approved: 'تقرير تخلص', disposal_rejected: 'تقرير تخلص', disposal_referred: 'تقرير تخلص', disposal_pickup: 'تقرير تخلص', disposal_received: 'تقرير تخلص',
  transfer_request: 'تحويل', transfer_approve: 'تحويل', transfer_reject: 'تحويل', transfer_dispatch: 'تحويل', transfer_dispatched: 'تحويل', transfer_received: 'تحويل',
  po_review: 'شراء', po_approved: 'شراء', po_rejected: 'شراء', po_sent: 'شراء', po_received: 'شراء', shift_handover: 'مناوبة', shift_comment: 'مناوبة', shift_accepted: 'مناوبة' };
export const RX_CLASS: Record<string, [string, 'mint' | 'amber' | 'red' | 'ink' | 'gray']> = { otc: ['بدون وصفة', 'mint'], prescription: ['بوصفة طبية', 'ink'], controlled: ['مراقب — وصفة خاصة', 'red'] };
