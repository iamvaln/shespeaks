import Link from 'next/link';
import { candidateRows, type Row } from '@/lib/admin-data';
import { STATUSES, statusLabel } from '@/lib/db';
import { listCoaches } from '@/lib/data';
import { fmtDate } from '@/lib/i18n';
import { norm, initials } from '@/lib/text';
import { can, pageGate, scopeOf } from '@/lib/authz';
import { screenProgress } from '@/lib/reminders';
import { MENTOR_FILTERS, matchesMentor } from '@/lib/mentors';
import { BRANCH_SHORT, elapsed, one, pageList, statusTone } from '@/lib/admin-format';
import { WAITING_SR } from '@/lib/journey';
import { AutoSubmitForm } from '@/components/AutoSubmitForm';
import { CurrentIntoView } from '@/components/CurrentIntoView';
import { domainOf, loadDomainRules, ruleKind } from '@/lib/email-domains';
import { needsReview } from '@/lib/vigie-store';
import { Icon } from '@/components/admin-icons';

type SP = Record<'q' | 'event' | 'status' | 'coach' | 'start' | 'mentor' | 'order' | 'page' | 'msg', string | string[] | undefined>;

export const metadata = { title: 'Candidates' };
export const dynamic = 'force-dynamic';

const PER_PAGE = 25;
const DEFAULT_ORDER = 'activity-desc';
const COLS: Record<string, (a: Row, b: Row) => number> = {
  name: (a, b) => norm(a.name ?? '').localeCompare(norm(b.name ?? '')),
  event: (a, b) => a.event_label.localeCompare(b.event_label),
  status: (a, b) => STATUSES.findIndex((s) => s.id === a.status) - STATUSES.findIndex((s) => s.id === b.status),
  activity: (a, b) => a.updated_at.localeCompare(b.updated_at),
  received: (a, b) => (a.completed_at ?? '').localeCompare(b.completed_at ?? ''), // how long she has been waiting
};
const ORDER_CHOICES: [string, string][] = [['activity-desc', 'Activité récente'], ['activity-asc', 'Activité ancienne'], ['received-asc', 'Attente la plus longue'], ['name-asc', 'Nom A → Z'], ['status-asc', 'Statut'], ['event-asc', 'Événement']];

const TODO = 'a_traiter';

