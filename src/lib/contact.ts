// The mailbox an address delivers to. Contact checks themselves (mail domain, number validity, disposable lists) live in Vigie.
import { domainToASCII } from 'node:url';

/**
 * The mailbox an address delivers to, for counting purposes only (never stored or shown): lower case, without a « +tag » and,
 * for Gmail, without dots, so victim+1@gmail.com, v.ictim@gmail.com and Victim@googlemail.com count as one mailbox.
 */
export function mailboxKey(email: string): string {
  const [rawLocal, rawDomain = ''] = email.trim().toLowerCase().split('@');
  let domain = (domainToASCII(rawDomain) || rawDomain).replace(/\.$/, ''); // the same reading of the domain as Vigie's (full-width, invisible characters)
  let local = rawLocal.replace(/^"(.*)"$/, '$1').split('+')[0]; // "vic.tim"@gmail.com is the mailbox vic.tim@gmail.com
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** Where anyone writes to SheSpeaks about her data or the emails she receives (the privacy page and the bottom of every email). */
export const CONTACT_EMAIL = 'shespeaks@techiesconnect.org';
