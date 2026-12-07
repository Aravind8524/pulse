import { randomBytes, randomInt, randomUUID } from 'node:crypto';

export const RATE_PER_MINUTE = 1; // rupees per started minute
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const MAX_TOPUP = 10_000;
const MINUTE = 60_000;

export type Clock = () => number;

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

interface User { id: string; phone: string; name: string; role: 'caller' | 'listener'; balance: number }
export interface Call {
  id: string; callerId: string; listenerId: string;
  startedAt: number; billedMinutes: number;
  status: 'active' | 'ended'; endedAt?: number;
  endReason?: 'hangup' | 'balance_exhausted';
}
export interface LedgerEntry {
  id: string; userId: string; type: 'topup' | 'call_debit';
  amount: number; callId?: string; minute?: number; at: number;
}

/**
 * All state lives here. Every method is synchronous, so on a single Node
 * thread each operation is atomic. With a real DB, wrap each in a transaction.
 */
export class PulseService {
  private users = new Map<string, User>();
  private byPhone = new Map<string, string>();
  private sessions = new Map<string, string>(); // token -> userId
  private otps = new Map<string, { code: string; expiresAt: number; attempts: number }>();
  private calls = new Map<string, Call>();
  private activeByCaller = new Map<string, string>(); // callerId -> callId
  private chargedKeys = new Set<string>(); // `${callId}:${minute}` — hard guard against double debit
  private topupKeys = new Map<string, LedgerEntry>();
  ledger: LedgerEntry[] = [];

  constructor(private now: Clock = Date.now, private devOtp = process.env.NODE_ENV !== 'production') {
    this.addUser({ id: 'caller-1', phone: '+910000000001', name: 'Caller', role: 'caller', balance: 0 });
    this.addUser({ id: 'asha', phone: '+910000000002', name: 'Asha', role: 'listener', balance: 0 });
  }

  private addUser(u: User) { this.users.set(u.id, u); this.byPhone.set(u.phone, u.id); }

  // ---------- auth ----------
  requestOtp(phone: string) {
    if (!/^\+\d{10,15}$/.test(phone ?? '')) throw new HttpError(400, 'invalid_phone');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.otps.set(phone, { code, expiresAt: this.now() + OTP_TTL_MS, attempts: 0 });
    console.log(`[mock-sms] OTP for ${phone}: ${code}`); // mock SMS
    return { sent: true, expires_in_seconds: OTP_TTL_MS / 1000, ...(this.devOtp ? { dev_code: code } : {}) };
  }

  verifyOtp(phone: string, code: string) {
    const otp = this.otps.get(phone);
    if (!otp) throw new HttpError(400, 'otp_not_requested');
    if (this.now() > otp.expiresAt) { this.otps.delete(phone); throw new HttpError(400, 'otp_expired'); }
    if (otp.code !== code) {
      if (++otp.attempts >= OTP_MAX_ATTEMPTS) this.otps.delete(phone);
      throw new HttpError(400, 'otp_invalid');
    }
    this.otps.delete(phone); // single use
    let id = this.byPhone.get(phone);
    if (!id) {
      id = randomUUID();
      this.addUser({ id, phone, name: phone, role: 'caller', balance: 0 });
    }
    const token = randomBytes(24).toString('hex');
    this.sessions.set(token, id);
    return { token, user: this.publicUser(this.users.get(id)!) };
  }

  authenticate(token: string | undefined): User {
    const id = token ? this.sessions.get(token) : undefined;
    const user = id ? this.users.get(id) : undefined;
    if (!user) throw new HttpError(401, 'unauthorized');
    return user;
  }

  private publicUser(u: User) { return { id: u.id, phone: u.phone, name: u.name, role: u.role }; }

  // ---------- wallet ----------
  getWallet(user: User) { this.sweepUser(user.id); return { balance: user.balance, currency: 'INR' }; }

  topUp(user: User, amount: unknown, idempotencyKey?: string) {
    if (!Number.isInteger(amount) || (amount as number) <= 0 || (amount as number) > MAX_TOPUP)
      throw new HttpError(400, 'invalid_amount', `amount must be an integer 1..${MAX_TOPUP}`);
    const k = idempotencyKey ? `${user.id}:${idempotencyKey}` : undefined;
    if (k && this.topupKeys.has(k)) return { balance: user.balance, replayed: true };
    const entry = this.record(user, 'topup', amount as number);
    if (k) this.topupKeys.set(k, entry);
    user.balance += amount as number;
    return { balance: user.balance };
  }

