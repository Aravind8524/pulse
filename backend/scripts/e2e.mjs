// Real-time smoke test against a running server: node scripts/e2e.mjs
const A = process.env.API ?? 'http://localhost:3000';
const j = async (p, t, m = 'GET', b) => {
  const r = await fetch(A + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, b: await r.json() };
};
const phone = '+910000000001';
const o = await j('/auth/otp/request', null, 'POST', { phone });
const { b: { token } } = await j('/auth/otp/verify', null, 'POST', { phone, code: o.b.dev_code });
console.log('topup', (await j('/wallet/topups', token, 'POST', { amount: 2 })).b);
const [c1, c2] = await Promise.all([j('/calls', token, 'POST', { listener_id: 'asha' }), j('/calls', token, 'POST', { listener_id: 'asha' })]);
console.log('double-tap start:', c1.s, c2.s, 'same id =', c1.b.id === c2.b.id);
const id = c1.b.id; const t0 = Date.now();
while (true) {
  const hb = await j(`/calls/${id}/heartbeat`, token, 'POST');
  await j(`/calls/${id}/heartbeat`, token, 'POST'); // deliberate duplicate
  console.log(`t=${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(hb.b));
  if (hb.b.status === 'ended') break;
  await new Promise(r => setTimeout(r, 15000));
}
console.log('final wallet', (await j('/wallet', token)).b);
