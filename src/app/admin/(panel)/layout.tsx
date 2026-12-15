import { redirect } from 'next/navigation';
import { can, currentMember, scopeOf } from '@/lib/authz';
import { countToProcess } from '@/lib/admin-data';
import { initials } from '@/lib/text';
import { AdminShell } from '@/components/AdminShell';
import { Icon } from '@/components/admin-icons';
import { logoutAction } from '../actions';

export const dynamic = 'force-dynamic';

const ROLE_LABEL = { admin: 'Admin', coach: 'Coach' } as const;

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const m = await currentMember();
  if (!m) redirect('/admin/login');
  // the menu figure counts her candidates only (a coach) or all of them (an admin)
  const scope = scopeOf(m, 'candidates.view');
  const toProcess = scope ? await countToProcess(scope) : 0;
  // the menu shows only the pages she can open
  const nav = {
    candidates: can(m, 'candidates.view'),
    events: can(m, 'events.manage'),
    articles: can(m, 'articles.manage'),
    emails: can(m, 'emails.view'),
    team: can(m, 'team.view'),
    settings: can(m, 'settings.manage'),
  };
  return (
    <AdminShell
      nav={nav}
      toProcess={toProcess}
      coachName={m.name}
      roleLabel={m.roles.map((r) => ROLE_LABEL[r]).join(' · ')}
      initials={initials(m.name)}
      signOut={<form action={logoutAction}><button type="submit" className="app-signout" aria-label="Se déconnecter"><Icon name="logout" /></button></form>}
    >
      {children}
    </AdminShell>
  );
}
