'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { inviteCoach, requestLogin, signInCoach } from '@/lib/auth';
import { closeCoachSession, openCoachSession } from '@/lib/session-cookies';
import { revokeCoachSessions } from '@/lib/sessions';
import { can, gate, gateCandidate, type Member } from '@/lib/authz';
import { setActive, setRoles } from '@/lib/team';
import { assignCandidate } from '@/lib/assign';
import { isRole, type Permission, type Role } from '@/lib/permissions';
import { all, get, insert, run, setSetting, STATUSES, tx, type SettingKey } from '@/lib/db';
import { changeCandidateEmail, getCandidate, getRefs, getTracks, markUpdated, setStatus, type Candidate, type Coach } from '@/lib/data';
import { healStuck, regenerateTracks } from '@/lib/diagnostic';
import { suggestTracksFor } from '@/lib/ai-tracks';
import { improveSubjectFor } from '@/lib/ai-subject-store';
import type { AiProvider } from '@/lib/ai-topics';
import { removeObject } from '@/lib/storage';
import { selectPhoto } from '@/lib/photos';
import { sendReminderNow } from '@/lib/reminders';
import { setEmailsOff } from '@/lib/emails-off';
import { sendGreetings, sendGreetingsTest } from '@/lib/greetings';
import { requestIp } from '@/lib/ratelimit';
import { isEmail } from '@/lib/questions';
import { clearDomainRulesCache, normaliseRuleDomain } from '@/lib/email-domains';
import { forgetEmailsOf } from '@/lib/mail';
import { forgetAccount } from '@/lib/vigie';
import { clearVigieReview } from '@/lib/vigie-store';
import { statusRefusal } from '@/lib/status';
import { exchangeLock, LOCK_MESSAGE, markHandled, mayChooseTrack, tracksWriteRefusal, reopenExchanges, requestPhoto, sendChoice, sendSubject, validatePhoto } from '@/lib/proposals';
import { pitchToSave } from '@/lib/journey';
import { postMessage } from '@/lib/messages';
import { isoOrNull } from '@/lib/dates';
import { saveTalk, talkForFiche } from '@/lib/talks';
import { deleteTalkPhoto, filesOfCandidate, moveTalkPhoto } from '@/lib/talk-photos';
import { createArticle, deleteArticle, getArticle, saveArticle, setPublished, type ArticleFields } from '@/lib/articles';
import { articlePhotos, deleteArticlePhoto, setCaptions, setCover } from '@/lib/article-photos';
import { refundable, translateArticle, type Translation } from '@/lib/ai-translate';
import { providerConfigured } from '@/lib/ai-topics';
import { checkTranslateRate, refundTranslateRate } from '@/lib/ratelimit';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const num = (f: FormData, k: string) => Number(f.get(k));
/** A date field must be « AAAA-MM-JJ » (what <input type="date"> sends); anything else is refused instead of being stored. */
const badDate = (v: string | null) => !!v && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)));
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim(); // a title is typed in a box that grows: no line breaks
const back = (path: string, msg?: string, err = false): never => redirect(msg ? `${path}${path.includes('?') ? '&' : '?'}${err ? 'err' : 'msg'}=${encodeURIComponent(msg)}` : path);
export type Reply = { ok: boolean; msg: string };
/**
 * The fiche's forms post with `_inline` (InlineForm): they get the message back and the page refreshes in place, so the coach stays
 * where they were and keeps what they typed in the other fields. Without it (no JavaScript), the usual redirect with a banner.
 */
const reply = (f: FormData, path: string, msg: string, err = false): Reply => {
  if (!f.has('_inline')) back(path, msg, err);
  revalidatePath(path.split('?')[0]);
  return { ok: !err, msg };
};
/** While a proposal waits for her answer, after she approved her subject or once submitted, the topic is not touched (server side too). */
async function lockedReply(f: FormData, id: number): Promise<Reply | null> {
  const lock = await exchangeLock(id);
  return lock ? reply(f, cpath(id), LOCK_MESSAGE[lock], true) : null;
}

// ---- auth ----------------------------------------------------------------------
export type LoginState = { sent: boolean; devCode?: string; retryMinutes?: number; email?: string; wrong?: boolean };
const retryMinutes = (sec: number) => Math.max(1, Math.ceil(sec / 60));
export async function loginAction(_: unknown, f: FormData): Promise<LoginState> {
  const email = str(f, 'email');
  const r = await requestLogin(email, requestIp(await headers()));
  if (r.retryAfterSec) return { sent: false, retryMinutes: retryMinutes(r.retryAfterSec), email };
  return { sent: true, email, ...(process.env.NODE_ENV === 'development' && r.devCode ? { devCode: r.devCode } : {}) };
}
/** The code typed on the second step: a session opens and the coach lands on the dashboard; otherwise the step stays with a message. */
export async function verifyCodeAction(_: unknown, f: FormData): Promise<LoginState> {
  const email = str(f, 'email');
  const r = await signInCoach(email, str(f, 'code'), requestIp(await headers()));
  if ('retryAfterSec' in r) return { sent: true, email, retryMinutes: retryMinutes(r.retryAfterSec) };
  if ('wrong' in r) return { sent: true, email, wrong: true };
  await openCoachSession(r.coachId);
  redirect('/admin');
}
export async function logoutAction() {
  await closeCoachSession(); // revokes the session on the server too
  redirect('/admin/login');
}

// ---- candidate ---------------------------------------------------------------
// A fiche has tabs (?tab=…); an action sends the coach back to the tab they were on.
const TABS = ['reponses', 'pistes', 'notes', 'photos', 'plan', 'site'];
const cpath = (id: number, tab = '') => `/admin/candidates/${id}${TABS.includes(tab) ? `?tab=${tab}` : ''}`;

