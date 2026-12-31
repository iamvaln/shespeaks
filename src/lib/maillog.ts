// What the email log keeps of a message. Pure, so it can be tested without the mail provider or the database.
import { declaredPreprod } from './env.ts';

const CODE_KINDS = new Set(['candidate_code', 'coach_code']);
const maskCodes = (s: string) => s.replace(/\d{6}/g, '••••••');

/**
 * The one-time coach login and invitation links, and the login codes, are replaced: reading the log can never open a session. Her
 * « Ne plus recevoir ces emails » link is not kept either: that choice is hers.
 */
export const logText = (m: { kind: string; text: string }): string => withoutToken(m).replace(/(\/desabonnement\?d=)[^&\s]+/g, '$1(lien personnel, non conservé)');
const withoutToken = (m: { kind: string; text: string }): string =>
  m.kind === 'coach_login' || m.kind === 'coach_invite'
    ? m.text.replace(/(\/admin\/verify\?token=)[A-Za-z0-9_-]+/g, '$1(lien à usage unique, non conservé)')
    : CODE_KINDS.has(m.kind) ? maskCodes(m.text) : m.text;

/** The subject of a code email carries the code too (« Ton code SheSpeaks : 123456 »). */
export const logSubject = (m: { kind: string; subject: string }): string => (CODE_KINDS.has(m.kind) ? maskCodes(m.subject) : m.subject);

/**
 * What the server prints for an email that is not sent (no mail provider). Local development (`next dev`) and a stack that says it is
 * preprod (DEPLOY_ENV=preprod) read the login code there (subject and text as written). Any other production build never prints the
 * content, only the kind and the address: an unset or mistyped DEPLOY_ENV hides it too.
 */
export const consoleLine = (m: { kind: string; to: string; subject: string; text: string }, env: Record<string, string | undefined>): string =>
  env.NODE_ENV === 'production' && !declaredPreprod(env)
    ? `[mail:logged] ${m.kind} → ${m.to} (contenu non affiché en production)`
    : `[mail:logged] ${m.kind} → ${m.to}\n  ${m.subject}\n  ${logText(m).split('\n').join('\n  ')}`;
