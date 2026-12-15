#!/usr/bin/env bash
# اختبارات سلامة طبقة قاعدة البيانات — تُشغَّل على قاعدة فارغة بعد الترحيلات
set -u
H=${PGHOST:-/tmp}; DB=${DB:-midad_test}
OWN="psql -h $H -U midad_owner -d $DB -v ON_ERROR_STOP=1 -qtA"
APP="psql -h $H -U midad_app -d $DB -qtA"
PASS=0; FAIL=0
ok(){ echo "✅ $1"; PASS=$((PASS+1)); }
ko(){ echo "❌ $1 :: $2"; FAIL=$((FAIL+1)); }
# expect_ok "name" "sql"   |  expect_err "name" "sql" "pattern"
CTX_A="SET search_path=midad,public; SELECT set_config('app.institution_id','11111111-1111-1111-1111-111111111111',false), set_config('app.user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',false);"
CTX_B="SET search_path=midad,public; SELECT set_config('app.institution_id','22222222-2222-2222-2222-222222222222',false), set_config('app.user_id','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',false);"
run(){ $APP -c "$1" -c "$2" 2>&1; }
expect_ok(){ out=$(run "$CTX_A" "$2"); if echo "$out" | grep -q "ERROR"; then ko "$1" "$out"; else ok "$1"; fi; }
expect_err(){ out=$(run "${4:-$CTX_A}" "$2"); if echo "$out" | grep -q "$3"; then ok "$1"; else ko "$1" "$out"; fi; }

# ---------- بيانات اختبار ----------
$OWN <<'SQL' >/dev/null
SET search_path=midad,public;
SELECT set_config('app.platform_admin','on',false);
INSERT INTO institutions(id,code,name_ar,sector,is_demo) VALUES
 ('11111111-1111-1111-1111-111111111111','T-A','مؤسسة اختبار أ','government',true),
 ('22222222-2222-2222-2222-222222222222','T-B','مؤسسة اختبار ب','private',true);
INSERT INTO users(id,email,full_name_ar,password_hash,is_demo) VALUES
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','a@test.om','مستخدم أ','x',true),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','b@test.om','مستخدم ب','x',true);
INSERT INTO branches(id,institution_id,code,name_ar,kind) VALUES
 ('a0000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','BR1','صيدلية أ1','pharmacy'),
 ('a0000000-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','BR2','صيدلية أ2','pharmacy'),
 ('b0000000-0000-0000-0000-000000000001','22222222-2222-2222-2222-222222222222','BR1','صيدلية ب1','pharmacy');
INSERT INTO storage_locations(id,institution_id,branch_id,code,name_ar,kind) VALUES
 ('a1000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000001','S1','رف 1','shelf'),
 ('b1000000-0000-0000-0000-000000000001','22222222-2222-2222-2222-222222222222','b0000000-0000-0000-0000-000000000001','S1','رف 1','shelf');
INSERT INTO medicines(id,institution_id,code,name_ar,dosage_form,unit) VALUES
 ('a2000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','M1','باراسيتامول 500','أقراص','علبة');
INSERT INTO batches(id,institution_id,medicine_id,batch_no,exp_date,unit_cost) VALUES
 ('a3000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','a2000000-0000-0000-0000-000000000001','LOT-OK', current_date+400, 0.5),
 ('a3000000-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','a2000000-0000-0000-0000-000000000001','LOT-EXP', current_date-5, 0.5),
 ('a3000000-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','a2000000-0000-0000-0000-000000000001','LOT-Q', current_date+200, 0.5);
SQL

L=a1000000-0000-0000-0000-000000000001
B1=a3000000-0000-0000-0000-000000000001; BEXP=a3000000-0000-0000-0000-000000000002; BQ=a3000000-0000-0000-0000-000000000003