  listListeners() {
    return [...this.users.values()].filter(u => u.role === 'listener').map(u => ({ id: u.id, name: u.name }));
  }

  // ---------- calls ----------
  startCall(caller: User, listenerId: string) {
    const listener = this.users.get(listenerId);
    if (!listener || listener.role !== 'listener') throw new HttpError(404, 'listener_not_found');
    this.sweepUser(caller.id);

    // Double-tap safety: one active call per caller; a repeat start returns it.
    const existingId = this.activeByCaller.get(caller.id);
    if (existingId) {
      const existing = this.calls.get(existingId)!;
      if (existing.listenerId !== listenerId) throw new HttpError(409, 'call_in_progress');
      return { call: this.view(existing), created: false };
    }
    if (caller.balance < RATE_PER_MINUTE) throw new HttpError(402, 'insufficient_balance');

    const call: Call = {
      id: randomUUID(), callerId: caller.id, listenerId,
      startedAt: this.now(), billedMinutes: 0, status: 'active',
    };
    this.calls.set(call.id, call);
    this.activeByCaller.set(caller.id, call.id);
    this.settle(call); // debit the first minute on connect (listener auto-accepts)
    return { call: this.view(call), created: true };
  }

  getCall(user: User, id: string) {
    const call = this.owned(user, id);
    this.settle(call);
    return this.view(call);
  }

  heartbeat(user: User, id: string) {
    // Idempotent by construction: charges derive from elapsed server time,
    // not from the number of heartbeats received.
    const call = this.owned(user, id);
    this.settle(call);
    return this.view(call);
  }

  endCall(user: User, id: string) {
    const call = this.owned(user, id);
    this.settle(call);                       // bill anything already due first
    this.finish(call, this.now(), 'hangup'); // no-op if already ended
    return this.view(call);
  }

  /** Server-side sweeper: ends calls at zero balance even if the client vanished. */
  sweep() { for (const id of [...this.activeByCaller.values()]) this.settle(this.calls.get(id)!); }
  private sweepUser(userId: string) {
    const id = this.activeByCaller.get(userId); if (id) this.settle(this.calls.get(id)!);
  }

  // ---------- billing core ----------
  /**
   * Bills ₹1 per STARTED minute. Minute n is due at elapsed >= (n-1)*60s.
   * 0–59.9s => 1 minute, 61s => 2 minutes. If a due minute can't be paid,
   * the call ends exactly at the boundary of the last paid minute — no overdraft.
   */
  private settle(call: Call) {
    if (call.status !== 'active') return;
    const caller = this.users.get(call.callerId)!;
    const due = Math.floor((this.now() - call.startedAt) / MINUTE) + 1;
    while (call.billedMinutes < due) {
      const minute = call.billedMinutes + 1;
      if (caller.balance < RATE_PER_MINUTE) {
        this.finish(call, call.startedAt + call.billedMinutes * MINUTE, 'balance_exhausted');
        return;
      }
      const key = `${call.id}:${minute}`;
      if (!this.chargedKeys.has(key)) {
        this.chargedKeys.add(key);
        caller.balance -= RATE_PER_MINUTE;
        this.record(caller, 'call_debit', -RATE_PER_MINUTE, call.id, minute);
      }
      call.billedMinutes = minute;
    }
  }

  private finish(call: Call, at: number, reason: 'hangup' | 'balance_exhausted') {
    if (call.status === 'ended') return;
    call.status = 'ended'; call.endedAt = at; call.endReason = reason;
    this.activeByCaller.delete(call.callerId);
  }

  private owned(user: User, id: string): Call {
    const call = this.calls.get(id);
    if (!call || call.callerId !== user.id) throw new HttpError(404, 'call_not_found');
    return call;
  }

  private view(call: Call) {
    const caller = this.users.get(call.callerId)!;
    const end = call.endedAt ?? this.now();
    return {
      id: call.id, listener_id: call.listenerId, status: call.status,
      elapsed_seconds: Math.max(0, Math.floor((end - call.startedAt) / 1000)),
      billed_minutes: call.billedMinutes,
      balance: caller.balance, // server truth
      end_reason: call.endReason ?? null,
    };
  }

  private record(u: User, type: LedgerEntry['type'], amount: number, callId?: string, minute?: number) {
    const e: LedgerEntry = { id: randomUUID(), userId: u.id, type, amount, callId, minute, at: this.now() };
    this.ledger.push(e);
    return e;
  }
}
