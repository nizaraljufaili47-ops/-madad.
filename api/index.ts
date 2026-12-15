// نقطة دخول Vercel: كل طلبات /api/* تُمرَّر إلى خادم Fastify نفسه المستخدم محلياً
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from '../apps/api/src/app.js';

const ready = buildApp().then(async (app) => { await app.ready(); return app; });
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await ready;
  app.server.emit('request', req, res);
}
