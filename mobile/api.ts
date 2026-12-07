// Set EXPO_PUBLIC_API_URL to http://<your-computer-LAN-IP>:3000 for a physical phone.
// Android emulator: http://10.0.2.2:3000
export const API = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';

export type CallView = {
  id: string; status: 'active' | 'ended'; elapsed_seconds: number;
  billed_minutes: number; balance: number; end_reason: 'hangup' | 'balance_exhausted' | null;
};

export async function api<T>(path: string, token?: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}