/**
 * The first step of every action on one candidate, before anything is read or written: the member may do this, on this candidate.
 * No session → the login page; a missing permission, a candidate out of her reach, unknown or an invalid id → the list, « Candidate
 * introuvable », alike.
 */
async function onCandidate(p: Permission, id: number): Promise<Member> {
  const m = await gateCandidate(p, id);
  if (!m) return back('/admin/candidates', 'Candidate introuvable', true);
  return m;
}

/** The first step of every action reserved to a permission that is not about one candidate: refused → « Introuvable » on the home page. */
async function allowed(p: Permission): Promise<Member> {
  const m = await gate(p);
  if (!m) return back('/admin', 'Introuvable', true);
  return m;
}

/**
 * The « Suivi » card: status, coach and next follow-up date. Only what the coach changed since the page was loaded (the was_* fields)
 * is saved, so a page left open never overwrites what a colleague did meanwhile; a refused status does not block the rest.
 */
export async function followUpAction(f: FormData) {
  const id = num(f, 'id');
  const m = await onCandidate('candidates.follow', id);
  const tab = str(f, 'tab');
  const status = str(f, 'status');
  const coachId = str(f, 'coach_id');
  const date = str(f, 'next_point_date');
  if (!STATUSES.some((s) => s.id === status)) return back(cpath(id, tab), 'Statut inconnu', true);
  if (badDate(date || null)) return back(cpath(id, tab), 'Date non valide : choisis-la dans le calendrier (ou écris-la sous la forme 2026-11-15)', true);
  // the coach is changed only by someone who may assign: a coach_id sent by anyone else is ignored, as if untouched
  const changed = {
    status: status !== str(f, 'was_status'),
    coach: can(m, 'candidates.assign') && coachId !== str(f, 'was_coach'),
    date: date !== str(f, 'was_date'),
  };
  if (!changed.status && !changed.coach && !changed.date) return back(cpath(id, tab), 'Rien n’a changé');
  const refused: string[] = [];
  let saved = false;
  if (changed.status) {
    const why = await statusRefusal(id, status); // against the status in the database: a page left open may be behind
    if (why) refused.push(`Le statut n’a pas changé : ${why}`);
    else { await setStatus(id, status, m.name); saved = true; }
  }
  if (changed.coach) {
    const r = await assignCandidate(m, id, coachId ? num(f, 'coach_id') : null); // only an active person with the coach role
    if (r.ok) saved = true;
    else refused.push(r.msg);
  }
  if (changed.date) { await run('UPDATE candidates SET next_point_date=? WHERE id=?', date || null, id); saved = true; }
  revalidatePath('/admin', 'layout'); // the menu counts the interests to process
  if (refused.length) return back(cpath(id, tab), saved ? `${refused.join(' ')} Le reste est enregistré.` : refused.join(' '), true);
  return back(cpath(id, tab), 'Suivi enregistré');
}

/** « Corriger son email »: the new address has to be verified again (she asks for a code on /acces). */
export async function changeCandidateEmailAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.change_email', id);
  const tab = str(f, 'tab');
  const r = await changeCandidateEmail(id, str(f, 'email'));
  if (!r.ok) return back(cpath(id, tab), r.msg, true);
  if (!r.changed) return back(cpath(id, tab), 'Adresse inchangée.');
  revalidatePath(`/admin/candidates/${id}`);
  return back(cpath(id, tab), 'Email enregistré : il devra être vérifié de nouveau');
}

/** She told the team that she no longer wants the reminders and the news by email (or wants them again): same choice as her own link. */
export async function emailsOffAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.follow', id);
  const c = await getCandidate(id);
  if (!c?.email) return back(cpath(id, str(f, 'tab')), 'Elle n’a pas d’adresse email.', true);
  const off = str(f, 'on') === '1';
  await setEmailsOff(c, off);
  return back(cpath(id, str(f, 'tab')), off ? 'C’est noté : elle ne recevra plus les rappels ni les nouvelles par email.' : 'C’est noté : elle recevra de nouveau les rappels et les nouvelles par email.');
}

/** « J'ai vérifié »: the coach has looked at what Vigie flagged. */
export async function clearVigieReviewAction(f: FormData) {
  const id = num(f, 'id');
  const m = await onCandidate('candidates.follow', id);
  await clearVigieReview(id, m.id);
  revalidatePath(`/admin/candidates/${id}`);
  return back(cpath(id), 'Vérification notée');
}

export async function addNoteAction(f: FormData) {
  const id = num(f, 'id');
  const m = await onCandidate('candidates.follow', id);
  const text = str(f, 'text');
  const next = str(f, 'next_point_date') || null;
  if (badDate(next)) return back(cpath(id, 'notes'), 'Date non valide : choisis-la dans le calendrier (ou écris-la sous la forme 2026-11-15)', true);
  if (!text && !next) return back(cpath(id, 'notes'), 'Écris une note ou fixe une date', true);
  await run('INSERT INTO notes (candidate_id,coach_id,text,next_point_date) VALUES (?,?,?,?)', id, m.id, text || '(prochain point fixé)', next);
  if (next) await run('UPDATE candidates SET next_point_date=? WHERE id=?', next, id);
  await markUpdated(id);
  return back(cpath(id, 'notes'), 'Note ajoutée');
}

export async function saveSubjectAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.subject', id);
  const locked = await lockedReply(f, id);
  if (locked) return locked;
  await run(
    `INSERT INTO subjects (candidate_id,title,abstract,audience,format,application_state,why,plan) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(candidate_id) DO UPDATE SET title=excluded.title, abstract=excluded.abstract, audience=excluded.audience, format=excluded.format,
       application_state=excluded.application_state, why=excluded.why, plan=excluded.plan`,
    id, str(f, 'title'), str(f, 'abstract'), str(f, 'audience') || null, str(f, 'format') || null, str(f, 'application_state') || 'a_soumettre',
    str(f, 'why').slice(0, 1500) || null, str(f, 'plan').slice(0, 3000) || null,
  );
  return reply(f, cpath(id), 'Sujet enregistré');
}

