// Disposable and blocked email domains. Applied when a dossier is created or an email is changed, never when signing in.
// The disposable list is a data file refreshed by hand (scripts/update-disposable-domains.mjs); admin rules live in email_domain_rules.
import { domainToASCII } from 'node:url';
import { all } from './db.ts';
import disposableList from '../data/disposable-domains.json' with { type: 'json' }; // bundled by Next, read by node alike

export type DomainRule = { domain: string; kind: 'block' | 'allow' };

/** The domain of an address: lowercase, trimmed, internationalised names converted to ASCII (as contact.ts does). */
export function domainOf(email: string): string {
  return domainToASCII((email.trim().split('@').pop() ?? '').trim().toLowerCase()).replace(/\.+$/, '');
}

/** « @Exemple.org », « *.exemple.org » → « exemple.org » (ASCII); empty when it is not a domain name. */
export function normaliseRuleDomain(raw: string): string {
  const d = domainToASCII(raw.trim().toLowerCase().replace(/^@/, '').replace(/^\*\./, '').replace(/\.$/, ''));
  return d.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(d) ? d : '';
}

/** The domain is the rule's domain or one of its subdomains (the suffix starts at a dot). */
export function matchesDomain(domain: string, rule: string): boolean {
  return domain === rule || domain.endsWith(`.${rule}`);
}

/** An `allow` rule matching wins; otherwise a matching `block` rule or disposable entry (the domain or a parent) refuses. */
export function pureDomainVerdict(domain: string, rules: readonly DomainRule[], disposable: ReadonlySet<string>): 'ok' | 'refused' {
  if (rules.some((r) => r.kind === 'allow' && matchesDomain(domain, r.domain))) return 'ok';
  if (rules.some((r) => r.kind === 'block' && matchesDomain(domain, r.domain))) return 'refused';
  const labels = domain.split('.');
  for (let i = 0; i < labels.length; i++) if (disposable.has(labels.slice(i).join('.'))) return 'refused';
  return 'ok';
}

let disposableSet: ReadonlySet<string> | null = null;
export function disposableDomains(): ReadonlySet<string> {
  return (disposableSet ??= new Set<string>(disposableList));
}

const CACHE_MS = 60_000;
let cache: { at: number; rules: DomainRule[] } | null = null;

/** Forget the cached rules: saving or deleting a rule calls this so the effect is immediate. */
export function clearDomainRulesCache(): void {
  cache = null;
}

/** The admin rules, cached 60 s per process. */
export async function loadDomainRules(): Promise<DomainRule[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rules;
  const rules = await all<DomainRule>('SELECT domain, kind FROM email_domain_rules');
  cache = { at: Date.now(), rules };
  return rules;
}

/** False when the address's domain is disposable or blocked (and not allowed by an exception). */
export async function emailDomainAllowed(email: string): Promise<boolean> {
  const domain = domainOf(email);
  if (!domain) return true; // an unreadable address is the format check's business
  return pureDomainVerdict(domain, await loadDomainRules(), disposableDomains()) === 'ok';
}

/** The admin rule that applies to a domain: a matching `allow` wins over a matching `block`; null when none matches. */
export function ruleKind(domain: string, rules: readonly DomainRule[]): 'allow' | 'block' | null {
  if (rules.some((r) => r.kind === 'allow' && matchesDomain(domain, r.domain))) return 'allow';
  if (rules.some((r) => r.kind === 'block' && matchesDomain(domain, r.domain))) return 'block';
  return null;
}

/** The admin rule for an address's domain (cached rules). */
export async function domainRuleOf(email: string): Promise<'allow' | 'block' | null> {
  return ruleKind(domainOf(email), await loadDomainRules());
}
