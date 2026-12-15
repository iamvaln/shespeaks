// What to do with Vigie's answer: pure, no database, no network. The caller supplies the admin domain rule and what it knows of her own dossiers.
// An admin `block` rule never reaches here: the caller refuses such an address before Vigie is asked, and only when the address counts
// (a new dossier or a changed email), so a number or name change on a dossier whose domain was blocked later is never refused for it.
import type { VigieCheck, VigieReason } from './vigie.ts';

export type Changed = { isNew: boolean; email: boolean; phone: boolean; name: boolean };
export type Own = { sameMailbox: boolean; samePhoneInMailbox: boolean };
export type KeptVigie = { checkId: string; verdict: 'allow' | 'review'; reasons: { code: string; field: string }[] };
export type Decision =
  | { kind: 'accept'; vigie: KeptVigie | null }
  | { kind: 'field'; errors: { P3?: string; P4?: string }; suggestion?: string; keepable?: boolean }
  | { kind: 'refuse'; reasons: { code: string; field: string }[] };

/** Line types that are not a mobile: the number cannot receive WhatsApp. Any other type, or none, is accepted. */
const NOT_MOBILE = new Set(['fixed_line', 'toll_free', 'premium_rate', 'shared_cost', 'personal_number', 'pager', 'uan', 'voicemail']);
const DOMAIN_REASONS = new Set(['email_disposable_domain', 'email_domain_no_mail', 'email_domain_typo']);
/** Block reasons the candidate can fix by retyping: code → [field of the form, error key]. */
const TYPING: Record<string, ['P3' | 'P4', string]> = {
  email_invalid_syntax: ['P4', 'invalid_email'],
  email_domain_no_mail: ['P4', 'undeliverable_email'],
  phone_invalid: ['P3', 'invalid_whatsapp'],
  phone_not_mobile: ['P3', 'invalid_whatsapp'],
};

const verdictOf = (rs: readonly VigieReason[]): 'allow' | 'review' | 'block' =>
  rs.some((x) => x.severity === 'block') ? 'block' : rs.length > 0 ? 'review' : 'allow';

/** `domainRule`: the admin rule of the address's domain, `allow` or none (a `block` is the caller's, see above). */
export function decide(i: { check: VigieCheck; changed: Changed; domainRule: 'allow' | null; own: Own; email: string; keepEmail?: string }): Decision {
  const { check, changed, domainRule, own } = i;
  if (!check.ok) return { kind: 'accept', vigie: null };

  let reasons = check.reasons.filter((x) =>
    changed.isNew || (x.field === 'email' && changed.email) || (x.field === 'phone' && changed.phone) || (x.field === 'display_name' && changed.name));
  if ((changed.isNew || changed.phone) && check.lineType && NOT_MOBILE.has(check.lineType))
    reasons = [...reasons, { code: 'phone_not_mobile', field: 'phone', severity: 'block', detail: check.lineType }];
  if (domainRule === 'allow') reasons = reasons.filter((x) => !DOMAIN_REASONS.has(x.code));
  if (own.sameMailbox) reasons = reasons.filter((x) => x.code !== 'email_alias_of_existing_account');
  if (own.samePhoneInMailbox) reasons = reasons.filter((x) => x.code !== 'phone_already_used');

  const verdict = verdictOf(reasons);
  const typo = reasons.find((x) => x.code === 'email_domain_typo');
  if (typo && i.keepEmail !== i.email)
    return { kind: 'field', errors: { P4: 'email_typo' }, suggestion: typo.detail, keepable: verdictOf(reasons.filter((x) => x !== typo)) !== 'block' };

  if (verdict === 'block') {
    const blocking = reasons.filter((x) => x.severity === 'block');
    if (blocking.every((x) => Object.hasOwn(TYPING, x.code))) {
      const errors: { P3?: string; P4?: string } = {};
      for (const x of blocking) { const [f, e] = TYPING[x.code]; errors[f] ??= e; }
      return { kind: 'field', errors };
    }
    return { kind: 'refuse', reasons: blocking.map(({ code, field }) => ({ code, field })) };
  }
  return { kind: 'accept', vigie: { checkId: check.checkId, verdict, reasons: reasons.map(({ code, field }) => ({ code, field })) } };
}

type KeptReason = { code: string; field: string };
const sameReason = (a: KeptReason) => (b: KeptReason) => a.code === b.code && a.field === b.field;

/**
 * What an existing dossier keeps after a re-check of some of its fields (`recheckedFields`: Vigie's field names): the stored reasons
 * of the other fields stay (a name edit must not wipe an earlier « à vérifier »), those of the re-checked fields give way to the new
 * ones. `newReason`: the re-check found something not already stored, so a coach's clearance no longer holds.
 */
export function mergeKept(stored: KeptReason[] | null, next: KeptVigie, recheckedFields: string[]): { kept: KeptVigie; newReason: boolean } {
  const before = stored ?? [];
  const reasons: KeptReason[] = [];
  for (const x of [...before.filter((s) => !recheckedFields.includes(s.field)), ...next.reasons])
    if (!reasons.some(sameReason(x))) reasons.push({ code: x.code, field: x.field });
  return {
    kept: { checkId: next.checkId, verdict: reasons.length > 0 ? 'review' : 'allow', reasons },
    newReason: next.reasons.some((x) => !before.some(sameReason(x))),
  };
}

/** Coach-facing wording of each reason (admin screens). */
export const REASON_LABELS: Record<string, string> = {
  email_invalid_syntax: 'adresse e-mail mal écrite',
  email_domain_no_mail: 'le domaine de l’e-mail ne reçoit pas de courrier',
  email_disposable_domain: 'e-mail jetable',
  email_domain_typo: 'faute de frappe probable dans le domaine de l’e-mail',
  email_mailbox_not_found: 'boîte e-mail introuvable',
  email_catch_all: 'domaine qui accepte toutes les adresses',
  email_role_account: 'adresse générique (contact, info…)',
  email_alias_of_existing_account: 'variante d’une adresse déjà inscrite',
  phone_invalid: 'numéro invalide',
  phone_not_mobile: 'numéro qui n’est pas un mobile',
  phone_known_disposable: 'numéro jetable connu',
  phone_voip: 'numéro internet (VoIP)',
  phone_country_mismatch_ip: 'pays du numéro différent de celui de la connexion',
  phone_already_used: 'numéro déjà utilisé par un autre dossier',
  ip_tor: 'inscription depuis Tor',
  ip_vpn: 'inscription depuis un VPN',
  ip_datacenter: 'inscription depuis un serveur (hébergeur)',
  ip_velocity: 'beaucoup d’inscriptions depuis la même connexion',
  impersonation: 'nom qui ressemble à celui d’une personne connue',
  impersonation_lookalike: 'nom avec des caractères qui imitent un autre nom',
};

export const reasonLabel = (code: string): string => (Object.hasOwn(REASON_LABELS, code) ? REASON_LABELS[code] : code);