// The candidate id travels as `cid`: a field named `id` shadows form.id, and React then drops the clicked button's `op`.
const AI_MESSAGE: Record<string, string> = {
  disabled: 'Les suggestions par IA ne sont pas activées sur ce serveur (clé API manquante).',
  not_eligible: 'Les suggestions par IA sont possibles pour une candidate sans sujet précis (points de départ A et B) dont le formulaire est terminé.',
  limited: 'Limite atteinte pour aujourd’hui (par coach, ou pour cette candidate). Réessaie demain.',
  refused: 'Le modèle n’a pas pu répondre à cette demande. Les pistes existantes sont inchangées.',
  truncated: 'La réponse du modèle est restée incomplète. Réessaie dans un instant ; les pistes existantes sont inchangées.',
  empty: 'Le modèle n’a rien proposé d’utilisable. Réessaie dans un instant ; les pistes existantes sont inchangées.',
  failed: 'Le service d’IA n’a pas répondu. Réessaie dans un instant ; les pistes existantes sont inchangées.',
};

/** « Suggérer avec l'IA » on a fiche: titles written by the model, added to the tracks for the coach to read. */
export async function suggestTracksAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.subject', id);
  const refusal = await tracksWriteRefusal(id); // waiting for her, subject approved, submitted, or she chose among the tracks sent
  if (refusal) return reply(f, cpath(id), refusal, true);
  const provider: AiProvider = str(f, 'provider') === 'openai' ? 'openai' : 'claude';
  const name = provider === 'openai' ? 'OpenAI' : 'Claude';
  // « Précisions pour l'IA »: kept on the fiche (every next request reuses them), saved before the call so a failure keeps them too
  if (f.has('ai_brief')) await run('UPDATE candidates SET ai_brief=? WHERE id=?', str(f, 'ai_brief').slice(0, 800) || null, id);
  const r = await suggestTracksFor(id, m.id, undefined, provider);
  if (!r.ok) return reply(f, cpath(id), `${name} : ${AI_MESSAGE[r.reason] ?? AI_MESSAGE.failed}`, true);
  return reply(f, cpath(id), `${r.added} nouvelle${r.added > 1 ? 's' : ''} suggestion${r.added > 1 ? 's' : ''} de ${name} (ses précédentes non retenues sont remplacées) : à relire avant d’en retenir`);
}

/** « Améliorer avec Claude / OpenAI » in « Sujet retenu »: three titles, an abstract and how to approach the talk, for the coach to read. */
export async function improveSubjectAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.subject', id);
  const locked = await lockedReply(f, id);
  if (locked) return locked;
  const provider: AiProvider = str(f, 'provider') === 'openai' ? 'openai' : 'claude';
  const name = provider === 'openai' ? 'OpenAI' : 'Claude';
  if (f.has('ai_brief')) await run('UPDATE candidates SET ai_brief=? WHERE id=?', str(f, 'ai_brief').slice(0, 800) || null, id);
  const r = await improveSubjectFor(id, m.id, provider);
  if (!r.ok) {
    const why = r.reason === 'not_eligible' ? 'Il faut un formulaire terminé et un sujet de départ (titre ou résumé).' : AI_MESSAGE[r.reason] ?? AI_MESSAGE.failed;
    return reply(f, cpath(id), `${name} : ${why}`, true);
  }
  return reply(f, cpath(id), `Proposition d’amélioration de ${name} prête, sous le sujet : à relire, puis « Utiliser » ce qui te convient et enregistrer`);
}

export async function trackAction(f: FormData) {
  const id = num(f, 'cid');
  await onCandidate('candidates.subject', id);
  const refusal = await tracksWriteRefusal(id); // waiting for her, subject approved, submitted, or she chose among the tracks sent
  if (refusal) return reply(f, cpath(id), refusal, true);
  const op = str(f, 'op');
  const tid = num(f, 'track_id');
  const track = (await getTracks(id)).find((t) => t.id === tid);
  if ((op === 'add' || op === 'regenerate') && !(await get<{ ok: number }>('SELECT 1 AS ok FROM candidates WHERE id=? AND completed_at IS NOT NULL', id))) {
    return reply(f, cpath(id), 'Possible quand son formulaire sera terminé : les pistes partent de ses réponses.', true);
  }
  if (op === 'add') {
    const title = oneLine(str(f, 'title'));
    if (!title) return reply(f, cpath(id), 'Titre requis', true);
    await run(`INSERT INTO tracks (candidate_id,title,format,origin,position) VALUES (?,?,?,'coach',?)`, id, title, str(f, 'format') || 'talk', (await getTracks(id)).length);
    return reply(f, cpath(id), 'Piste ajoutée');
  }
  if (op === 'regenerate') {
    await regenerateTracks(id);
    return reply(f, cpath(id), 'Pistes régénérées');
  }
  if (!track) return reply(f, cpath(id), 'Piste introuvable', true);
  // A and B: the track that becomes her subject is the one she chooses among those sent (the button is greyed until then; refused here too, before anything is saved)
  if (op === 'choose') {
    const may = await mayChooseTrack(id);
    if (!may.ok) return reply(f, cpath(id), may.error, true);
  }
  // whichever button she pressed, what she typed in the title and the format of this track is kept (and the subject follows a chosen track)
  const title = oneLine(str(f, 'title')) || track.title;
  const format = str(f, 'format') || track.format;
  if (op !== 'delete' && (title !== track.title || format !== track.format)) {
    await run('UPDATE tracks SET title=?, format=? WHERE id=?', title, format, tid);
    if (track.state === 'choisie') await run('UPDATE subjects SET title=?, format=? WHERE candidate_id=?', title, format, id);
  }
  // the sentence « for the candidate » travels in the same form as the title (only retained tracks have the field); only « Enregistrer » keeps it
  const pitch = pitchToSave(op, f.has('pitch') ? str(f, 'pitch') : null);
  if (pitch !== undefined) await run('UPDATE tracks SET pitch=? WHERE id=?', pitch, tid);
  let done: string;
  if (op === 'save') {
    done = 'Piste enregistrée';
  } else if (op === 'discard') {
    await run(`UPDATE tracks SET state='ecartee' WHERE id=?`, tid);
    done = 'Piste écartée';
  } else if (op === 'restore') {
    await run(`UPDATE tracks SET state='generee' WHERE id=?`, tid);
    done = 'Piste rétablie';
  } else if (op === 'shortlist') {
    await run(`UPDATE tracks SET state='retenue_coach' WHERE id=?`, tid);
    done = 'Piste retenue';
  } else if (op === 'choose') {
    await run(`UPDATE tracks SET state='generee' WHERE candidate_id=? AND state='choisie'`, id);
    await run(`UPDATE tracks SET state='choisie' WHERE id=?`, tid);
    // the chosen track becomes the candidate's subject
    await run(
      `INSERT INTO subjects (candidate_id,title,format) VALUES (?,?,?)
       ON CONFLICT(candidate_id) DO UPDATE SET title=excluded.title, format=COALESCE(excluded.format, subjects.format)`,
      id, title, format,
    );
    done = 'Piste choisie : elle devient le sujet de la candidate';
  } else if (op === 'delete') {
    await run('DELETE FROM tracks WHERE id=?', tid);
    done = 'Piste supprimée';
  } else return reply(f, cpath(id), 'Action inconnue', true);
  return reply(f, cpath(id), done);
}

