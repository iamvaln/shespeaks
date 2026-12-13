// What the email log keeps of a message. Pure, so it can be tested without the mail provider or the database.

const CODE_KINDS = new Set(['candidate_code', 'coach_code']);
const maskCodes = (s: string) => s.replace(/\d{6}/g, '••••••');

/** The one-time coach login and invitation links, and the login codes, are replaced: reading the log can never open a session. */
export const logText = (m: { kind: string; text: string }): string =>
  m.kind === 'coach_login' || m.kind === 'coach_invite'
    ? m.text.replace(/(\/admin\/verify\?token=)[A-Za-z0-9_-]+/g, '$1(lien à usage unique, non conservé)')
    : CODE_KINDS.has(m.kind) ? maskCodes(m.text) : m.text;

/** The subject of a code email carries the code too (« Ton code SheSpeaks : 123456 »). */
export const logSubject = (m: { kind: string; subject: string }): string => (CODE_KINDS.has(m.kind) ? maskCodes(m.subject) : m.subject);
