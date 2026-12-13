// Refreshes src/data/disposable-domains.json from the public disposable-email-domains list. Run by hand, never at runtime:
//   node scripts/update-disposable-domains.mjs
import { writeFileSync } from 'node:fs';
import { domainToASCII } from 'node:url';

const SOURCE = 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf';
const OUT = new URL('../src/data/disposable-domains.json', import.meta.url);

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);
const domains = [...new Set(
  (await res.text()).split(/\r?\n/).map((l) => domainToASCII(l.trim().toLowerCase())).filter((d) => d && d.includes('.')),
)].sort();
if (domains.length < 1000) throw new Error(`Only ${domains.length} domains: the list looks wrong, nothing written.`);
writeFileSync(OUT, `${JSON.stringify(domains, null, 0).replace(/","/g, '",\n"').replace(/^\[/, '[\n').replace(/\]$/, '\n]')}\n`);
console.log(`${domains.length} domains written to src/data/disposable-domains.json`);