export async function selectPhotoAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.photos', id);
  const photoId = num(f, 'photo_id') || null;
  if (!(await selectPhoto(id, photoId))) return reply(f, cpath(id, 'photos'), 'Photo introuvable', true); // one of hers, or none
  return reply(f, cpath(id, 'photos'), photoId ? 'Photo retenue' : 'Photo non retenue');
}

export async function remindNowAction(f: FormData) {
  const id = num(f, 'id');
  const m = await onCandidate('candidates.message', id);
  const tab = str(f, 'tab');
  const sent = await sendReminderNow(id);
  const emailsPage = can(m, 'emails.view'); // the page Emails is named only to whoever can open it
  if (sent === 'sent') return back(cpath(id, tab), 'Rappel envoyé par email');
  if (sent === 'logged') return back(cpath(id, tab), `Rappel non envoyé : l’envoi d’emails n’est pas configuré${emailsPage ? ', il est seulement enregistré dans la page Emails' : ''}. Écris-lui sur WhatsApp.`, true);
  if (sent === 'failed') return back(cpath(id, tab), `Le rappel n’est pas parti : l’envoi a échoué${emailsPage ? ' (détail dans la page Emails)' : ''}. Écris-lui sur WhatsApp.`, true);
  if (sent === 'today') return back(cpath(id, tab), 'Déjà relancée par email aujourd’hui : un seul email par jour. Écris-lui sur WhatsApp si besoin.', true);
  if (sent === 'off') return back(cpath(id, tab), 'Rappel non envoyé : elle ne veut plus recevoir de rappels par email.', true);
  // the button « Admettre malgré la clôture » is shown only to whoever may admit late: anyone else asks an admin
  if (sent === 'closed') return back(cpath(id, tab), `Les candidatures sont closes pour ce dossier : son lien ne mènerait qu’à la page « candidatures closes ». ${can(m, 'candidates.admit_late') ? 'Admets-la d’abord (bouton « Admettre malgré la clôture »)' : 'Demande d’abord à un admin de l’admettre malgré la clôture'}, puis renvoie le rappel.`, true);
  return back(cpath(id, tab), 'Impossible : pas d’email ou formulaire déjà terminé', true);
}

/** Lets a candidate whose form is unfinished go on after the last day to send an interest (or takes that back). */
export async function admitLateAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.admit_late', id);
  const tab = str(f, 'tab');
  const c = await getCandidate(id);
  if (!c) return back('/admin/candidates', 'Candidate introuvable', true);
  if (c.completed_at) return back(cpath(id, tab), 'Son formulaire est déjà terminé : rien à admettre.', true);
  const on = str(f, 'on') === '1';
  await run(`UPDATE candidates SET admitted_late_at = ${on ? `COALESCE(admitted_late_at, now() at time zone 'utc')` : 'NULL'}, updated_at=(now() at time zone 'utc') WHERE id=?`, id);
  return back(cpath(id, tab), on ? 'Dossier admis malgré la clôture : elle peut terminer son formulaire. Envoie-lui un rappel ou son lien d’accès.' : 'Admission retirée : si la date limite ou son événement est passé, son formulaire est de nouveau clos.');
}

export async function deleteCandidateAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('candidates.delete', id);
  if (str(f, 'confirm') !== 'SUPPRIMER') return back(cpath(id), 'Tape SUPPRIMER pour confirmer', true);
  if (await exchangeLock(id)) return back(cpath(id), 'Suppression impossible pendant les échanges : une proposition attend sa réponse, son sujet est approuvé ou sa candidature soumise.', true);
  const files = await filesOfCandidate(id); // candidacy and stage photos: the rows go with her by cascade, the files must be removed here
  await tx(async () => {
    await forgetEmailsOf(id); // the email log names her too (her emails, the coaches' notices, the digests): it goes with her
    await run('DELETE FROM candidates WHERE id=?', id);
  });
  // Vigie forgets the dossier too, right after the deletion (a failure removing a file must not skip it). It never throws and never
  // undoes the deletion: when Vigie does not confirm, the admin is told so that someone asks again.
  const forgotten = await forgetAccount(id);
  for (const name of files) await removeObject(name);
  if (!forgotten) return back('/admin/candidates', `Candidate supprimée. Vigie n’a pas pu oublier son dossier (n° ${id}) : signale-le à l’équipe technique pour qu’elle relance l’oubli.`, true);
  return back('/admin/candidates', 'Candidate supprimée');
}

