// Test helper: opens a dossier the way a visitor does, through the code sent to her address (the only way a dossier is created).
import assert from 'node:assert/strict';

/** Submits « Ton profil » without a session, catches the code the mail would carry and types it. Returns the candidate row. */
export async function startDossier(profile, ip, { locale = 'fr', startNew = false } = {}) {
  const access = await import('../../src/lib/access.ts');
  const diag = await import('../../src/lib/diagnostic.ts');
  const data = await import('../../src/lib/data.ts');
  let code = '';
  access.setAccessSender(async (_to, _loc, c) => { code = c; });
  const asked = await diag.submitScreen(undefined, 'profile', profile, locale, ip, startNew);
  assert.equal(asked.fatal, 'code_needed', JSON.stringify(asked));
  const done = await diag.completeProfileWithCode(profile.P4, code, ip, startNew);
  assert.equal(done.ok, true, JSON.stringify(done));
  const c = await data.getCandidate(done.candidateId);
  return { ...c, candidate: c, next: done.next };
}
