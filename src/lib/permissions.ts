// Catalogue des rôles et des permissions. Module pur : aucune base, aucun Next, aucun React.
// Rôles et permissions sont fixés ici ; seule l'attribution des rôles se fait dans l'admin.

export const ROLES = ['admin', 'coach'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

export const PERMISSIONS = [
  'candidates.view',
  'candidates.follow',
  'candidates.message',
  'candidates.subject',
  'candidates.photos',
  'talks.prepare',
  'talks.publish',
  'candidates.admit_late',
  'candidates.assign',
  'candidates.change_email',
  'candidates.delete',
  'events.manage',
  'articles.manage',
  'emails.view',
  'emails.send',
  'settings.manage',
  'domains.manage',
  'team.view',
  'team.invite',
  'team.toggle',
  'roles.assign',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

// own = les candidates du coach ; all = toutes.
export type Reach = 'own' | 'all';

const COACH_PERMISSIONS: readonly Permission[] = [
  'candidates.view',
  'candidates.follow',
  'candidates.message',
  'candidates.subject',
  'candidates.photos',
  'talks.prepare',
];

export const ROLE_GRANTS: Record<Role, Partial<Record<Permission, Reach>>> = {
  admin: Object.fromEntries(PERMISSIONS.map((p) => [p, 'all' as Reach])),
  coach: Object.fromEntries(COACH_PERMISSIONS.map((p) => [p, 'own' as Reach])),
};

/** La portée la plus large accordée par l'un des rôles, ou null si aucun ne l'accorde. */
export function reachOf(roles: readonly Role[], p: Permission): Reach | null {
  let best: Reach | null = null;
  for (const r of roles) {
    const g = ROLE_GRANTS[r]?.[p];
    if (g === 'all') return 'all';
    if (g === 'own') best = 'own';
  }
  return best;
}