// ---- events ----------------------------------------------------------------------
const safePoster = (v: string) => (/^(\/[\w\-./]+|https:\/\/\S+)$/.test(v) ? v : null);

export async function saveEventAction(f: FormData) {
  await allowed('events.manage');
  const nz = (k: string) => str(f, k) || null;
  const id = num(f, 'id');
  const title = str(f, 'title');
  const place = str(f, 'name');
  const posterRaw = str(f, 'poster_url');
  if (badDate(nz('cfp_close_date')) || badDate(nz('event_date'))) return back('/admin/events', 'Date non valide : choisis-la dans le calendrier (ou écris-la sous la forme 2026-11-15)', true);
  if (posterRaw && !safePoster(posterRaw)) return back('/admin/events', 'L’affiche doit être un chemin du site (/events/mon-affiche.jpg) ou une adresse https://', true);
  const ctx = await eventContext(f);
  const ask = f.get('ask_transmission') === '1' ? 1 : 0; // the « Transmission » screen of the form, for this event's candidates
  if (id) {
    await run(
      'UPDATE devfest_events SET title=?, name=?, poster_url=?, cfp_close_date=?, cfp_close_note=?, event_date=?, venue=?, submission_url=?, submission_label=?, theme=?, description=?, accepted_formats=?, themes=?, ask_transmission=? WHERE id=?',
      title || place, place, posterRaw || null, nz('cfp_close_date'), nz('cfp_close_note'), nz('event_date'), nz('venue'), nz('submission_url'), nz('submission_label'),
      ctx.theme, ctx.description, ctx.accepted_formats, ctx.themes, ask, id,
    );
    return back('/admin/events', 'Événement mis à jour');
  }
  if (!title) return back('/admin/events', 'Le nom de l’événement est requis', true);
  const slug = (title).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug || (await get('SELECT 1 FROM devfest_events WHERE city=?', slug))) return back('/admin/events', 'Un événement portant ce nom existe déjà', true);
  await run('INSERT INTO devfest_events (city,name,title,poster_url,cfp_close_date,cfp_close_note,event_date,venue,submission_url,submission_label,theme,description,accepted_formats,themes,ask_transmission) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    slug, place || title, title, posterRaw || null, nz('cfp_close_date'), nz('cfp_close_note'), nz('event_date'), nz('venue'), nz('submission_url'), nz('submission_label'),
    ctx.theme, ctx.description, ctx.accepted_formats, ctx.themes, ask);
  return back('/admin/events', 'Événement ajouté');
}

/** Theme, description, accepted formats and expected themes of an event: lists keep known ids only, in a stable order. */
async function eventContext(f: FormData) {
  const pick = (key: string, known: readonly string[]) => {
    const chosen = new Set(f.getAll(key).map(String));
    const ids = known.filter((v) => chosen.has(v));
    return ids.length ? ids.join(',') : null;
  };
  const domains = (await getRefs()).domains.map((d) => d.value);
  return {
    theme: str(f, 'theme').slice(0, 200) || null,
    description: str(f, 'description').slice(0, 3000) || null,
    accepted_formats: pick('accepted_formats', ['talk', 'lightning', 'atelier']),
    themes: pick('themes', domains),
  };
}

// ---- coaches -----------------------------------------------------------------------
export async function inviteCoachAction(f: FormData) {
  const me = await allowed('team.invite');
  const email = str(f, 'email').toLowerCase();
  const name = str(f, 'name');
  if (!name || !isEmail(email)) return back('/admin/coaches', 'Nom et email valides requis', true);
  const roles = rolesOf(f);
  if (!roles.length) return back('/admin/coaches', 'Coche au moins un rôle.', true);
  if (await get('SELECT 1 FROM coaches WHERE email=?', email)) return back('/admin/coaches', 'Cet email est déjà enregistré', true);
  // the person and her roles together: nobody exists without the roles chosen for her
  const newId = await tx(async () => {
    const id = await insert('INSERT INTO coaches (name,email,whatsapp) VALUES (?,?,?)', name, email, str(f, 'whatsapp') || null);
    for (const role of roles) await run('INSERT INTO team_roles (coach_id, role, granted_by) VALUES (?, ?, ?)', id, role, me.id);
    return id;
  });
  const coach = (await get<Coach>('SELECT * FROM coaches WHERE id=?', newId))!;
  const sent = await inviteCoach(coach, me.name);
  if (sent === 'sent') return back('/admin/coaches', `Invitation envoyée à ${email}`);
  const why = sent === 'failed' ? 'l’envoi a échoué. La connexion reste possible depuis la page de connexion, avec son email' : 'l’envoi d’emails n’est pas configuré';
  return back('/admin/coaches', `${name} figure dans l’équipe, mais l’email d’invitation n’est pas parti (détail dans la page Emails) : ${why}.`, true);
}
/** The roles ticked in a form (`role_admin`, `role_coach` = '1'). */
const rolesOf = (f: FormData): Role[] => (['admin', 'coach'] as const).filter((r) => isRole(r) && f.get(`role_${r}`) === '1');
export async function toggleCoachAction(f: FormData) {
  const me = await allowed('team.toggle');
  const id = num(f, 'id');
  const row = await get<{ active: number }>('SELECT active FROM coaches WHERE id=?', id);
  if (!row) return back('/admin/coaches', 'Introuvable', true);
  const r = await setActive(me.id, id, row.active !== 1);
  if (!r.ok) return back('/admin/coaches', r.msg, true);
  return back('/admin/coaches', 'Accès mis à jour');
}
export async function setRolesAction(f: FormData) {
  const me = await allowed('roles.assign');
  const r = await setRoles(me.id, num(f, 'id'), rolesOf(f));
  if (!r.ok) return back('/admin/coaches', r.msg, true);
  return back('/admin/coaches', 'Rôles mis à jour');
}

