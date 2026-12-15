import { fmtDate } from '@/lib/i18n';
import { can, pageGate } from '@/lib/authz';
import { teamList } from '@/lib/team';
import { ROLES, type Role } from '@/lib/permissions';
import { initials } from '@/lib/text';
import { inviteCoachAction, setRolesAction, toggleCoachAction } from '../../actions';

export const dynamic = 'force-dynamic';

const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', coach: 'Coach' };
const FIELDSET = { border: 0, padding: 0, margin: 0, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' } as const;

export const metadata = { title: 'Équipe' };
export default async function Team({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const me = await pageGate('team.view');
  const may = { roles: can(me, 'roles.assign'), toggle: can(me, 'team.toggle'), invite: can(me, 'team.invite') };
  const team = await teamList();
  const count = (n: number) => `${n} candidate${n > 1 ? 's' : ''}`;
  return (
    <div className="a-page" style={{ gap: 20 }}>
      <h1 className="a-h1" style={{ margin: 0 }}>Équipe</h1>
      {sp.msg && <div className="flash" role="status" style={{ margin: 0 }}>{sp.msg}</div>}
      {sp.err && <div className="flash err" role="alert" style={{ margin: 0 }}>{sp.err}</div>}

      <section className="a-card is-flush" aria-label="Équipe">
        <div role="table" aria-label="Équipe" style={{ ['--cols' as string]: 'minmax(0,2.2fr) minmax(0,2fr) minmax(0,1.3fr) 210px 96px 110px 120px', ['--cols-m' as string]: 'minmax(0,2.2fr) minmax(0,2fr) 210px 110px 120px' }}>
          <div role="row" className="a-th">
            <span role="columnheader">Nom</span><span role="columnheader" className="a-hide-s">Email</span><span role="columnheader" className="a-hide-s a-hide-m">WhatsApp</span><span role="columnheader">Rôles</span><span role="columnheader" className="a-hide-s a-hide-m">Candidates</span><span role="columnheader">Accès</span><span role="columnheader"><span className="sr-only">Action</span></span>
          </div>
          {team.map((c) => (
            <div role="row" className="a-tr" key={c.id}>
              <div role="cell" className="a-cell-name">
                <span className={`a-coach${c.id === me.id ? ' is-me' : ''}`} aria-hidden="true">{initials(c.name)}</span>
                <span style={{ minWidth: 0 }}>
                  <strong className="a-name">{c.name}{c.id === me.id ? <span className="a-muted" style={{ fontWeight: 400 }}> (toi)</span> : null}</strong>
                  <span className="a-sub">depuis le {fmtDate(c.created_at, 'fr', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
                  <span className="a-sub a-only-s">{[c.email, c.whatsapp, count(c.candidate_count)].filter(Boolean).join(' · ')}</span>
                  <span className="a-sub a-m-only">{[c.whatsapp, count(c.candidate_count)].filter(Boolean).join(' · ')}</span>
                </span>
              </div>
              <span role="cell" className="a-trunc a-hide-s" title={c.email}>{c.email}</span>
              <span role="cell" className="a-trunc a-hide-s a-hide-m">{c.whatsapp ?? '—'}</span>
              <span role="cell">
                {may.roles ? (
                  // keyed on the roles held: after a save (or a refusal) the boxes show what is in the database
                  <form key={c.roles.join(',')} action={setRolesAction}>
                    <input type="hidden" name="id" value={c.id} />
                    <fieldset style={FIELDSET}>
                      <legend className="sr-only">Rôles de {c.name}</legend>
                      {ROLES.map((r) => (
                        <label key={r} className="a-check" style={{ gap: 6 }}><input type="checkbox" name={`role_${r}`} value="1" defaultChecked={c.roles.includes(r)} />{ROLE_LABEL[r]}</label>
                      ))}
                      <button className="a-btn is-ghost is-sm" aria-label={`Enregistrer les rôles de ${c.name}`}>Enregistrer</button>
                    </fieldset>
                  </form>
                ) : (
                  c.roles.length ? c.roles.map((r) => ROLE_LABEL[r]).join(' · ') : <span className="a-muted">Aucun</span>
                )}
              </span>
              <span role="cell" className="a-hide-s a-hide-m" style={{ fontVariantNumeric: 'tabular-nums' }}>{c.candidate_count}</span>
              <span role="cell"><span className={`a-pill ${c.active ? 'is-green' : 'is-red'}`}>{c.active ? 'Actif' : 'Désactivé'}</span></span>
              <span role="cell">
                {may.toggle && c.id !== me.id && (
                  <form action={toggleCoachAction}><input type="hidden" name="id" value={c.id} /><button className="a-btn is-ghost is-sm" aria-label={`${c.active ? 'Désactiver' : 'Réactiver'} l’accès de ${c.name}`}>{c.active ? 'Désactiver' : 'Réactiver'}</button></form>
                )}
              </span>
            </div>
          ))}
        </div>
      </section>

      {may.invite && (
        <form action={inviteCoachAction} className="a-card a-stack" style={{ maxWidth: 640 }}>
          <div>
            <h2 className="a-h2">Inviter une personne</h2>
            <p className="a-muted" style={{ margin: '4px 0 0' }}>La personne invitée reçoit un email avec un lien de connexion, puis se connecte avec son email. Avec le rôle coach, des candidates peuvent lui être attribuées depuis leur fiche.</p>
          </div>
          <div className="a-grid-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
            <label className="a-label">Nom<input className="a-input" name="name" required /></label>
            <label className="a-label">Email<input className="a-input" type="email" name="email" required /></label>
            <label className="a-label">WhatsApp (facultatif)<input className="a-input" name="whatsapp" /></label>
          </div>
          <fieldset style={FIELDSET}>
            <legend className="a-label" style={{ padding: 0, marginBottom: 6 }}>Rôles</legend>
            {ROLES.map((r) => (
              <label key={r} className="a-check" style={{ gap: 6 }}><input type="checkbox" name={`role_${r}`} value="1" defaultChecked={r === 'coach'} />{ROLE_LABEL[r]}</label>
            ))}
          </fieldset>
          <div><button className="a-btn">Envoyer l’invitation</button></div>
        </form>
      )}
    </div>
  );
}
