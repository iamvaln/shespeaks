// Vigie: the external service that checks the contact details a candidate gives (email, phone, IP, name).
// A failure of Vigie (disabled, slow, unreachable, any non-2xx, unreadable body) never blocks a candidate: every function here
// answers instead of throwing. The key and the values sent (email, number, IP, name) are never logged.
import { isIP } from 'node:net';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

export type VigieField = 'email' | 'phone' | 'ip' | 'username' | 'display_name';
export type VigieReason = { code: string; field: VigieField; severity: 'block' | 'review'; detail?: string };
export type VigieCheck =
  | { ok: true; checkId: string; verdict: 'allow' | 'review' | 'block'; reasons: VigieReason[]; lineType?: string }
  | { ok: false; reason: 'disabled' | 'timeout' | 'network' | 'http' | 'bad_body'; status?: number };

const TIMEOUT_MS = 5000;
const VERDICTS = ['allow', 'review', 'block'];

type Env = Record<string, string | undefined>;
let fetcher: typeof fetch | null = null;
/** Tests replace fetch to see what would be sent; null restores the global one. */
export const setVigieFetch = (f: typeof fetch | null) => { fetcher = f; };

const config = (env: Env = process.env) => {
  const url = env.VIGIE_URL?.trim().replace(/\/+$/, '');
  const key = env.VIGIE_API_KEY?.trim();
  return url && key ? { url, key } : null;
};

/** On when both VIGIE_URL and VIGIE_API_KEY are set; read at each call, never when the module loads. */
export const vigieEnabled = (env: Env = process.env): boolean => !!config(env);

/** A number in international format (+country code…), or null when it cannot be read. */
export const toE164 = (raw: string): string | null => parsePhoneNumberFromString(raw.trim())?.number ?? null;

type Outcome = { res: Response } | { fail: 'timeout' | 'network' };

async function call(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<Outcome | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const res = await (fetcher ?? globalThis.fetch)(`${cfg.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { res };
  } catch (e) {
    const fail = (e as { name?: string })?.name === 'TimeoutError' ? 'timeout' : 'network';
    console.warn(`vigie: injoignable (${fail})`);
    return { fail };
  }
}

// 401 and 422 mean our request or key is wrong (someone must act); 429, 5xx and the rest are transient.
const logStatus = (path: string, status: number) => (status === 401 || status === 422 ? console.error : console.warn)(`vigie: ${path} ${status}`);

export async function checkContact(i: { email?: string; phone?: string; ip?: string; name?: string; accountRef?: number }): Promise<VigieCheck> {
  const body: Record<string, string> = {};
  const email = i.email?.trim();
  if (email) body.email = email;
  const phone = i.phone ? toE164(i.phone) : null;
  if (phone) body.phone = phone;
  const ip = i.ip?.trim();
  if (ip && isIP(ip)) body.ip = ip;
  const name = i.name?.trim();
  if (name) body.display_name = name;
  if (i.accountRef !== undefined) body.account_ref = String(i.accountRef);

  const out = await call('POST', '/v1/check', body);
  if (!out) return { ok: false, reason: 'disabled' };
  if ('fail' in out) return { ok: false, reason: out.fail };
  const { res } = out;
  if (!res.ok) { logStatus('/v1/check', res.status); return { ok: false, reason: 'http', status: res.status }; }

  let data: any;
  try { data = await res.json(); } catch { data = null; }
  if (!data || typeof data.check_id !== 'string' || !VERDICTS.includes(data.verdict) || !Array.isArray(data.reasons)) {
    console.warn('vigie: /v1/check réponse illisible');
    return { ok: false, reason: 'bad_body' };
  }
  const lineType = typeof data.phone?.line_type === 'string' ? data.phone.line_type : undefined;
  return { ok: true, checkId: data.check_id, verdict: data.verdict, reasons: data.reasons, ...(lineType ? { lineType } : {}) };
}

/** Ties a check to the candidate's account so Vigie can re-check it later. Best effort. */
export async function linkAccount(checkId: string, candidateId: number): Promise<void> {
  const out = await call('POST', '/v1/accounts', { check_id: checkId, account_ref: String(candidateId) });
  if (out && 'res' in out && !out.res.ok) logStatus('/v1/accounts', out.res.status);
}

/** Asks Vigie to forget an account (erasure). Best effort; a 404 means it was already unknown. */
export async function forgetAccount(candidateId: number): Promise<void> {
  const out = await call('DELETE', `/v1/accounts/${candidateId}`);
  if (out && 'res' in out && !out.res.ok && out.res.status !== 404) logStatus('/v1/accounts', out.res.status);
}