// ---- settings ----------------------------------------------------------------------
const CALENDAR_DAYS: [SettingKey, string][] = [['internal_deadline', 'La date limite interne'], ['interest_deadline', 'La date limite des intérêts'], ['rehearsal_date', 'Le jour de répétition']];
export async function saveSettingsAction(f: FormData) {
  await allowed('settings.manage');
  // a date is a real day or empty: nothing is saved when one cannot be read
  for (const [k, label] of CALENDAR_DAYS) if (str(f, k) && !isoOrNull(str(f, k))) return back('/admin/settings', `${label} n’est pas une date valide (AAAA-MM-JJ). Rien n’a été enregistré.`, true);
  const keys: SettingKey[] = ['notification_email', 'internal_deadline', 'interest_deadline', 'rehearsal_date', 'rehearsal_info', 'reminder_first_hours', 'reminder_interval_hours', 'reminder_max', 'domains', 'angles', 'topic_focus'];
  for (const k of keys) await setSetting(k, str(f, k));
  await setSetting('calendar_reminders_enabled', f.get('calendar_reminders_enabled') ? 'true' : 'false');
  // show_tracks_to_candidates is no longer offered: the candidate only sees the frozen copies her coach sends (the row stays untouched)
  await setSetting('reminders_enabled', f.get('reminders_enabled') ? 'true' : 'false');
  return back('/admin/settings', 'Réglages enregistrés');
}

// ---- email domain rules ------------------------------------------------------------
export async function saveDomainRuleAction(f: FormData) {
  const me = await allowed('domains.manage');
  if (!str(f, 'domain')) return back('/admin/settings', 'Indique un domaine (par exemple exemple.org).', true);
  const domain = normaliseRuleDomain(str(f, 'domain'));
  if (!domain) return back('/admin/settings', `« ${str(f, 'domain').slice(0, 80)} » n’est pas un nom de domaine valide (par exemple exemple.org).`, true);
  const kind = str(f, 'kind') === 'allow' ? 'allow' : 'block';
  const reason = oneLine(str(f, 'reason')).slice(0, 200) || null;
  await run(`INSERT INTO email_domain_rules (domain, kind, reason, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (domain) DO UPDATE SET kind = EXCLUDED.kind, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by`, domain, kind, reason, me.id);
  clearDomainRulesCache();
  revalidatePath('/admin/settings');
  return back('/admin/settings', `Règle enregistrée : ${domain} (${kind === 'allow' ? 'autorisé' : 'bloqué'}).`);
}
export async function deleteDomainRuleAction(f: FormData) {
  await allowed('domains.manage');
  const id = num(f, 'id');
  if (Number.isInteger(id) && id > 0) await run('DELETE FROM email_domain_rules WHERE id = $1', id);
  clearDomainRulesCache();
  revalidatePath('/admin/settings');
  return back('/admin/settings', 'Règle supprimée.');
}

/** Finishes the dossiers left « done » without an end date (the former two-step finish): same steps as the last screen, mails included. */
export async function recoverStuckAction() {
  await allowed('settings.manage');
  const rows = await all<Candidate>(`SELECT * FROM candidates WHERE current_screen='done' AND completed_at IS NULL ORDER BY id`);
  let finished = 0;
  for (const c of rows) {
    try {
      if ((await healStuck(c)).completed_at) finished++;
    } catch (e) {
      console.error('[recover] dossier', c.id, e);
    }
  }
  revalidatePath('/admin/settings');
  if (rows.length === 0) return back('/admin/settings', 'Aucun dossier bloqué.');
  return back('/admin/settings', `${finished} dossier${finished > 1 ? 's' : ''} finalisé${finished > 1 ? 's' : ''} sur ${rows.length}${finished < rows.length ? (finished === 0 ? ' : aucun n’a abouti, détail dans le journal du serveur' : ' : les autres ont échoué, détail dans le journal du serveur') : ''}.`, finished < rows.length);
}

// ---- the wishes, sent once to the candidates ticked on the page ---------------------
const WISHES = '/admin/emails/voeux';
export async function testGreetingsAction() {
  const m = await allowed('emails.send');
  const status = await sendGreetingsTest(m.email);
  return back(WISHES, status === 'failed' ? 'Le test n’est pas parti : le détail est dans Emails.' : status === 'logged' ? 'Resend n’est pas configuré : le test est seulement journalisé.' : `Test envoyé à ${m.email}.`, status === 'failed');
}
export async function sendGreetingsAction(f: FormData) {
  await allowed('emails.send');
  const ids = f.getAll('ids').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!ids.length) return back(WISHES, 'Coche au moins une destinataire.', true);
  const r = await sendGreetings(ids);
  const parts = [`${r.sent} email${r.sent > 1 ? 's' : ''} envoyé${r.sent > 1 ? 's' : ''}`];
  if (r.logged) parts.push(`${r.logged} seulement journalisé${r.logged > 1 ? 's' : ''} (Resend n’est pas configuré)`);
  if (r.failed) parts.push(`${r.failed} en échec : relance l’envoi pour réessayer, le détail est dans Emails`);
  return back(WISHES, `${parts.join(', ')}.`, r.failed > 0);
}

