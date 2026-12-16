import type { FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { sql } from '../db.js';

export interface Note { kind: string; severity?: 'info' | 'warning' | 'critical'; title: string; body?: string; link?: string; dedupeKey?: string }

// إشعار كل من يملك صلاحية معينة (مع احترام نطاق الفرع)، أو مستخدمين محددين
export async function notify(tx: Transaction<any>, req: FastifyRequest, target: { permission?: string; roleCodes?: string[]; branchId?: string | null; userIds?: string[]; excludeSelf?: boolean }, n: Note) {
  const inst = req.auth!.institutionId!;
  let ids: string[] = target.userIds ?? [];
  if (target.permission || target.roleCodes) {
    const rows = (await sql<{ user_id: string }>`
      SELECT DISTINCT m.user_id FROM midad.user_memberships m JOIN midad.roles r ON r.id = m.role_id
        LEFT JOIN midad.role_permissions rp ON rp.role_id = m.role_id
       WHERE m.institution_id = ${inst} AND m.is_active
         AND (${target.permission ?? null}::text IS NULL OR rp.permission_code = ${target.permission ?? null})
         AND (${target.roleCodes ?? null}::text[] IS NULL OR r.code = ANY(${target.roleCodes ?? null}::text[]))
         AND (${target.branchId ?? null}::uuid IS NULL OR m.branch_id IS NULL OR m.branch_id = ${target.branchId ?? null})`.execute(tx)).rows;
    ids = [...new Set([...ids, ...rows.map((r) => r.user_id)])];
  }
  if (target.excludeSelf) ids = ids.filter((i) => i !== req.auth!.userId);
  if (!ids.length) return 0;
  await tx.insertInto('notifications').values(ids.map((u) => ({ institution_id: inst, user_id: u, kind: n.kind, severity: n.severity ?? 'info', title: n.title,
    body: n.body ?? null, link: n.link ?? null, dedupe_key: n.dedupeKey ? `${n.dedupeKey}` : null })))
    .onConflict((oc) => oc.columns(['user_id', 'dedupe_key']).where('dedupe_key', 'is not', null).doNothing()).execute();
  return ids.length;
}
