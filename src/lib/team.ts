// Who has which role (team_roles), and the rules around it. The roles and what they allow are fixed in permissions.ts; here only who
// holds them changes. Who may call setRoles or setActive (roles.assign, team.toggle) is checked by the caller.
import { all, inTx, run, tx } from './db.ts';
import type { Coach } from './data.ts';
import { ROLES, isRole, type Role } from './permissions.ts';
import { revokeCoachSessions } from './sessions.ts';

const LAST_ADMIN = 'Il faut au moins un admin actif.';
const NO_ROLE = 'Une personne active a au moins un rôle : désactive-la plutôt.';
const SELF = 'Tu ne peux pas désactiver ton propre accès';
const NOT_FOUND = 'Introuvable';

type Outcome = { ok: true } | { ok: false; msg: string };

/** Thrown inside the transaction to undo everything it wrote, then turned into the refusal. */
class Refusal extends Error {}

/** The roles in the catalogue's order, whatever order they come in; unknown ones dropped. */
function ordered(roles: readonly unknown[]): Role[] {
  const known = new Set(roles.filter(isRole));
  return ROLES.filter((r) => known.has(r));
}

export async function rolesOf(coachId: number): Promise<Role[]> {
  return ordered((await all<{ role: string }>('SELECT role FROM team_roles WHERE coach_id=?', coachId)).map((r) => r.role));
}

/** The first start and the seed: the person created holds both roles, given by nobody. */
export async function grantInitialRoles(coachId: number): Promise<void> {
  await run(`INSERT INTO team_roles (coach_id, role) VALUES (?, 'admin'), (?, 'coach') ON CONFLICT DO NOTHING`, coachId, coachId);
}

/**
 * One change to the team at a time: every change of a role or of an active flag takes this lock first, so the rule on the last active
 * admin, read after the change, sees the other changes committed (two admins removing each other's admin role at once leave one).
 * A refusal rolls back everything the change wrote.
 */
async function teamChange(name: string, fn: () => Promise<void>): Promise<Outcome> {
  // A refusal undoes the change by rolling back its own transaction. Inside another one, tx() runs inline with no savepoint: the
  // refusal would be answered while the outer transaction still commits what the change wrote (the last admin's role, gone).
  if (inTx()) throw new Error(`${name} must not run inside another transaction`);
  try {
    await tx(async () => {
      await run(`SELECT pg_advisory_xact_lock(hashtext('team_roles'))`);
      await fn();
      const admins = await all(
        `SELECT 1 FROM team_roles r JOIN coaches c ON c.id = r.coach_id WHERE r.role = 'admin' AND c.active = 1 LIMIT 1`,
      );
      if (!admins.length) throw new Refusal(LAST_ADMIN);
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, msg: e.message };
    throw e;
  }
}

/** Sets exactly these roles (unknown ones ignored). A role added records who gave it; a role kept is left as it was. */
export async function setRoles(actorId: number, coachId: number, roles: Role[]): Promise<Outcome> {
  const wanted = ordered(roles);
  return teamChange('setRoles', async () => {
    const target = (await all<{ active: number }>('SELECT active FROM coaches WHERE id=?', coachId))[0];
    if (!target) throw new Refusal(NOT_FOUND);
    if (target.active === 1 && !wanted.length) throw new Refusal(NO_ROLE);
    const held = await rolesOf(coachId);
    for (const role of ROLES) {
      if (wanted.includes(role) && !held.includes(role)) {
        await run('INSERT INTO team_roles (coach_id, role, granted_by) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', coachId, role, actorId);
      } else if (!wanted.includes(role) && held.includes(role)) {
        await run('DELETE FROM team_roles WHERE coach_id=? AND role=?', coachId, role);
      }
    }
    // no longer a coach: her candidates go back to « à attribuer »
    if (held.includes('coach') && !wanted.includes('coach')) await run('UPDATE candidates SET coach_id = NULL WHERE coach_id = ?', coachId);
  });
}

/** Deactivation: never oneself, never the last active admin; her candidates go back to « à attribuer » and her sessions close. Reactivation is free. */
export async function setActive(actorId: number, coachId: number, active: boolean): Promise<Outcome> {
  if (!active && actorId === coachId) return { ok: false, msg: SELF };
  const r = await teamChange('setActive', async () => {
    if (!(await run(`UPDATE coaches SET active = ${active ? 1 : 0} WHERE id = ?`, coachId))) throw new Refusal(NOT_FOUND);
    if (!active) await run('UPDATE candidates SET coach_id = NULL WHERE coach_id = ?', coachId);
  });
  if (r.ok && !active) await revokeCoachSessions(coachId); // signed out at once
  return r;
}

/** Who a candidate can be given to: active members with the coach role, by name. */
export function assignableCoaches(): Promise<Coach[]> {
  return all<Coach>(
    `SELECT c.* FROM coaches c
     WHERE c.active = 1 AND EXISTS (SELECT 1 FROM team_roles r WHERE r.coach_id = c.id AND r.role = 'coach')
     ORDER BY c.name, c.id`,
  );
}

/** The team page: everyone, active first, with their roles and how many candidates they follow. */
export async function teamList(): Promise<(Coach & { roles: Role[]; candidate_count: number })[]> {
  const rows = await all<Coach & { role_list: string | null; candidate_count: number }>(
    `SELECT c.*,
       (SELECT string_agg(r.role, ',') FROM team_roles r WHERE r.coach_id = c.id) AS role_list,
       (SELECT COUNT(*)::int FROM candidates x WHERE x.coach_id = c.id) AS candidate_count
     FROM coaches c ORDER BY c.active DESC, c.name, c.id`,
  );
  return rows.map(({ role_list, ...c }) => ({ ...c, roles: ordered(role_list ? role_list.split(',') : []) }));
}
