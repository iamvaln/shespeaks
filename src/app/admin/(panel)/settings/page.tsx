import { getSetting } from '@/lib/db';
import { can, pageGate } from '@/lib/authz';
import { getRefs, listEvents, refsToText } from '@/lib/data';
import { calendarWarnings } from '@/lib/calendar';
import { runCalendarReminders, type CalendarKind } from '@/lib/calendar-reminders';
import { dayOf, todayIso } from '@/lib/dates';
import { mailConfigured } from '@/lib/mail';
import { checkEnv } from '@/lib/env';
import { all } from '@/lib/db';
import { deleteDomainRuleAction, recoverStuckAction, saveDomainRuleAction, saveSettingsAction } from '../../actions';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Paramètres' };
const KIND_LABEL: Record<CalendarKind, string> = { closing: 'clôture du formulaire', exchange: 'échange à finir', submit: 'soumission' };
export default async function Settings({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const me = await pageGate('settings.manage');
  const canDomains = can(me, 'domains.manage'); // the « Domaines email » rules are a permission of their own
  const refs = await getRefs();
  let migrations: string[] | null = null;
  try {
    migrations = (await all<{ filename: string }>('SELECT filename FROM schema_migrations ORDER BY filename')).map((r) => r.filename);
  } catch {
    migrations = null; // table absent: migrations were never run through the tracked runner
  }
  const stuck = await all<{ id: number; name: string | null; email: string | null; last_activity_at: string }>(`SELECT id, name, email, last_activity_at FROM candidates WHERE current_screen='done' AND completed_at IS NULL ORDER BY id`);
  const domainRules = !canDomains ? [] : await all<{ id: number; domain: string; kind: 'block' | 'allow'; reason: string | null; created_at: string; coach_name: string | null }>(`SELECT r.id, r.domain, r.kind, r.reason, r.created_at, c.name AS coach_name FROM email_domain_rules r LEFT JOIN coaches c ON c.id = r.created_by ORDER BY r.domain`);
  const issues = checkEnv(process.env, { production: process.env.NODE_ENV === 'production' });
  const v = {
    notification_email: await getSetting('notification_email'), reminders_enabled: await getSetting('reminders_enabled'),
    first: await getSetting('reminder_first_hours'), interval: await getSetting('reminder_interval_hours'), max: await getSetting('reminder_max'),
    deadline: await getSetting('internal_deadline'),
    interest: await getSetting('interest_deadline'), rehearsal: await getSetting('rehearsal_date'), rehearsalInfo: await getSetting('rehearsal_info'),
    calendarReminders: await getSetting('calendar_reminders_enabled'),
    focus: await getSetting('topic_focus'),
  };
  const preview = await runCalendarReminders(new Date(), { dry: true }).catch((e) => { console.error('[settings] reminder preview failed', e); return null; }); // the page opens even if the preview cannot be computed
  const warnings = calendarWarnings({ interestDeadline: v.interest, internalDeadline: v.deadline, rehearsalDate: v.rehearsal, events: await listEvents(), today: todayIso() });
  return (
    <div className="a-page" style={{ gap: 20, maxWidth: 860 }}>
      <h1 className="a-h1" style={{ margin: 0 }}>Paramètres</h1>
      {sp.msg && <div className="flash" role="status" style={{ margin: 0 }}>{sp.msg}</div>}
      {sp.err && <div className="flash err" role="alert" style={{ margin: 0 }}>{sp.err}</div>}

      <section className="a-card a-stack" aria-labelledby="h-server">
        <h2 id="h-server" className="a-h2">Configuration du serveur</h2>
        {migrations && migrations.length > 0 ? (
          <p className="a-muted" style={{ margin: 0, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><span className="a-pill is-green">OK</span><span>Base de données : {migrations.length} migration{migrations.length > 1 ? 's' : ''} appliquée{migrations.length > 1 ? 's' : ''}, dernière : <code className="a-code">{migrations[migrations.length - 1]}</code></span></p>
        ) : (
          <p className="a-muted" style={{ margin: 0, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><span className="a-pill is-red">Erreur</span><span>Aucune migration enregistrée : lance <code className="a-code">npm run db:setup</code> sur cette base (ou redéploie : les migrations s’exécutent pendant le build).</span></p>
        )}
        {issues.length === 0 ? (
          <p className="a-muted" style={{ margin: 0, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><span className="a-pill is-green">OK</span><span>Toutes les variables d’environnement attendues sont renseignées.</span></p>
        ) : (
          <>
            <p className="a-muted" style={{ margin: 0 }}>Variables d’environnement à corriger dans Vercel (Project Settings → Environment Variables), puis redéployer. Seuls les noms sont affichés, jamais les valeurs.</p>
            <ul className="a-issues">
              {issues.map((i) => (
                <li key={i.vars.join()}>
                  <span className={`a-pill ${i.level === 'error' ? 'is-red' : 'is-soft'}`}>{i.level === 'error' ? 'Erreur' : 'Attention'}</span>
                  <div style={{ minWidth: 0 }}><strong className="a-code">{i.vars.join(' + ')}</strong><div className="a-muted">{i.message}</div></div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {stuck.length > 0 && (
        <section className="a-card a-stack" aria-labelledby="h-stuck">
          <h2 id="h-stuck" className="a-h2">Dossiers bloqués ({stuck.length})</h2>
          <p className="a-muted" style={{ margin: 0 }}>Ces candidates ont envoyé la dernière page du formulaire, mais leur dossier n’a pas été finalisé (il apparaît « En cours », sans date de fin, et personne n’a été prévenu). Le bouton les finalise comme à l’envoi de la dernière page : statut « Intérêt reçu », ligne du sujet, email de confirmation à la candidate et notification aux coachs. La date de fin reprend le jour de leur dernier envoi. Un dossier que l’équipe a déjà écarté (« Non retenue ») est terminé sans changer son statut et sans email.</p>
          <ul className="a-issues" aria-label="Dossiers bloqués">
            {stuck.slice(0, 30).map((c) => (
              <li key={c.id}><span className="a-pill is-soft">#{c.id}</span><div style={{ minWidth: 0 }}><a href={`/admin/candidates/${c.id}`}>{c.name || 'Sans nom'}</a><div className="a-muted">{c.email || 'pas d’email'} · dernier envoi le {(dayOf(c.last_activity_at) ?? '').split('-').reverse().join('/')}</div></div></li>
            ))}
          </ul>
          {stuck.length > 30 && <p className="a-muted" style={{ margin: 0 }}>… et {stuck.length - 30} autres (le bouton les traite tous).</p>}
          <form action={recoverStuckAction}><button className="a-btn">Finaliser les dossiers bloqués ({stuck.length})</button></form>
        </section>
      )}

      {canDomains && (
      <section id="domaines" className="a-card a-stack" aria-labelledby="h-domaines">
        <h2 id="h-domaines" className="a-h2">Domaines email</h2>
        <p className="a-muted" style={{ margin: 0 }}>Vigie refuse déjà les adresses jetables à la création d’un dossier et au changement d’adresse. Ici, tu ajoutes un domaine à bloquer, ou une exception à autoriser : elle lève seulement les raisons de domaine de Vigie (adresse jetable, domaine sans courrier, faute de frappe), pas les autres. Une règle vaut aussi pour les sous-domaines. Elle ne touche jamais la connexion à un dossier ou à un compte existant.</p>
        {domainRules.length === 0 ? (
          <p className="a-muted" style={{ margin: 0 }}>Aucune règle ajoutée.</p>
        ) : (
          <ul className="a-issues" aria-label="Règles de domaines">
            {domainRules.map((r) => (
              <li key={r.id}>
                <span className={`a-pill ${r.kind === 'block' ? 'is-red' : 'is-green'}`}>{r.kind === 'block' ? 'Bloqué' : 'Autorisé'}</span>
                <div style={{ minWidth: 0, flex: 1 }}><strong className="a-code">{r.domain}</strong><div className="a-muted">{[r.reason, `ajouté le ${(dayOf(r.created_at) ?? '').split('-').reverse().join('/')}`, r.coach_name].filter(Boolean).join(' · ')}</div></div>
                <form action={deleteDomainRuleAction}><input type="hidden" name="id" value={r.id} /><button className="a-btn" aria-label={`Supprimer la règle ${r.domain}`}>Supprimer</button></form>
              </li>
            ))}
          </ul>
        )}
        <form action={saveDomainRuleAction} className="a-grid-3" style={{ alignItems: 'end' }}>
          <label className="a-label">Domaine<input className="a-input" name="domain" required placeholder="exemple.org" autoCapitalize="none" spellCheck={false} /></label>
          <label className="a-label">Règle<select className="a-input" name="kind" defaultValue="block"><option value="block">Bloquer</option><option value="allow">Autoriser (exception)</option></select></label>
          <label className="a-label">Raison (facultatif)<input className="a-input" name="reason" maxLength={200} /></label>
          <div><button className="a-btn">Ajouter la règle</button></div>
        </form>
      </section>
      )}

      <form action={saveSettingsAction} className="a-stack" style={{ gap: 20 }}>
        <section className="a-card a-stack">
          <h2 className="a-h2">Notifications</h2>
          <p className="a-muted" style={{ margin: 0 }}>Chaque formulaire terminé, et chaque relance de candidate inachevée, est envoyé au coach de la candidate (sans coach : à tous les admins actifs) <strong style={{ color: 'var(--ink)' }}>et</strong> aux adresses ci-dessous. {mailConfigured() ? 'Resend configuré : les emails partent réellement.' : 'RESEND_API_KEY absente : les emails sont seulement enregistrés (voir la page Emails).'}</p>
          <label className="a-label">Email(s) de notification supplémentaires (séparés par des virgules)<input className="a-input" name="notification_email" defaultValue={v.notification_email} placeholder="admin@exemple.com" /></label>
        </section>

        <section className="a-card a-stack">
          <h2 className="a-h2">Relances automatiques</h2>
          <label className="a-check"><input type="checkbox" name="reminders_enabled" defaultChecked={v.reminders_enabled === 'true'} /><span>Relancer les candidates dont le parcours est inachevé (email à la candidate si elle a laissé une adresse, alerte au coach de la candidate, ou aux admins si elle n’en a pas)</span></label>
          <div className="a-grid-3">
            <label className="a-label">1re relance après (heures)<input className="a-input" type="number" min={1} name="reminder_first_hours" defaultValue={v.first} /></label>
            <label className="a-label">Intervalle entre relances (heures)<input className="a-input" type="number" min={1} name="reminder_interval_hours" defaultValue={v.interval} /></label>
            <label className="a-label">Nombre maximum de relances<input className="a-input" type="number" min={1} max={10} name="reminder_max" defaultValue={v.max} /></label>
          </div>
        </section>

        <section className="a-card a-stack" aria-labelledby="h-calendar">
          <h2 id="h-calendar" className="a-h2">Calendrier commun</h2>
          <p className="a-muted" style={{ margin: 0 }}>Trois dates valent pour toutes les candidates. La date limite des intérêts vaut toute la journée du jour dit (heure du Cameroun) : le lendemain, plus aucune candidature n’est acceptée. Visez au moins 14 jours entre le dernier jour pour envoyer son intérêt (et la date interne) et la répétition : un avertissement s’affiche sinon, sans rien bloquer. Seuls les événements datés, à venir et après le jour de répétition sont proposés aux candidates.</p>
          <div className="a-grid-3" style={{ alignItems: 'end' }}>
            <label className="a-label">Dernier jour pour envoyer son intérêt<input className="a-input" type="date" name="interest_deadline" defaultValue={v.interest} /></label>
            <label className="a-label">Date limite interne<input className="a-input" type="date" name="internal_deadline" defaultValue={v.deadline} /></label>
            <label className="a-label">Jour de répétition (pour toutes)<input className="a-input" type="date" name="rehearsal_date" defaultValue={v.rehearsal} /></label>
          </div>
          <label className="a-label">Répétition : lieu, heure, lien (texte libre ; affiché aux candidates avec les prochaines livraisons)<input className="a-input" name="rehearsal_info" defaultValue={v.rehearsalInfo} maxLength={300} placeholder="Ex. visioconférence à 18 h, lien envoyé la veille" /></label>
          <label className="a-check"><input type="checkbox" name="calendar_reminders_enabled" defaultChecked={v.calendarReminders === 'true'} /><span>Envoyer les relances du calendrier (clôture du formulaire, échanges à finir, soumission). Décoché : aucune de ces relances ne part. La date interne est la dernière date limite avant la soumission à l’appel : c’est vers elle que partent les relances d’échanges.</span></label>
          {warnings.length > 0 && (
            <ul className="a-issues" aria-label="Points à vérifier dans le calendrier">
              {warnings.map((w) => (
                <li key={w}><span className="a-pill is-soft">Attention</span><div style={{ minWidth: 0 }}>{w}</div></li>
              ))}
            </ul>
          )}
          <section className="a-stack" style={{ gap: 8 }} aria-labelledby="h-preview">
            <h3 id="h-preview" style={{ margin: 0, fontSize: 15 }}>Aperçu des relances du calendrier pour aujourd’hui</h3>
            {preview === null ? (
              <p className="a-muted" style={{ margin: 0 }}>L’aperçu n’a pas pu être calculé (détail dans le journal du serveur).</p>
            ) : (
              <>
                {v.calendarReminders !== 'true' && <p className="a-muted" style={{ margin: 0 }}>Le réglage ci-dessus est éteint : rien ne partirait, même si des relances sont dues.</p>}
                {preview.due.length === 0 ? (
                  <p className="a-muted" style={{ margin: 0 }}>Aucune relance du calendrier n’est due aujourd’hui.</p>
                ) : (
                  <ul className="a-issues" aria-label="Relances dues aujourd’hui">
                    {preview.due.map((d) => (
                      <li key={d.key + d.id}>
                        <span className={`a-pill ${d.held ? 'is-soft' : 'is-green'}`}>{d.held ? 'Pas envoyée' : 'Partirait'}</span>
                        <div style={{ minWidth: 0 }}><a href={`/admin/candidates/${d.id}`}>{d.name || 'Sans nom'}</a> · {KIND_LABEL[d.kind]} · {d.daysLeft === 0 ? 'jour même' : `J-${d.daysLeft}`} ({d.target.split('-').reverse().join('/')}){d.held ? <div className="a-muted">Pas envoyée aujourd’hui : {d.held}</div> : null}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
          <p className="a-sub" style={{ fontWeight: 400, whiteSpace: 'normal', margin: 0 }}>Aujourd’hui : {todayIso().split('-').reverse().join('/')}.{warnings.length > 0 ? ' Les avertissements ne bloquent rien.' : ''}</p>
        </section>

        <section className="a-card a-stack">
          <h2 className="a-h2">Pistes de sujets</h2>
          <p className="a-muted" style={{ margin: 0 }}>La candidate ne voit jamais les pistes : seulement ce que l’équipe lui envoie depuis la fiche (choix de sujets, sujet ajusté).</p>
          <label className="a-label">
            Orientation des sujets (tous les événements)
            <textarea className="a-textarea" name="topic_focus" maxLength={600} style={{ minHeight: 110 }} defaultValue={v.focus} />
            <span className="a-sub" style={{ fontWeight: 400, whiteSpace: 'normal' }}>Transmise à l’IA pour toutes les candidates, comme une priorité à appliquer quand elle correspond à ce que fait la candidate. Vide : aucune orientation. Le thème propre à chaque événement se règle dans Événements.</span>
          </label>
        </section>

        <section className="a-card a-stack">
          <h2 className="a-h2">Référentiels</h2>
          <p className="a-muted" style={{ margin: 0 }}>Une ligne par entrée : <code className="a-code">identifiant | libellé français | libellé anglais</code>. Pour les angles, les identifiants sont fixes (ils déterminent les modèles de titre) : seuls les libellés sont modifiables.</p>
          <label className="a-label">Domaines<textarea className="a-textarea is-mono" name="domains" style={{ minHeight: 220 }} defaultValue={refsToText(refs.domains)} /></label>
          <label className="a-label">Angles<textarea className="a-textarea is-mono" name="angles" style={{ minHeight: 150 }} defaultValue={refsToText(refs.angles)} /></label>
        </section>
        <div><button className="a-btn">Enregistrer les réglages</button></div>
      </form>
    </div>
  );
}
