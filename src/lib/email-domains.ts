// Admin domain rules (email_domain_rules: block / allow). Vigie judges the rest; these rules are applied on top of its verdict.
import { domainToASCII } from 'node:url';
import { all } from './db.ts';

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