// ---- exchanges with the candidate (proposals flow) -------------------------------
/** An unknown candidate has no fiche to come back to: the banner shows on the list. */
const fail = (f: FormData, id: number, error: string, tab = ''): Reply => (error === 'Candidate introuvable' ? back('/admin/candidates', error, true) : reply(f, cpath(id, tab), error, true));
export async function sendChoiceAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.subject', id);
  const r = await sendChoice(id, m.id);
  return r.ok ? reply(f, cpath(id), 'Choix envoyé à la candidate : elle est prévenue par email') : fail(f, id, r.error);
}
export async function sendSubjectAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.subject', id);
  const r = await sendSubject(id, m.id);
  return r.ok ? reply(f, cpath(id), 'Sujet envoyé à la candidate pour validation : elle est prévenue par email') : fail(f, id, r.error);
}
export async function requestPhotoAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.photos', id);
  const r = await requestPhoto(id, m.id, str(f, 'comment'));
  return r.ok ? reply(f, cpath(id, 'photos'), 'Nouvelle photo demandée à la candidate') : fail(f, id, r.error, 'photos');
}
export async function validatePhotoAction(f: FormData) {
  const id = num(f, 'cid');
  await onCandidate('candidates.photos', id);
  const r = await validatePhoto(id, num(f, 'photo_id'));
  return r.ok ? reply(f, cpath(id, 'photos'), 'Photo validée') : fail(f, id, r.error, 'photos');
}
export async function reopenExchangesAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.subject', id);
  const r = await reopenExchanges(id, m.name);
  return r.ok ? reply(f, cpath(id), 'Échanges rouverts : tu peux de nouveau lui envoyer une proposition') : reply(f, cpath(id), r.error, true);
}
/** The same reopening from a plain form (the tracks tab): the page reloads on the fiche with the confirmation, where the tracks are editable again. */
export async function reopenExchangesRedirectAction(f: FormData): Promise<void> {
  await reopenExchangesAction(f); // no `_inline` field: it answers with a redirect
}
export async function markHandledAction(f: FormData) {
  const id = num(f, 'cid');
  await onCandidate('candidates.message', id);
  await markHandled(id);
  return reply(f, cpath(id), 'Réponse marquée comme traitée');
}

/** The coach writes to the candidate: under one exchange (`proposal_id`) or on its own. She is emailed; her messages are then handled. */
export async function messageAction(f: FormData) {
  const id = num(f, 'cid');
  const m = await onCandidate('candidates.message', id);
  const raw = str(f, 'proposal_id');
  const r = await postMessage({ candidateId: id, author: 'coach', coachId: m.id, proposalId: raw ? Number(raw) : null, body: String(f.get('body') ?? '') });
  return r.ok ? reply(f, cpath(id), 'Message envoyé : elle est prévenue par email') : r.error === 'Candidate introuvable' ? back('/admin/candidates', r.error, true) : reply(f, cpath(id), r.error, true);
}

// ---- « Sur le site »: her talk on the public site --------------------------------
/** The public pages read the database on every visit; the fiche is refreshed by reply(). */
const refreshPublic = () => { revalidatePath('/'); revalidatePath('/talks', 'layout'); revalidatePath('/articles', 'layout'); };

/** The texts need talks.prepare; « publié » and « sur l'accueil » come from the form only with talks.publish, else they stay as saved. */
export async function saveTalkAction(f: FormData) {
  const id = num(f, 'id');
  const m = await onCandidate('talks.prepare', id);
  let flags = { published: f.get('published') === '1', on_home: f.get('on_home') === '1' };
  if (!can(m, 'talks.publish')) {
    const { talk } = await talkForFiche(id); // the row saveTalk writes to: none yet means not published
    flags = { published: talk?.published === 1, on_home: talk?.on_home === 1 };
  }
  const r = await saveTalk(id, {
    published: flags.published, public_name: oneLine(str(f, 'public_name')),
    title_fr: oneLine(str(f, 'title_fr')), title_en: oneLine(str(f, 'title_en')),
    tagline_fr: oneLine(str(f, 'tagline_fr')), tagline_en: oneLine(str(f, 'tagline_en')),
    summary_fr: str(f, 'summary_fr'), summary_en: str(f, 'summary_en'), testimonial_fr: str(f, 'testimonial_fr'), testimonial_en: str(f, 'testimonial_en'),
    quote_fr: oneLine(str(f, 'quote_fr')), quote_en: oneLine(str(f, 'quote_en')),
    on_home: flags.on_home,
  });
  if (!r.ok) return reply(f, cpath(id, 'site'), r.msg, true);
  refreshPublic();
  return reply(f, cpath(id, 'site'), flags.published ? 'Enregistré : son talk est sur le site' : 'Enregistré (pas publié)');
}

export async function talkPhotoAction(f: FormData) {
  const id = num(f, 'id');
  await onCandidate('talks.prepare', id);
  const talkId = num(f, 'talk_id');
  const photoId = num(f, 'photo_id');
  if (!(await get('SELECT 1 FROM talks WHERE id = ? AND candidate_id = ?', talkId, id))) return reply(f, cpath(id, 'site'), 'Talk introuvable', true);
  const op = str(f, 'op');
  if (op === 'delete') await deleteTalkPhoto(talkId, photoId);
  else if (op === 'up' || op === 'down') await moveTalkPhoto(talkId, photoId, op === 'up' ? -1 : 1);
  else return reply(f, cpath(id, 'site'), 'Action inconnue', true);
  refreshPublic();
  return reply(f, cpath(id, 'site'), op === 'delete' ? 'Photo retirée' : 'Ordre enregistré');
}

// ---- articles ----------------------------------------------------------------------
const apath = (id: number) => `/admin/articles/${id}`;
const ARTICLE_FIELDS = ['title_fr', 'title_en', 'lead_fr', 'lead_en', 'body_fr', 'body_en'] as const;
/** The body keeps its line breaks (paragraphs, headings): only its ends are trimmed. */
const longText = (f: FormData, k: string) => String(f.get(k) ?? '').replace(/\r\n?/g, '\n').trim();