export default async function Candidates({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const me = await pageGate('candidates.view');
  const sp = { q: one(raw.q), event: one(raw.event), status: one(raw.status), coach: one(raw.coach), start: one(raw.start), mentor: one(raw.mentor), order: one(raw.order), page: one(raw.page), msg: one(raw.msg) };
  const all = await candidateRows(scopeOf(me, 'candidates.view')!); // the gate let her in: her candidates, or all of them
  // the coach filter (« À attribuer », « Mes candidates », a colleague) is for whoever assigns; anyone else sees only her own anyway
  const canAssign = can(me, 'candidates.assign');
  const coaches = canAssign ? await listCoaches() : [];
  const others = coaches.filter((c) => c.id !== me.id);
  const domainRules = await loadDomainRules(); // once per render: the verdict per row is pure
  const blockedDomain = (email: string | null) => !!email && ruleKind(domainOf(email), domainRules) === 'block';
  const now = new Date();
  const events = [...new Set(all.map((r) => r.event_label))].sort();
  const q = norm(sp.q);
  const qDigits = sp.q.replace(/\D/g, ''); // « +237 612 345 678 » and « 237612345678 » find the same candidate

  // only known values are used: a hand-typed ?order=__proto__ or ?start=Z is ignored
  const [col, dir] = sp.order.split('-');
  const order = Object.hasOwn(COLS, col) && (dir === 'asc' || dir === 'desc') ? `${col}-${dir}` : DEFAULT_ORDER;
  const [orderCol, orderDir] = order.split('-');
  const start = Object.hasOwn(BRANCH_SHORT, sp.start) ? sp.start : '';
  // « À traiter »: the candidates whose next step is the coach's (the same journey as the fiche), whatever their status
  const status = sp.status === TODO || STATUSES.some((s) => s.id === sp.status) ? sp.status : '';
  const event = events.includes(sp.event) ? sp.event : ''; // an unknown event or coach is ignored, as the drop-down shows it
  const coachFilter = canAssign && (sp.coach === 'none' || coaches.some((c) => String(c.id) === sp.coach)) ? sp.coach : '';
  const mentor = MENTOR_FILTERS.some(([v]) => v === sp.mentor) ? sp.mentor : ''; // « Marraines »: her answer to « support a future candidate in turn? »

  // every filter but the status: the status tabs count what each one would show
  const base = all.filter(
    (r) =>
      (!event || r.event_label === event) &&
      (!coachFilter || (coachFilter === 'none' ? r.coach_id === null : String(r.coach_id ?? '') === coachFilter)) &&
      (!start || r.branch === start) &&
      matchesMentor(r.mentor, mentor) &&
      (!q || norm(`${r.name} ${r.topic} ${r.whatsapp} ${r.email ?? ''} ${r.role ?? ''}`).includes(q) || (qDigits.length >= 5 && (r.whatsapp ?? '').replace(/\D/g, '').includes(qDigits))),
  );
  const counts = new Map<string, number>();
  for (const r of base) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const rows = base.filter((r) => !status || (status === TODO ? r.journey?.waiting === 'coach' || r.message_to_handle : r.status === status)).sort((a, b) => COLS[orderCol](a, b) * (orderDir === 'asc' ? 1 : -1) || a.id - b.id); // ties: by id, so a page never repeats or skips a row

  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const shown = rows.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const filtered = !!(sp.q || event || status || coachFilter || start || mentor);

  const href = (over: Record<string, string>) => {
    const p = new URLSearchParams();
    const merged: Record<string, string> = { q: sp.q, event, status, coach: coachFilter, start, mentor, order: order === DEFAULT_ORDER ? '' : order, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const qs = p.toString();
    return `/admin/candidates${qs ? `?${qs}` : ''}`;
  };
  const sortHref = (c: string) => href({ order: order === `${c}-asc` ? `${c}-desc` : order === `${c}-desc` ? `${c}-asc` : c === 'activity' ? 'activity-desc' : `${c}-asc`, page: '' });
  const aria = (c: string): 'ascending' | 'descending' | undefined => (order === `${c}-asc` ? 'ascending' : order === `${c}-desc` ? 'descending' : undefined);
  const arrow = (c: string) => (order === `${c}-asc` ? ' ↑' : order === `${c}-desc` ? ' ↓' : '');

  const tabs = [{ id: '', label: 'Toutes', n: base.length }, { id: TODO, label: 'À traiter', n: base.filter((r) => r.journey?.waiting === 'coach' || r.message_to_handle).length }, ...STATUSES.filter((s) => (counts.get(s.id) ?? 0) > 0 || s.id === status || s.id === 'diagnostic_recu' || s.id === 'en_cours').map((s) => ({ id: s.id, label: s.label, n: counts.get(s.id) ?? 0 }))];

  return (
    <div className="a-page" style={{ gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
        <h1 className="a-h1" style={{ margin: 0 }}>Candidates</h1>
        <span className="a-muted" style={{ fontSize: 15 }}>{all.length} au total</span>
      </div>
      {sp.msg && <div className="flash" role="status" style={{ margin: 0 }}>{sp.msg}</div>}

      <CurrentIntoView className="a-tabs" aria-label="Filtrer par statut">
        {tabs.map((t) => (
          <Link key={t.id || 'all'} href={href({ status: t.id, page: '' })} className="a-tab" aria-current={(status || '') === t.id ? 'true' : undefined}>
            {t.label}<span>{t.n}</span>
          </Link>
        ))}
      </CurrentIntoView>

      <AutoSubmitForm key={JSON.stringify([sp.q, event, status, coachFilter, start, mentor, order])} className="a-filters" method="get" action="/admin/candidates" defaults={{ order: DEFAULT_ORDER }} role="search" aria-label="Rechercher et filtrer">
        {status && <input type="hidden" name="status" value={status} />}
        <label className="a-field a-field-search">
          <span className="sr-only">Rechercher</span>
          <Icon name="search" />
          <input type="search" name="q" defaultValue={sp.q} placeholder="Nom, sujet, téléphone, email…" autoComplete="off" />
        </label>
        <label className="a-field-select"><span className="sr-only">Événement</span>
          <select name="event" defaultValue={event}><option value="">Tous les événements</option>{events.map((c) => <option key={c}>{c}</option>)}</select></label>
        {canAssign && (
          <label className="a-field-select"><span className="sr-only">Coach</span>
            <select name="coach" defaultValue={coachFilter}>
              <option value="">Toutes les candidates</option>
              <option value="none">À attribuer</option>
              {(me.roles.includes('coach') || coachFilter === String(me.id)) && <option value={me.id}>Mes candidates</option>}
              {others.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select></label>
        )}
        <label className="a-field-select"><span className="sr-only">Point de départ</span>
          <select name="start" defaultValue={start}><option value="">Tous les départs</option>{Object.entries(BRANCH_SHORT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="a-field-select"><span className="sr-only">Marraines</span>
          <select name="mentor" defaultValue={mentor}>{MENTOR_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="a-field-select a-only-s"><span className="sr-only">Trier par</span>
          <select name="order" defaultValue={order}>{(ORDER_CHOICES.some(([v]) => v === order) ? ORDER_CHOICES : [...ORDER_CHOICES, [order, 'Tri actuel'] as [string, string]]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <noscript><button className="a-btn">Filtrer</button></noscript>
        {filtered && <Link className="a-more" href="/admin/candidates" style={{ alignSelf: 'center' }}>Réinitialiser</Link>}
      </AutoSubmitForm>

      <p className="a-legend" aria-hidden="true">
        <span><i className="is-coach" />À toi d’agir</span><span><i className="is-candidate" />Elle a la main</span><span><i className="is-none" />Terminé</span>
      </p>
      <section className="a-card is-flush" aria-label="Liste des candidates">
        {rows.length === 0 ? (
          <p className="a-empty">Aucune candidate ne correspond. {filtered && <Link className="a-more" href="/admin/candidates">Réinitialiser les filtres</Link>}</p>
        ) : (
          <div role="table" aria-label="Candidates" style={{ ['--cols' as string]: 'minmax(0,2.3fr) minmax(0,1.5fr) minmax(0,1.7fr) minmax(0,1.2fr) 190px 56px 110px 18px', ['--cols-m' as string]: 'minmax(0,2.4fr) minmax(0,1.5fr) 190px 56px 104px' }}>
            <div role="row" className="a-th">
              <span role="columnheader" aria-sort={aria('name')}><Link href={sortHref('name')} className="a-sort">Nom{arrow('name')}</Link></span>
              <span role="columnheader" aria-sort={aria('event')}><Link href={sortHref('event')} className="a-sort">Événement{arrow('event')}</Link></span>
              <span role="columnheader" className="a-hide-mid">Sujet</span>
              <span role="columnheader" className="a-hide-m">Départ</span>
              <span role="columnheader" aria-sort={aria('status')}><Link href={sortHref('status')} className="a-sort">Statut{arrow('status')}</Link></span>
              <span role="columnheader">Coach</span>
              <span role="columnheader" aria-sort={aria('activity')}><Link href={sortHref('activity')} className="a-sort">Activité{arrow('activity')}</Link></span>
              <span role="columnheader" className="a-hide-m"><span className="sr-only">Ouvrir</span></span>
            </div>
            {shown.map((r) => {
              const p = r.status === 'en_cours' ? screenProgress(r, r.asks_transmission) : null;
              return (
                <div role="row" className={`a-tr is-cand${r.message_to_handle ? ' wait-coach' : r.journey ? ` wait-${r.journey.waiting}` : ''}`} key={r.id}>
                  <div role="cell" className="a-cell-name c-name">
                    <span className="a-avatar-c" aria-hidden="true">{initials(r.name ?? '')}</span>
                    <span style={{ minWidth: 0 }}>
                      <Link href={`/admin/candidates/${r.id}`} className="a-name a-stretch">{r.name}</Link>
                      <span className="a-sub">{r.role}</span>
                      {blockedDomain(r.email) && <span className="a-pill is-red" style={{ marginTop: 4 }} title="Le domaine de son adresse email est bloqué par une règle de domaine">Domaine bloqué</span>}
                      {needsReview(r) && <span className="a-pill is-amber" style={{ marginTop: 4 }} title="Vigie a relevé des points à vérifier : ouvre la fiche">À vérifier</span>}
                      <span className="a-sub a-only-s">{r.event_label}{r.branch ? ` · ${BRANCH_SHORT[r.branch]}` : ''}</span>
                      {(r.branch || r.topic) && <span className="a-sub a-m-only">{[r.branch ? BRANCH_SHORT[r.branch] : '', r.topic].filter(Boolean).join(' · ')}</span>}
                    </span>
                  </div>
                  <span role="cell" className="a-trunc a-hide-s" title={r.event_label}>{r.event_label}</span>
                  <span role="cell" className={`a-trunc a-hide-mid c-topic${r.topic ? '' : ' a-muted'}`} title={r.topic || undefined}>{r.topic || (r.status === 'en_cours' ? '—' : 'Pas encore de sujet')}</span>
                  <span role="cell" className={`a-trunc a-hide-s a-hide-m${r.branch ? '' : ' a-muted'}`}>{r.branch ? BRANCH_SHORT[r.branch] : 'Pas encore choisi'}</span>
                  <span role="cell" className="c-status">
                    <span className={`a-pill is-${statusTone(r.status)}`}>{statusLabel(r.status)}</span>
                    {p && <span className="a-sub" style={{ marginTop: 4 }}>écran {p.done} sur {p.total}</span>}
                    {r.journey && <span className={`a-journey is-${r.journey.waiting}`}>{r.journey.label}<span className="sr-only"> ({WAITING_SR[r.journey.waiting]})</span></span>}
                  </span>
                  <span role="cell" className="c-coach">
                    {r.coach_name
                      ? <span className={`a-coach${r.coach_id === me.id ? ' is-me' : ''}`} title={r.coach_name}>{initials(r.coach_name)}<span className="sr-only"> {r.coach_name}</span></span>
                      : <span className="a-coach is-none">–<span className="sr-only">À attribuer</span></span>}
                  </span>
                  <span role="cell" className="a-muted c-when" title={fmtDate(r.updated_at, 'fr', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}>il y a {elapsed(r.updated_at, now)}</span>
                  <span role="cell" className="a-chev a-hide-s a-hide-m" aria-hidden="true"><Icon name="chevron" /></span>
                </div>
              );
            })}
          </div>
        )}
        {rows.length > 0 && (
          <div className="a-card-foot a-pager">
            <span className="a-muted">{(page - 1) * PER_PAGE + 1} à {(page - 1) * PER_PAGE + shown.length} sur {rows.length}</span>
            {pages > 1 && (
              <nav aria-label="Pagination" className="a-pages">
                {page > 1 ? <Link href={href({ page: String(page - 1) })} aria-label="Page précédente" className="a-page-link"><Icon name="chevron" style={{ transform: 'scaleX(-1)' }} /></Link> : null}
                {pageList(page, pages).map((n, i) => n === '…'
                  ? <span key={`g${i}`} className="a-page-gap" aria-hidden="true">…</span>
                  : <Link key={n} href={href({ page: String(n) })} className="a-page-link" aria-current={n === page ? 'page' : undefined} aria-label={`Page ${n}`}>{n}</Link>)}
                {page < pages ? <Link href={href({ page: String(page + 1) })} aria-label="Page suivante" className="a-page-link"><Icon name="chevron" /></Link> : null}
              </nav>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
