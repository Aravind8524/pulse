import express, { NextFunction, Request, Response } from 'express';
import { HttpError, PulseService } from './service.js';

export function createApp(svc: PulseService) {
  const app = express();
  app.use(express.json());

  const auth = (req: Request) => svc.authenticate(req.headers.authorization?.replace(/^Bearer /, ''));

  app.post('/auth/otp/request', (req, res) => res.json(svc.requestOtp(req.body?.phone)));
  app.post('/auth/otp/verify', (req, res) => res.json(svc.verifyOtp(req.body?.phone, String(req.body?.code ?? ''))));

  app.get('/wallet', (req, res) => res.json(svc.getWallet(auth(req))));
  app.post('/wallet/topups', (req, res) =>
    res.status(201).json(svc.topUp(auth(req), req.body?.amount, req.header('Idempotency-Key'))));

  app.get('/listeners', (req, res) => { auth(req); res.json(svc.listListeners()); });

  app.post('/calls', (req, res) => {
    const { call, created } = svc.startCall(auth(req), req.body?.listener_id);
    res.status(created ? 201 : 200).json(call);
  });
  app.get('/calls/:id', (req, res) => res.json(svc.getCall(auth(req), req.params.id)));
  app.post('/calls/:id/heartbeat', (req, res) => res.json(svc.heartbeat(auth(req), req.params.id)));
  app.post('/calls/:id/end', (req, res) => res.json(svc.endCall(auth(req), req.params.id)));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message });
    console.error(err);
    res.status(500).json({ error: 'internal_error' });
  });
  return app;
}
