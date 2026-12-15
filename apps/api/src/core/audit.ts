import type { Transaction } from 'kysely';
export interface AuditEntry {
  institutionId?: string | null; actorId?: string | null; action: string; entityType: string; entityId?: string | null;
  before?: unknown; after?: unknown; ip?: string | null; userAgent?: string | null; requestId?: string | null;
}
export async function audit(tx: Transaction<any> | any, e: AuditEntry) {
  await tx.insertInto('audit_logs').values({
    institution_id: e.institutionId ?? null, actor_id: e.actorId ?? null, action: e.action, entity_type: e.entityType,
    entity_id: e.entityId ?? null, before_data: e.before === undefined ? null : JSON.stringify(e.before),
    after_data: e.after === undefined ? null : JSON.stringify(e.after), ip: e.ip ?? null, user_agent: e.userAgent ?? null,
    request_id: e.requestId ?? null,
  }).execute();
}
