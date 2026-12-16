import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authenticate, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { uuid } from '../../core/helpers.js';
import { withTenant } from '../../db.js';

const MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'];
const OWNERS = ['disposal_report', 'recall', 'temperature_excursion', 'goods_receipt', 'transfer'];
const PERMS: Record<string, string[]> = { disposal_report: ['disposal.create', 'disposal.review', 'disposal.approve', 'disposal.refer', 'disposal.receive', 'disposal.view_all'],
  recall: ['recalls.manage'], temperature_excursion: ['storage.record', 'storage.assess'], goods_receipt: ['procurement.receive', 'procurement.approve'], transfer: ['transfers.request', 'transfers.dispatch', 'transfers.approve'] };
const allowed = (perms: Set<string>, owner: string) => PERMS[owner].some((p) => perms.has(p));

export async function attachmentRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  app.get('/api/attachments', auth, async (req) => {
    const q = z.object({ ownerType: z.enum(OWNERS as [string, ...string[]]), ownerId: uuid }).parse(req.query);
    if (!allowed(req.auth!.permissions, q.ownerType)) throw Forbidden();
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('attachments as a').innerJoin('users as u', 'u.id', 'a.uploaded_by')
      .select(['a.id', 'a.file_name', 'a.mime_type', 'a.size_bytes', 'a.label', 'a.uploaded_at', 'u.full_name_ar as uploaded_by_name'])
      .where('a.owner_type', '=', q.ownerType).where('a.owner_id', '=', q.ownerId).where('a.deleted_at', 'is', null).orderBy('a.uploaded_at').execute() }));
  });
  // حد 3 ميغابايت للملف: جسم الطلب بترميز base64 يبقى دون حد منصة الاستضافة (4.5 ميغابايت)
  app.post('/api/attachments', { ...auth, bodyLimit: 4_300_000 }, async (req) => {
    const b = z.object({ ownerType: z.enum(OWNERS as [string, ...string[]]), ownerId: uuid, fileName: z.string().trim().min(1).max(200),
      mimeType: z.string(), contentBase64: z.string().max(4_200_000), label: z.string().trim().max(120).optional().nullable() }).parse(req.body);
    if (!allowed(req.auth!.permissions, b.ownerType)) throw Forbidden();
    if (!MIME.includes(b.mimeType)) throw BadRequest('نوع الملف غير مسموح (PDF أو صورة أو Excel أو CSV فقط)');
    const data = Buffer.from(b.contentBase64, 'base64');
    if (!data.length || data.length > 3 * 1024 * 1024) throw BadRequest('حجم الملف يجب ألا يتجاوز 3 ميغابايت');
    // تحقق من توقيع الملف الفعلي وليس الامتداد فقط
    const sig = data.subarray(0, 4).toString('hex');
    const okSig = b.mimeType === 'application/pdf' ? sig === '25504446' : b.mimeType === 'image/png' ? sig === '89504e47' : b.mimeType === 'image/jpeg' ? sig.startsWith('ffd8')
      : b.mimeType.includes('spreadsheet') ? sig === '504b0304' : b.mimeType === 'image/webp' ? data.subarray(8, 12).toString() === 'WEBP' : true;
    if (!okSig) throw BadRequest('محتوى الملف لا يطابق نوعه المعلن');
    return withTenant(tenant(req), async (tx) => {
      const id = randomUUID();
      await tx.insertInto('attachments').values({ id, institution_id: req.auth!.institutionId, owner_type: b.ownerType, owner_id: b.ownerId, file_name: b.fileName,
        mime_type: b.mimeType, size_bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), storage_key: `db:${id}`, uploaded_by: req.auth!.userId, label: b.label ?? null }).execute();
      await tx.insertInto('attachment_blobs').values({ attachment_id: id, institution_id: req.auth!.institutionId, data }).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'attach', entityType: b.ownerType, entityId: b.ownerId, after: { file: b.fileName, label: b.label } });
      return { id };
    });
  });
  app.get('/api/attachments/:id/file', auth, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const f = await withTenant(tenant(req), (tx) => tx.selectFrom('attachments as a').innerJoin('attachment_blobs as b', 'b.attachment_id', 'a.id')
      .select(['a.file_name', 'a.mime_type', 'b.data']).where('a.id', '=', id).where('a.deleted_at', 'is', null).executeTakeFirst());
    if (!f) throw NotFound('الملف غير موجود');
    reply.header('content-type', f.mime_type).header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.file_name)}`).header('x-content-type-options', 'nosniff');
    return reply.send(f.data);
  });
}
