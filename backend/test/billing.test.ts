import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { PulseService } from '../src/service.js';

let t = 1_000_000;
const clock = () => t;
const advance = (s: number) => { t += s * 1000; };
const PHONE = '+910000000001';

let svc: PulseService;
function login() {
  const { dev_code } = svc.requestOtp(PHONE) as any;
  return svc.verifyOtp(PHONE, dev_code).token;
}
function setup(balance: number) {
  svc = new PulseService(clock, true);
  const user = svc.authenticate(login());
  if (balance) svc.topUp(user, balance);
  return user;
}

describe('billing', () => {
  beforeEach(() => { t = 1_000_000; });

  it('1. double heartbeat in the same minute results in only one charge', () => {
    const user = setup(5);
    const { call } = svc.startCall(user, 'asha'); // debits minute 1 on connect
    expect(svc.getWallet(user).balance).toBe(4);
    advance(15);
    svc.heartbeat(user, call.id);
    svc.heartbeat(user, call.id);
    advance(15);
    svc.heartbeat(user, call.id);
    svc.heartbeat(user, call.id);
    expect(svc.getWallet(user).balance).toBe(4);
    expect(svc.ledger.filter(e => e.type === 'call_debit')).toHaveLength(1);
  });

  it('2. call auto-ends at zero balance with no extra debit', () => {
    const user = setup(2);
    const { call } = svc.startCall(user, 'asha'); // 2 -> 1
    advance(61);
    expect(svc.heartbeat(user, call.id).balance).toBe(0); // minute 2 paid
    advance(60);                                          // minute 3 due, cannot pay
    const v = svc.heartbeat(user, call.id);
    expect(v.status).toBe('ended');
    expect(v.end_reason).toBe('balance_exhausted');
    expect(v.balance).toBe(0);
    expect(v.elapsed_seconds).toBe(120); // ended at paid-through boundary
    advance(300);
    expect(svc.heartbeat(user, call.id).balance).toBe(0); // still no debit
    expect(svc.ledger.filter(e => e.type === 'call_debit')).toHaveLength(2);
  });

  it('a 61-second call bills ₹2', () => {
    const user = setup(5);
    const { call } = svc.startCall(user, 'asha');
    advance(61);
    svc.heartbeat(user, call.id);
    const v = svc.endCall(user, call.id);
    expect(v.billed_minutes).toBe(2);
    expect(v.balance).toBe(3);
  });

  it('sweeper ends the call at zero even when heartbeats stop', () => {
    const user = setup(1);
    const { call } = svc.startCall(user, 'asha');
    advance(120);
    svc.sweep();
    const v = svc.getCall(user, call.id);
    expect(v.status).toBe('ended');
    expect(v.balance).toBe(0);
  });

  it('cannot start a call with zero balance', () => {
    const user = setup(0);
    expect(() => svc.startCall(user, 'asha')).toThrow(/insufficient_balance/);
  });

  it('start-call is double-tap safe (one call, one debit)', () => {
    const user = setup(5);
    const a = svc.startCall(user, 'asha');
    const b = svc.startCall(user, 'asha');
    expect(b.call.id).toBe(a.call.id);
    expect(b.created).toBe(false);
    expect(svc.getWallet(user).balance).toBe(4);
  });

  it('end is idempotent and never bills twice', () => {
    const user = setup(5);
    const { call } = svc.startCall(user, 'asha');
    svc.endCall(user, call.id);
    svc.endCall(user, call.id);
    expect(svc.getWallet(user).balance).toBe(4);
  });
});

describe('auth + http', () => {
  it('rejects wrong / reused OTP and unauthenticated wallet', async () => {
    svc = new PulseService(clock, true);
    const app = createApp(svc);
    await request(app).get('/wallet').expect(401);
    const { body } = await request(app).post('/auth/otp/request').send({ phone: PHONE }).expect(200);
    await request(app).post('/auth/otp/verify').send({ phone: PHONE, code: '000x00' }).expect(400);
    await request(app).post('/auth/otp/verify').send({ phone: PHONE, code: body.dev_code }).expect(200);
    await request(app).post('/auth/otp/verify').send({ phone: PHONE, code: body.dev_code }).expect(400);
  });

  it('concurrent double POST /calls yields one call', async () => {
    svc = new PulseService(clock, true);
    const app = createApp(svc);
    const { body: o } = await request(app).post('/auth/otp/request').send({ phone: PHONE });
    const { body: s } = await request(app).post('/auth/otp/verify').send({ phone: PHONE, code: o.dev_code });
    const h = { Authorization: `Bearer ${s.token}` };
    await request(app).post('/wallet/topups').set(h).send({ amount: 5 }).expect(201);
    const [a, b] = await Promise.all([
      request(app).post('/calls').set(h).send({ listener_id: 'asha' }),
      request(app).post('/calls').set(h).send({ listener_id: 'asha' }),
    ]);
    expect(a.body.id).toBe(b.body.id);
    const w = await request(app).get('/wallet').set(h);
    expect(w.body.balance).toBe(4);
  });
});