expect_ok  "استلام 100 وحدة عبر دفتر الحركات" "SELECT post_stock_movement('$B1','$L','receipt',100,'استلام','purchase_receipt',gen_random_uuid(),'c0000000-0000-0000-0000-000000000001');"
expect_ok  "صرف 30 وحدة" "SELECT post_stock_movement('$B1','$L','dispense',-30,'صرف');"
r=$($APP -c "$CTX_A" -c "SELECT qty_on_hand FROM stock_balances WHERE batch_id='$B1'" | tail -1)
[ "$r" = "70.000" ] && ok "الرصيد بعد الحركات = 70" || ko "الرصيد بعد الحركات" "$r"
expect_err "رفض صرف كمية أكبر من المتاح" "SELECT post_stock_movement('$B1','$L','dispense',-200);" "أكبر من المتاح"
expect_err "رفض كمية سالبة لحركة استلام" "SELECT post_stock_movement('$B1','$L','receipt',-5);" "اتجاه الكمية"
expect_err "رفض كمية صفرية" "SELECT post_stock_movement('$B1','$L','dispense',0);" "صفراً"
expect_err "رفض تكرار استلام نفس سطر المستند" "SELECT post_stock_movement('$B1','$L','receipt',100,'تكرار','purchase_receipt',gen_random_uuid(),'c0000000-0000-0000-0000-000000000001');" "duplicate key"
expect_err "منع التعديل المباشر للرصيد من حساب التطبيق" "UPDATE stock_balances SET qty_on_hand=999 WHERE batch_id='$B1';" "permission denied"
out=$($OWN -c "SET search_path=midad,public; SELECT set_config('app.platform_admin','on',false); UPDATE stock_balances SET qty_on_hand=999 WHERE batch_id='$B1';" 2>&1)
echo "$out" | grep -q "يجب تسجيل حركة" && ok "منع التعديل المباشر للرصيد حتى من مالك القاعدة (Trigger)" || ko "حارس الرصيد للمالك" "$out"
expect_err "منع تعديل سجل حركة" "UPDATE stock_movements SET qty_delta=1;" "permission denied"
out=$($OWN -c "SET search_path=midad,public; SELECT set_config('app.platform_admin','on',false); DELETE FROM stock_movements;" 2>&1)
echo "$out" | grep -q "غير قابل للتعديل" && ok "منع حذف سجل الحركات حتى من المالك" || ko "حذف الحركات" "$out"

# دفعة منتهية: إدخال رصيد افتتاحي ثم محاولة صرف
expect_ok  "رصيد افتتاحي لدفعة منتهية" "SELECT post_stock_movement('$BEXP','$L','opening_balance',10,'رصيد افتتاحي');"
expect_err "منع صرف دفعة منتهية الصلاحية" "SELECT post_stock_movement('$BEXP','$L','dispense',-1);" "منتهية الصلاحية"
expect_ok  "السماح بحركة تخلص للدفعة المنتهية" "SELECT post_stock_movement('$BEXP','$L','disposal',-10,'تخلص معتمد');"

# دفعة معزولة
expect_ok  "رصيد افتتاحي لدفعة ستُعزل" "SELECT post_stock_movement('$BQ','$L','opening_balance',20);"
$OWN -c "SET search_path=midad,public; SELECT set_config('app.platform_admin','on',false); UPDATE batches SET status='quarantined', status_reason='تجاوز حرارة' WHERE id='$BQ';" >/dev/null
expect_err "منع صرف دفعة معزولة" "SELECT post_stock_movement('$BQ','$L','dispense',-1);" "quarantined"
expect_err "منع تحويل دفعة معزولة" "SELECT post_stock_movement('$BQ','$L','transfer_out',-1);" "quarantined"

# الحجز
expect_ok  "حجز 60 من 70 لتحويل" "SELECT reserve_stock('$B1','$L',60,'transfer','d0000000-0000-0000-0000-000000000001');"
expect_err "منع صرف الكمية المحجوزة" "SELECT post_stock_movement('$B1','$L','dispense',-20);" "غير المحجوزة"
expect_ok  "صرف من غير المحجوز (10)" "SELECT post_stock_movement('$B1','$L','dispense',-10);"
expect_ok  "ترحيل تحويل يستهلك الحجز" "SELECT post_stock_movement('$B1','$L','transfer_out',-60,'تحويل',NULL,NULL,NULL,NULL,true);"
r=$($APP -c "$CTX_A" -c "SELECT qty_on_hand||'/'||qty_reserved FROM stock_balances WHERE batch_id='$B1'" | tail -1)
[ "$r" = "0.000/0.000" ] && ok "الرصيد والحجز بعد التحويل = 0/0" || ko "الرصيد بعد التحويل" "$r"