export async function createArticleAction(f: FormData) {
  await allowed('articles.manage');
  const id = await createArticle(str(f, 'source_lang') === 'en' ? 'en' : 'fr');
  redirect(apath(id));
}

/** Both languages and the captions of its images, as typed (a proposed translation is saved only here, after she read it). */
export async function saveArticleAction(f: FormData) {
  await allowed('articles.manage');
  const id = num(f, 'id');
  const fields = Object.fromEntries(ARTICLE_FIELDS.map((k) => [k, k.startsWith('title') ? oneLine(str(f, k)) : longText(f, k)])) as ArticleFields;
  const r = await saveArticle(id, fields);
  if (!r.ok) return reply(f, apath(id), r.msg, true);
  for (const p of await articlePhotos(id)) {
    if (f.has(`caption_fr_${p.id}`) || f.has(`caption_en_${p.id}`)) await setCaptions(id, p.id, oneLine(str(f, `caption_fr_${p.id}`)), oneLine(str(f, `caption_en_${p.id}`)));
  }
  refreshPublic();
  return reply(f, apath(id), 'Article enregistré');
}

export async function publishArticleAction(f: FormData) {
  await allowed('articles.manage');
  const id = num(f, 'id');
  const on = str(f, 'on') === '1';
  const r = await setPublished(id, on);
  if (!r.ok) return reply(f, apath(id), r.msg, true);
  refreshPublic();
  return reply(f, apath(id), on ? 'Article publié : il est sur le site.' : 'Article dépublié : il n’est plus sur le site.');
}

export async function deleteArticleAction(f: FormData) {
  await allowed('articles.manage');
  const id = num(f, 'id');
  if (str(f, 'confirm') !== 'SUPPRIMER') return back(apath(id), 'Tape SUPPRIMER pour confirmer', true);
  await deleteArticle(id);
  refreshPublic();
  return back('/admin/articles', 'Article supprimé');
}

/** An image of the article: make it the cover, take the cover off, or delete it (its file too). */
export async function articlePhotoAction(f: FormData) {
  await allowed('articles.manage');
  const id = num(f, 'id');
  const photoId = num(f, 'photo_id');
  if (!(await articlePhotos(id)).some((p) => p.id === photoId)) return reply(f, apath(id), 'Image introuvable', true);
  const op = str(f, 'op');
  if (op === 'cover') await setCover(id, photoId);
  else if (op === 'uncover') await setCover(id, null);
  else if (op === 'delete') await deleteArticlePhoto(id, photoId);
  else return reply(f, apath(id), 'Action inconnue', true);
  refreshPublic();
  return reply(f, apath(id), op === 'delete' ? 'Image supprimée' : op === 'cover' ? 'Couverture choisie' : 'Plus de couverture');
}

const TRANSLATE_MESSAGE: Record<string, string> = {
  disabled: 'La traduction par IA n’est pas activée sur ce serveur (clé API manquante).',
  limited: 'Limite de 20 traductions par jour atteinte. Réessaie demain.',
  too_long: 'Texte trop long pour une traduction (30 000 caractères au plus). Rien n’a changé.',
  refused: 'Le modèle n’a pas pu traduire ce texte. Rien n’a changé.',
  truncated: 'La traduction est restée incomplète (texte trop long ?). Réessaie ; rien n’a changé.',
  empty: 'Le modèle n’a rien rendu d’utilisable. Réessaie dans un instant ; rien n’a changé.',
  failed: 'Le service d’IA n’a pas répondu. Réessaie dans un instant ; rien n’a changé.',
};

/**
 * « Proposer la traduction »: the source language as typed in the form (saved or not) → the other language, sent back to fill the form.
 * Nothing is saved here: the coach reads, corrects, then saves.
 */
export async function translateArticleAction(f: FormData): Promise<{ ok: true; translation: Translation; warnings: string[] } | { ok: false; msg: string }> {
  const coach = await allowed('articles.manage');
  const a = await getArticle(num(f, 'id'));
  if (!a) return { ok: false, msg: 'Article introuvable.' };
  const provider: AiProvider = str(f, 'provider') === 'openai' ? 'openai' : 'claude';
  const name = provider === 'openai' ? 'OpenAI' : 'Claude';
  const from = a.source_lang;
  const to = from === 'fr' ? 'en' : 'fr';
  const title = oneLine(str(f, `title_${from}`));
  const lead = longText(f, `lead_${from}`);
  const body = longText(f, `body_${from}`);
  if (!title && !lead && !body) return { ok: false, msg: `Écris d’abord le texte en ${from === 'fr' ? 'français' : 'anglais'}.` };
  if (!providerConfigured(provider)) return { ok: false, msg: `${name} : ${TRANSLATE_MESSAGE.disabled}` };
  if (!(await checkTranslateRate(coach.id)).ok) return { ok: false, msg: TRANSLATE_MESSAGE.limited };
  const captions = (await articlePhotos(a.id)).map((p) => ({ num: p.num, text: oneLine(str(f, `caption_${from}_${p.id}`)) }));
  const r = await translateArticle({ from, to, title, lead, body, captions }, provider);
  if (!r.ok) {
    console.error('[ai] article translation failed', { article: a.id, provider, reason: r.reason, detail: r.detail });
    if (refundable(r)) await refundTranslateRate(coach.id).catch(() => {}); // a timeout is not given back: the model was billed
    return { ok: false, msg: `${name} : ${TRANSLATE_MESSAGE[r.reason] ?? TRANSLATE_MESSAGE.failed}` };
  }
  console.log('[ai] article translation', { article: a.id, provider, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
  return { ok: true, translation: r.translation, warnings: r.warnings };
}
