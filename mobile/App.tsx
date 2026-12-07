import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Button, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, CallView } from './api';

const HEARTBEAT_MS = 15_000;
const POLL_MS = 1_000;
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function App() {
  const [token, setToken] = useState<string>();
  const [balance, setBalance] = useState<number>();
  const [call, setCall] = useState<CallView>();
  const [finished, setFinished] = useState<CallView>();

  const refreshWallet = useCallback(async (tk = token) => {
    if (!tk) return;
    setBalance((await api<{ balance: number }>('/wallet', tk)).balance);
  }, [token]);

  if (!token) return <Login onLogin={tk => { setToken(tk); refreshWallet(tk); }} />;
  if (call) return (
    <InCall token={token} initial={call}
      onDone={final => { setCall(undefined); setFinished(final); setBalance(final.balance); }} />
  );
  return (
    <Home token={token} balance={balance} finished={finished}
      refresh={refreshWallet} onCall={setCall} />
  );
}

function Login({ onLogin }: { onLogin: (t: string) => void }) {
  const [phone, setPhone] = useState('+910000000001');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return; setBusy(true);
    try { await fn(); } catch (e: any) { Alert.alert('Error', e.message); } finally { setBusy(false); }
  };
  return (
    <SafeAreaView style={s.c}>
      <Text style={s.h}>Pulse</Text>
      <TextInput style={s.in} value={phone} onChangeText={setPhone} keyboardType="phone-pad" editable={!sent} />
      {sent && <TextInput style={s.in} value={code} onChangeText={setCode} placeholder="OTP" keyboardType="number-pad" />}
      {!sent
        ? <Button title="Send OTP" disabled={busy} onPress={() => run(async () => {
            const r = await api<{ dev_code?: string }>('/auth/otp/request', undefined, 'POST', { phone });
            if (r.dev_code) setCode(r.dev_code); // dev convenience: server returns code in dev
            setSent(true);
          })} />
        : <Button title="Verify" disabled={busy} onPress={() => run(async () => {
            const r = await api<{ token: string }>('/auth/otp/verify', undefined, 'POST', { phone, code });
            onLogin(r.token);
          })} />}
    </SafeAreaView>
  );
}

function Home(p: { token: string; balance?: number; finished?: CallView; refresh: () => void; onCall: (c: CallView) => void }) {
  const [busy, setBusy] = useState(false);
  const starting = useRef(false); // synchronous double-tap guard (server is also idempotent)
  useEffect(() => { p.refresh(); }, []);
  const topUp = async () => {
    try { await api('/wallet/topups', p.token, 'POST', { amount: 5 }); p.refresh(); }
    catch (e: any) { Alert.alert('Error', e.message); }
  };
  const start = async () => {
    if (starting.current) return;
    starting.current = true; setBusy(true);
    try { p.onCall(await api<CallView>('/calls', p.token, 'POST', { listener_id: 'asha' })); }
    catch (e: any) { Alert.alert('Cannot start call', e.message); }
    finally { starting.current = false; setBusy(false); }
  };
  return (
    <SafeAreaView style={s.c}>
      <Text style={s.h}>Wallet</Text>
      <Text style={s.big}>₹{p.balance ?? '…'}</Text>
      <Button title="Top up ₹5" onPress={topUp} />
      <View style={{ height: 24 }} />
      <Button title="Call Asha" disabled={busy} onPress={start} />
      {p.finished && (
        <Text style={s.note}>
          Last call: {mmss(p.finished.elapsed_seconds)}, {p.finished.billed_minutes} min billed
          {p.finished.end_reason === 'balance_exhausted' ? ' — ended: balance reached zero' : ' — you hung up'}
        </Text>
      )}
    </SafeAreaView>
  );
}

function InCall({ token, initial, onDone }: { token: string; initial: CallView; onDone: (c: CallView) => void }) {
  const [v, setV] = useState<CallView>(initial); // everything shown comes from the server
  const [ending, setEnding] = useState(false);
  const done = useRef(false);

  const apply = useCallback((n: CallView) => {
    setV(n);
    if (n.status === 'ended' && !done.current) { done.current = true; onDone(n); }
  }, [onDone]);

  useEffect(() => {
    const beat = () => api<CallView>(`/calls/${initial.id}/heartbeat`, token, 'POST').then(apply).catch(() => {});
    const poll = () => api<CallView>(`/calls/${initial.id}`, token).then(apply).catch(() => {});
    beat();
    const hb = setInterval(beat, HEARTBEAT_MS);
    const pl = setInterval(poll, POLL_MS);
    return () => { clearInterval(hb); clearInterval(pl); };
  }, [initial.id, token, apply]);

  const end = async () => {
    if (ending) return; setEnding(true);
    try { apply(await api<CallView>(`/calls/${initial.id}/end`, token, 'POST')); }
    catch (e: any) { Alert.alert('Error', e.message); setEnding(false); }
  };
  return (
    <SafeAreaView style={s.c}>
      <Text style={s.h}>Calling Asha</Text>
      <Text style={s.big}>{mmss(v.elapsed_seconds)}</Text>
      <Text style={s.note}>Balance: ₹{v.balance}</Text>
      {ending ? <ActivityIndicator /> : <Button title="End" color="#c00" onPress={end} />}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  c: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  h: { fontSize: 28, fontWeight: '700' },
  big: { fontSize: 56, fontWeight: '700' },
  in: { borderWidth: 1, borderColor: '#999', borderRadius: 8, padding: 12, fontSize: 18 },
  note: { fontSize: 16, color: '#444' },
});