# العزل بين المؤسسات
r=$($APP -c "$CTX_B" -c "SELECT count(*) FROM batches" | tail -1)
[ "$r" = "0" ] && ok "المؤسسة ب لا ترى دفعات المؤسسة أ (RLS)" || ko "RLS دفعات" "$r"
r=$($APP -c "$CTX_B" -c "SELECT count(*) FROM stock_movements" | tail -1)
[ "$r" = "0" ] && ok "المؤسسة ب لا ترى حركات المؤسسة أ" || ko "RLS حركات" "$r"
expect_err "منع ترحيل حركة على دفعة مؤسسة أخرى" "SELECT post_stock_movement('$B1','$L','receipt',5);" "غير موجودة ضمن المؤسسة" "$CTX_B"
expect_err "منع إدراج دواء باسم مؤسسة أخرى" "INSERT INTO medicines(institution_id,code,name_ar,dosage_form,unit) VALUES ('11111111-1111-1111-1111-111111111111','X','x','x','x');" "row-level security" "$CTX_B"
expect_err "منع الحركة دون سياق مستخدم" "SELECT midad.post_stock_movement('$B1','$L','receipt',5);" "غير محدد" "SET search_path=midad,public;"

# التزامن: جلستان تصرفان 30 من رصيد 40 في الوقت نفسه
expect_ok  "استلام 40 لاختبار التزامن" "SELECT post_stock_movement('$B1','$L','receipt',40);"
( $APP -c "$CTX_A" -c "BEGIN; SELECT post_stock_movement('$B1','$L','dispense',-30); SELECT pg_sleep(1.5); COMMIT;" > /tmp/c1.txt 2>&1 ) &
sleep 0.3
( $APP -c "$CTX_A" -c "BEGIN; SELECT post_stock_movement('$B1','$L','dispense',-30); COMMIT;" > /tmp/c2.txt 2>&1 ) &
wait
r=$($APP -c "$CTX_A" -c "SELECT qty_on_hand FROM stock_balances WHERE batch_id='$B1'" | tail -1)
if [ "$r" = "10.000" ] && grep -q "أكبر من المتاح" /tmp/c2.txt; then ok "عمليتا صرف متزامنتان: نجحت واحدة ورُفضت الأخرى، الرصيد 10"; else ko "التزامن" "$r $(cat /tmp/c2.txt)"; fi

# انقطاع الاتصال أثناء العملية: Transaction لا يُثبَّت
$APP -c "$CTX_A" -c "BEGIN; SELECT post_stock_movement('$B1','$L','dispense',-5); SELECT pg_terminate_backend(pg_backend_pid());" >/dev/null 2>&1
r=$($APP -c "$CTX_A" -c "SELECT qty_on_hand FROM stock_balances WHERE batch_id='$B1'" | tail -1)
[ "$r" = "10.000" ] && ok "انقطاع الاتصال قبل التثبيت لا يغيّر الرصيد" || ko "انقطاع الاتصال" "$r"

# تطابق الرصيد مع مجموع الحركات
r=$($APP -c "$CTX_A" -c "SELECT bool_and(sb.qty_on_hand = m.s) FROM stock_balances sb JOIN (SELECT batch_id, location_id, sum(qty_delta) s FROM stock_movements GROUP BY 1,2) m USING (batch_id, location_id)" | tail -1)
[ "$r" = "t" ] && ok "كل رصيد يساوي مجموع حركاته (Ledger reconciliation)" || ko "تطابق الدفتر" "$r"

# تقرير تخلص مقفل
$OWN <<'SQL' >/dev/null
SET search_path=midad,public; SELECT set_config('app.platform_admin','on',false);
INSERT INTO workflow_templates(id,institution_id,doc_type,name_ar) VALUES ('e0000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','disposal_report','افتراضي');
INSERT INTO disposal_reports(id,institution_id,branch_id,number,template_id,status,prepared_by,is_locked,approved_by,approved_at)
VALUES ('e1000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000001','DSP-T-1','e0000000-0000-0000-0000-000000000001','approved','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',true,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',now());
SQL
expect_err "منع تعديل تقرير تخلص معتمد" "UPDATE disposal_reports SET notes='تعديل' WHERE number='DSP-T-1';" "مقفل"
expect_err "منع حذف تقرير تخلص بعد الإرسال" "DELETE FROM disposal_reports WHERE number='DSP-T-1';" "لا يمكن حذف"
expect_err "منع رفض تقرير دون سبب" "UPDATE disposal_reports SET status='rejected' WHERE number='DSP-T-1';" "check constraint"
expect_err "منع تحويل إلى الفرع نفسه" "INSERT INTO transfers(institution_id,number,from_branch_id,to_branch_id,requested_by) VALUES ('11111111-1111-1111-1111-111111111111','TR-1','a0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');" "check constraint"

echo "-----"; echo "PASSED=$PASS FAILED=$FAIL"
