// Email sending via Resend (https://resend.com), or logged-only when RESEND_API_KEY is not set, + bilingual templates.
import { logText, logSubject, consoleLine } from './maillog.ts';
import crypto from 'node:crypto';
import { after } from 'next/server.js';
import { get, run } from './db.ts';
import { resolveAppUrl } from './env.ts';
import { typoFr } from './text.ts';
import { CONTACT_EMAIL } from './contact.ts';
import type { Locale } from './questions.ts';

export const appUrl = () => resolveAppUrl(process.env).url;
/** The only link to her space: the sign-in page. No token, no email in it. */
export const accessUrl = () => `${appUrl()}/acces`;
const API = () => (process.env.RESEND_API_URL || 'https://api.resend.com').replace(/\/$/, '');
// MAIL_FROM must be an address on a domain verified in Resend (e.g. "SheSpeaks <no-reply@mail.yourdomain.com>").
const FROM = () => process.env.MAIL_FROM || 'SheSpeaks <onboarding@resend.dev>';
export const mailConfigured = () => !!process.env.RESEND_API_KEY;

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  kind: string;
  candidateId?: number | null;
  /** Reminders and news only: what her « Ne plus recevoir ces emails » link carries (emails-off.ts). */
  stop?: string;
}

/** Shown in the preview and the test of a message, where there is no candidate: the page says it is an example. */
export const STOP_EXAMPLE = 'apercu';
const stopPage = (token: string, loc: Locale) => `${appUrl()}/desabonnement?d=${encodeURIComponent(token)}&lang=${loc}`;
/** The mailbox's own « Se désabonner » button (RFC 8058): it posts to this address, no page to open. */
const stopHeaders = (token: string) => ({ 'List-Unsubscribe': `<${appUrl()}/api/desabonnement?d=${encodeURIComponent(token)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Resend's default limit is 2 requests/second. All sends of this server instance go through one queue,
// spaced out, so a burst (confirmation + coach notifications + digest) never trips 429.
// (Kept on globalThis: Next bundles each route separately, so a module-level variable would not be shared.)
const gq = globalThis as unknown as { __ssMailChain?: Promise<unknown> };
const gap = () => Number(process.env.RESEND_MIN_GAP_MS ?? 550);
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const result = (gq.__ssMailChain ?? Promise.resolve()).then(fn);
  gq.__ssMailChain = result.then(() => sleep(gap()), () => sleep(gap()));
  return result;
}

interface Delivered { id: string | null }

/** POST /emails with retries on 429 / 5xx / network errors. The idempotency key makes retries safe (no duplicate mail). */
async function resendSend(m: Mail): Promise<Delivered> {
  const key = crypto.randomUUID();
  const replyTo = process.env.MAIL_REPLY_TO?.trim();
  const body = JSON.stringify({ from: FROM(), to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(replyTo ? { reply_to: replyTo } : {}), ...(m.stop ? { headers: stopHeaders(m.stop) } : {}) });
  let lastError = 'unknown error';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${API()}/emails`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
      if (res.ok) return { id: json.id ?? null };
      lastError = `${res.status} ${json.name ?? ''} ${json.message ?? ''}`.trim();
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === 3) break;
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 10) * 1000 : 1000 * attempt);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (attempt === 3) break;
      await sleep(1000 * attempt);
    }
  }
  throw new Error(lastError);
}

/** Never throws: a mail failure must not break a candidate's journey. Always recorded in email_log. */
export async function sendMail(m: Mail): Promise<'sent' | 'logged' | 'failed'> {
  let status: 'sent' | 'logged' | 'failed' = 'logged';
  let error: string | null = null;
  let providerId: string | null = null;
  if (mailConfigured()) {
    try {
      providerId = (await queued(() => resendSend(m))).id;
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = e instanceof Error ? e.message : String(e);
      console.error('[mail] failed', m.kind, m.to, error);
    }
  } else {
    // No mail provider (local development, preprod, CI): the message, code included, is how a developer reads the code. Never on the
    // production stack, which also refuses to start without a provider (env.ts). email_log below never has the code.
    console.log(consoleLine(m, process.env));
  }
  try {
    await run('INSERT INTO email_log (kind,to_addr,subject,body_text,status,error,candidate_id,provider_id) VALUES (?,?,?,?,?,?,?,?)', m.kind, m.to, logSubject(m), logText(m), status, error, m.candidateId ?? null, providerId);
  } catch (e) {
    console.error('[mail] could not write email_log', e);
  }
  return status;
}

/**
 * Erase a candidate from the email log, before her dossier is deleted: the emails tied to her dossier, those sent to her address without
 * one (her access links), and the coaches' digests that name her address. Run it while her dossier still exists: it reads her email there.
 */
export async function forgetEmailsOf(candidateId: number): Promise<void> {
  const c = await get<{ email: string | null }>('SELECT email FROM candidates WHERE id=?', candidateId);
  const email = c?.email?.trim().toLowerCase() || null;
  if (email) await run('DELETE FROM email_log WHERE candidate_id=? OR lower(to_addr)=? OR position(? in lower(body_text)) > 0', candidateId, email, email);
  else await run('DELETE FROM email_log WHERE candidate_id=?', candidateId);
}

/** Run email work after the HTTP response has been sent (Vercel keeps the function alive via waitUntil). */
/** Tests (no request scope) and `next dev` (which hands the code back) run a mail job inline; a real request answers first, then sends. */
export const runNow = (): boolean => process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !!process.env.NODE_TEST_CONTEXT;

export function deferMail(job: () => Promise<unknown>) {
  try {
    after(job);
  } catch {
    void job().catch((e) => console.error('[mail] deferred job failed', e)); // outside a request (scripts)
  }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Layout {
  image?: { path: string; alt: string }; // served by the app, across the card, above the heading
  heading: string;
  paragraphs: string[]; // plain text; escaped here
  facts?: [string, string][];
  cta?: { label: string; url: string };
  signature?: { name: string; role: string; url: string };
  footer?: string;
  why: keyof (typeof WHY)['fr']; // the reason at the bottom: why this email reached her
  loc?: Locale; // of the lines at the bottom (French when absent)
  stop?: string; // the « Ne plus recevoir ces emails » link: reminders and news only
}

/** Why the email reached its reader, at the bottom of every email. */
const WHY = {
  fr: {
    form: 'Tu reçois cet email parce que tu as donné cette adresse dans le formulaire d’intérêt SheSpeaks.',
    code: 'Tu reçois cet email parce qu’un code a été demandé pour cette adresse sur le site SheSpeaks.',
    team: 'Tu reçois cet email parce que tu fais partie de l’équipe SheSpeaks.',
    invite: 'Tu reçois cet email parce que l’équipe SheSpeaks t’invite à la rejoindre.',
  },
  en: {
    form: 'You are receiving this email because you gave this address in the SheSpeaks interest form.',
    code: 'You are receiving this email because a code was requested for this address on the SheSpeaks website.',
    team: 'You are receiving this email because you are part of the SheSpeaks team.',
    invite: 'You are receiving this email because the SheSpeaks team invites you to join.',
  },
} as const;
const BOTTOM = {
  fr: { question: 'Une question, ou ce n’est pas toi ? Écris-nous :', privacy: 'Ce que nous faisons de tes données', stop: 'Ne plus recevoir ces emails' },
  en: { question: 'A question, or not you? Write to us:', privacy: 'What we do with your data', stop: 'Stop receiving these emails' },
} as const;

function render(l0: Layout): { html: string; text: string } {
  const l: Layout = { ...l0, heading: typoFr(l0.heading), paragraphs: l0.paragraphs.map(typoFr), facts: l0.facts?.map(([k, v]) => [typoFr(k), v] as [string, string]) };
  const logo = `${appUrl()}/brand/shespeaks-logo-nuit.png`;
  const loc = l.loc ?? 'fr';
  const [why, b] = [WHY[loc][l.why], BOTTOM[loc]];
  const privacy = `${appUrl()}/confidentialite?lang=${loc}`;
  const stop = l.stop ? stopPage(l.stop, loc) : null;
  const small = (url: string, label: string) => `<a href="${esc(url)}" style="color:#4F5570;text-decoration:underline">${esc(label)}</a>`;
  const html = `<!doctype html><html><body style="margin:0;background:#F4F3F7;font-family:Archivo,'Helvetica Neue',Arial,sans-serif;color:#111528">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F3F7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #D9D7E2">
<tr><td style="background:#111528;padding:22px 28px"><img src="${logo}" alt="SheSpeaks by Techies Connect'" height="44" style="display:block;height:44px;width:auto"></td></tr>
${l.image ? `<tr><td><img src="${esc(appUrl() + l.image.path)}" alt="${esc(l.image.alt)}" width="560" style="display:block;width:100%;height:auto"></td></tr>\n` : ''}<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:24px;line-height:30px;font-weight:800">${esc(l.heading)}</h1>
${l.paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:24px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}
${
  l.facts
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;width:100%;border-top:1px solid #D9D7E2">${l.facts
        .map(([k, v]) => `<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid #D9D7E2;font-size:13px;color:#4F5570;width:38%;vertical-align:top">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #D9D7E2;font-size:15px">${esc(v)}</td></tr>`)
        .join('')}</table>`
    : ''
}
${l.cta ? `<p style="margin:22px 0 8px"><a href="${esc(l.cta.url)}" style="display:inline-block;background:#F5A524;color:#111528;font-weight:700;text-decoration:none;padding:13px 26px;border-radius:999px;font-size:16px">${esc(l.cta.label)}</a></p><p style="margin:0 0 6px;font-size:12px;color:#4F5570;word-break:break-all">${esc(l.cta.url)}</p>` : ''}${l.signature ? `<p style="margin:0;font-size:16px;line-height:24px"><strong>${esc(l.signature.name)}</strong><br>${esc(l.signature.role)}<br><a href="${esc(l.signature.url)}" style="color:#111528">${esc(l.signature.url)}</a></p>` : ''}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #D9D7E2;font-size:12px;color:#4F5570;letter-spacing:.12em;text-transform:uppercase;font-family:'IBM Plex Mono',monospace">${esc(l.footer ?? "SheSpeaks by Techies Connect'")}</td></tr>
<tr><td style="padding:0 28px 20px;font-size:12px;line-height:18px;color:#4F5570">${esc(why)}<br>${esc(b.question)} ${small(`mailto:${CONTACT_EMAIL}`, CONTACT_EMAIL)}<br>${small(privacy, b.privacy)}${stop ? ` &nbsp;·&nbsp; ${small(stop, b.stop)}` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    l.heading,
    '',
    ...l.paragraphs.flatMap((p) => [p, '']),
    ...(l.facts ? [...l.facts.map(([k, v]) => `${k} : ${v}`), ''] : []),
    ...(l.cta ? [`${l.cta.label} : ${l.cta.url}`, ''] : []),
    ...(l.signature ? [l.signature.name, l.signature.role, l.signature.url, ''] : []),
    '—',
    l.footer ?? "SheSpeaks by Techies Connect'",
    '',
    why,
    `${b.question} ${CONTACT_EMAIL}`,
    `${b.privacy} : ${privacy}`,
    ...(stop ? [`${b.stop} : ${stop}`] : []),
  ].join('\n');
  return { html, text };
}

type Built = { subject: string; html: string; text: string; stop?: string };
const build = (subject: string, l: Layout): Built => ({ subject, ...render(l), ...(l.stop ? { stop: l.stop } : {}) });
/** `build` for the team's emails (the admin space is in French). */
const buildTeam = (subject: string, l: Omit<Layout, 'why'>): Built => build(subject, { ...l, why: 'team', footer: 'SheSpeaks · espace coach' });

/** The one sentence that says what the button to her space asks of her: it opens the sign-in page, not her space. */
export const accessHint = (loc: Locale) => (loc === 'fr' ? 'Pour entrer, saisis ton email sur la page : on t’envoie un code.' : 'To get in, enter your email on the page: we’ll send you a code.');
/** `build` for candidate emails (`stop`: a reminder, that she can refuse): when the button points to her sign-in page, the sentence goes right before it. */
const buildFor = (loc: Locale, stop?: string) => (subject: string, l: Omit<Layout, 'why' | 'loc' | 'stop'>): Built =>
  build(subject, { ...l, paragraphs: l.cta?.url.endsWith('/acces') ? [...l.paragraphs, accessHint(loc)] : l.paragraphs, why: 'form', loc, stop });
const first = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] || '';

// ---------------------------------------------------------------------------
// Candidate emails
// ---------------------------------------------------------------------------
export function candidateStarted(c: { name: string }, resumeUrl: string, loc: Locale): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('Ton formulaire SheSpeaks est commencé', {
        heading: `Bienvenue ${first(c.name)} !`,
        paragraphs: [
          'Tes réponses sont enregistrées au fur et à mesure. Si tu t’interromps, tu pourras reprendre exactement là où tu t’es arrêtée, depuis n’importe quel appareil.',
          'Le parcours prend 8 à 10 minutes.',
        ],
        cta: { label: 'Reprendre mon formulaire', url: resumeUrl },
      })
    : build('Your SheSpeaks interest form has started', {
        heading: `Welcome ${first(c.name)}!`,
        paragraphs: [
          'Your answers are saved as you go. If you get interrupted, you can pick up exactly where you left off, from any device.',
          'The journey takes 8 to 10 minutes.',
        ],
        cta: { label: 'Resume my form', url: resumeUrl },
      });
}

/** The team's wishes at the end of the first cohort, sent once by hand from the admin (greetings.ts). Written by the founder, in French only. */
export function candidateGreetings2027(stop: string): Built {
  return build('Merci et belle année 2027, chère SheSpeaker !', {
    why: 'form',
    stop,
    image: { path: '/email/bonne-annee-2027.jpg', alt: 'Happy New Year SheSpeaker! 2027' },
    heading: 'Hello chère SheSpeaker,',
    paragraphs: [
      'En cette fin d’année 2026, je tenais personnellement à te remercier pour l’intérêt que tu as porté à SheSpeaks et pour la confiance que tu nous as accordée à l’occasion de notre toute première cohorte.',
      'Que tu aies pu monter sur scène ou non, j’aimerais que tu retiennes une chose : avoir osé envisager de prendre la parole est déjà un premier pas important.',
      'Si tu n’as pas pu aller au bout de cette aventure, j’espère sincèrement que ce n’est que partie remise. Ne renonce pas à cette ambition. D’autres occasions se présenteront et nous serons ravis de t’accompagner à nouveau.',
      'Si tu as eu l’occasion de monter sur scène, toutes mes félicitations ! J’espère que cette expérience n’est que le début d’une longue aventure et que tu continueras à partager tes connaissances, tes expériences et tes idées sur de nombreuses autres scènes.',
      'Chez SheSpeaks, nous avons également beaucoup appris grâce à vous, et cette première cohorte nous conforte dans notre volonté de poursuivre l’aventure en 2027.',
      'De nouvelles cohortes se préparent, et si tu as déjà un événement en ligne de mire, n’hésite pas à nous en parler.',
      'Encore une fois, merci d’avoir fait partie des premières à croire en SheSpeaks.',
      'Je te souhaite une merveilleuse année 2027, pleine d’opportunités, d’accomplissements et, bien évidemment, de nouvelles scènes à conquérir !',
      'À très bientôt,',
    ],
    signature: { name: 'Valentine Nguemne', role: 'Initiatrice de SheSpeaks by Techies Connect’', url: 'https://shespeaks.techiesconnect.org' },
  });
}

export function candidateConfirmation(c: { name: string }, planUrl: string, loc: Locale): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('L’équipe SheSpeaks a bien reçu ton formulaire d’intérêt', {
        heading: `C’est reçu, ${first(c.name)} !`,
        paragraphs: [
          'L’équipe SheSpeaks a bien reçu ton formulaire d’intérêt. On le relit et on revient vers toi sur WhatsApp ou par email pour la suite.',
          'Ton plan de route personnalisé est prêt : retrouve-le quand tu veux avec le bouton ci-dessous.',
        ],
        cta: { label: 'Voir mon plan de route', url: planUrl },
      })
    : build('The SheSpeaks team has received your interest form', {
        heading: `Got it, ${first(c.name)}!`,
        paragraphs: [
          'The SheSpeaks team has received your interest form. We are reading it and will get back to you on WhatsApp or by email.',
          'Your personalised roadmap is ready: come back to it anytime with the button below.',
        ],
        cta: { label: 'See my roadmap', url: planUrl },
      });
}

export function candidateReminder(c: { name: string }, resumeUrl: string, loc: Locale, step: { done: number; total: number }, stop?: string): Built {
  const build = buildFor(loc, stop);
  return loc === 'fr'
    ? build('Il te reste peu de chose pour finir ton formulaire', {
        heading: `${first(c.name)}, ta scène t’attend`,
        paragraphs: [
          `Tu as commencé ton formulaire d’intérêt SheSpeaks (écran ${step.done} sur ${step.total}) mais tu ne l’as pas terminé. Il te reste quelques minutes : tes réponses sont déjà enregistrées.`,
          'Une fois terminé, l’équipe SheSpeaks reçoit ton dossier et tu obtiens ton plan de route personnalisé.',
        ],
        cta: { label: 'Reprendre là où je me suis arrêtée', url: resumeUrl },
      })
    : build('Just a little left to finish your interest form', {
        heading: `${first(c.name)}, your stage is waiting`,
        paragraphs: [
          `You started your SheSpeaks interest form (screen ${step.done} of ${step.total}) but haven’t finished it. It only takes a few minutes: your answers are already saved.`,
          'Once you’re done, the SheSpeaks team receives your file and you get your personalised roadmap.',
        ],
        cta: { label: 'Pick up where I left off', url: resumeUrl },
      });
}

export function candidateChoiceSent(name: string, url: string, loc: Locale): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('L’équipe SheSpeaks te propose des sujets', { heading: `${first(name)}, choisis ton sujet`, paragraphs: ['L’équipe SheSpeaks a préparé des sujets pour toi, avec pour chacun la raison pour laquelle il te correspond.', 'Choisis celui que tu préfères, ou dis-nous si aucun ne te convient : on t’en proposera d’autres.'], cta: { label: 'Voir les sujets', url } })
    : build('The SheSpeaks team suggests topics for you', { heading: `${first(name)}, pick your topic`, paragraphs: ['The SheSpeaks team has prepared topics for you, each with why it suits you.', 'Pick your favourite, or tell us if none fits: we will suggest others.'], cta: { label: 'See the topics', url } });
}
export function candidateSubjectSent(name: string, url: string, loc: Locale): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('Ton sujet ajusté est prêt : dis-nous s’il te convient', { heading: `${first(name)}, ton sujet a été ajusté`, paragraphs: ['L’équipe SheSpeaks a retravaillé ton sujet : titre, résumé, ce qui a changé et pourquoi, et des conseils pour l’aborder sur scène.', 'Approuve-le, ou demande des changements en expliquant ce que tu souhaites.'], cta: { label: 'Voir mon sujet', url } })
    : build('Your adjusted topic is ready: tell us if it works for you', { heading: `${first(name)}, your topic has been adjusted`, paragraphs: ['The SheSpeaks team reworked your topic: title, abstract, what changed and why, and tips to approach it on stage.', 'Approve it, or ask for changes and explain what you would like.'], cta: { label: 'See my topic', url } });
}
export function candidatePhotoRequested(name: string, url: string, loc: Locale, comment: string): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('Une nouvelle photo, s’il te plaît', { heading: `${first(name)}, encore une photo`, paragraphs: ['L’équipe SheSpeaks te demande une nouvelle photo de speaker :', comment], cta: { label: 'Ajouter une photo', url } })
    : build('A new photo, please', { heading: `${first(name)}, one more photo`, paragraphs: ['The SheSpeaks team asks for a new speaker photo:', comment], cta: { label: 'Add a photo', url } });
}
export function candidateReadyToSubmit(name: string, url: string, loc: Locale, i: { title: string; abstract: string; cfpUrl: string | null; cfpLabel: string | null; deadline: string | null }): Built {
  const build = buildFor(loc);
  const facts: [string, string][] = loc === 'fr'
    ? [['Titre', i.title], ['Résumé', i.abstract], ...(i.deadline ? [['Date limite', i.deadline]] as [string, string][] : []), ...(i.cfpUrl ? [['Où soumettre', i.cfpLabel || i.cfpUrl]] as [string, string][] : [])]
    : [['Title', i.title], ['Abstract', i.abstract], ...(i.deadline ? [['Deadline', i.deadline]] as [string, string][] : []), ...(i.cfpUrl ? [['Where to submit', i.cfpLabel || i.cfpUrl]] as [string, string][] : [])];
  return loc === 'fr'
    ? build('Tout est prêt : tu peux soumettre ta candidature', { heading: `${first(name)}, à toi de jouer`, paragraphs: ['Ton sujet est approuvé et ta photo validée. Soumets ta candidature à l’appel à speakers, puis confirme-le dans ton espace.'], facts, cta: { label: 'Ouvrir mon espace', url } })
    : build('All set: you can submit your application', { heading: `${first(name)}, over to you`, paragraphs: ['Your topic is approved and your photo validated. Submit your application to the call for speakers, then confirm it in your space.'], facts, cta: { label: 'Open my space', url } });
}
export function candidateProposalReminder(name: string, url: string, loc: Locale, stop?: string): Built {
  const build = buildFor(loc, stop);
  return loc === 'fr'
    ? build('L’équipe SheSpeaks attend ta réponse', { heading: `${first(name)}, un petit rappel`, paragraphs: ['L’équipe SheSpeaks t’a envoyé une proposition il y a deux jours. Réponds-nous depuis ton espace pour avancer vers ta candidature.'], cta: { label: 'Voir la proposition', url } })
    : build('The SheSpeaks team is waiting for your answer', { heading: `${first(name)}, a quick reminder`, paragraphs: ['The SheSpeaks team sent you a proposal two days ago. Answer from your space to move towards your application.'], cta: { label: 'See the proposal', url } });
}
// ---- calendar reminders (closing of the form, exchanges, submission) -------------------------------------------------------------
const inDays = (n: number, loc: Locale) => (loc === 'fr' ? (n <= 0 ? 'ce soir' : n === 1 ? 'demain' : `dans ${n} jours`) : n <= 0 ? 'tonight' : n === 1 ? 'tomorrow' : `in ${n} days`);
const daysLeftFr = (n: number) => `${n} jour${n > 1 ? 's' : ''}`;

/** `daysLeft`: whole days from today to the last day (0 = today). `deadline`: that day, written for her. */
export function candidateClosingReminder(c: { name: string }, resumeUrl: string, loc: Locale, i: { daysLeft: number; deadline: string; step: { done: number; total: number } }, stop?: string): Built {
  const build = buildFor(loc, stop);
  const n = i.daysLeft;
  return loc === 'fr'
    ? build(n <= 0 ? 'Dernier jour pour envoyer ton intérêt SheSpeaks' : `Plus que ${daysLeftFr(n)} pour envoyer ton intérêt SheSpeaks`, {
        heading: `${first(c.name)}, il est encore temps`,
        paragraphs: [
          `Tu as commencé ton formulaire d’intérêt SheSpeaks (écran ${i.step.done} sur ${i.step.total}) sans le terminer.`,
          n <= 0
            ? `Les candidatures ferment ce soir (${i.deadline}) : ensuite, plus aucun formulaire ne pourra être envoyé.`
            : `Les candidatures sont ouvertes jusqu’au ${i.deadline} inclus (${inDays(n, loc)}) : ensuite, plus aucun formulaire ne pourra être envoyé.`,
          'Tes réponses sont déjà enregistrées : il te reste quelques minutes.',
        ],
        cta: { label: 'Reprendre là où je me suis arrêtée', url: resumeUrl },
      })
    : build(n <= 0 ? 'Last day to send your SheSpeaks interest' : `Only ${n} day${n > 1 ? 's' : ''} left to send your SheSpeaks interest`, {
        heading: `${first(c.name)}, there is still time`,
        paragraphs: [
          `You started your SheSpeaks interest form (screen ${i.step.done} of ${i.step.total}) without finishing it.`,
          n <= 0
            ? `Applications close tonight (${i.deadline}): after that, no form can be sent any more.`
            : `Applications are open until ${i.deadline} inclusive (${inDays(n, loc)}): after that, no form can be sent any more.`,
          'Your answers are already saved: it only takes a few minutes.',
        ],
        cta: { label: 'Pick up where I left off', url: resumeUrl },
      });
}

/** She has to answer her coach (choose a topic, approve a subject, add a photo) before the internal submission date. */
export function candidateExchangeReminder(name: string, url: string, loc: Locale, i: { what: 'choix' | 'sujet' | 'photo'; daysLeft: number; deadline: string }, stop?: string): Built {
  const build = buildFor(loc, stop);
  const fr = { choix: ['L’équipe SheSpeaks attend ton choix de sujet', 'L’équipe SheSpeaks t’a proposé des sujets : choisis celui que tu préfères depuis ton espace.'], sujet: ['L’équipe SheSpeaks attend ta réponse sur ton sujet', 'L’équipe SheSpeaks t’a envoyé ton sujet ajusté : approuve-le, ou demande des changements, depuis ton espace.'], photo: ['L’équipe SheSpeaks attend ta photo', 'L’équipe SheSpeaks attend ta photo de speaker : ajoute-la depuis ton espace.'] }[i.what];
  const en = { choix: ['The SheSpeaks team is waiting for your choice of topic', 'The SheSpeaks team suggested topics: pick the one you prefer from your space.'], sujet: ['The SheSpeaks team is waiting for your answer on your topic', 'The SheSpeaks team sent you your adjusted topic: approve it, or ask for changes, from your space.'], photo: ['The SheSpeaks team is waiting for your photo', 'The SheSpeaks team is waiting for your speaker photo: add it from your space.'] }[i.what];
  return loc === 'fr'
    ? build(fr[0], { heading: `${first(name)}, on compte sur toi`, paragraphs: [fr[1], `La date limite SheSpeaks est le ${i.deadline} (${inDays(i.daysLeft, loc)}) : plus tôt tu réponds, plus vite vous finalisez ta candidature ensemble.`], cta: { label: 'Ouvrir mon espace', url } })
    : build(en[0], { heading: `${first(name)}, we are counting on you`, paragraphs: [en[1], `The SheSpeaks deadline is ${i.deadline} (${inDays(i.daysLeft, loc)}): the sooner you answer, the sooner you finalise your application together.`], cta: { label: 'Open my space', url } });
}

/**
 * Her topic is approved and her photo validated: she has to submit. `kind`: whether the date is the team's internal date or the call's
 * own closing; `callCloses` is the call's closing when the date is the internal one.
 */
export function candidateSubmitReminder(name: string, url: string, loc: Locale, i: { daysLeft: number; date: string; kind: 'internal' | 'cfp'; callCloses: string | null; where: string | null }, stop?: string): Built {
  const build = buildFor(loc, stop);
  const n = i.daysLeft;
  const facts = i.where ? ([[loc === 'fr' ? 'Où soumettre' : 'Where to submit', i.where]] as [string, string][]) : undefined;
  const when = inDays(n, loc);
  return loc === 'fr'
    ? build(n <= 0 ? 'Dernier jour pour soumettre ta candidature' : `Plus que ${daysLeftFr(n)} pour soumettre ta candidature`, {
        heading: `${first(name)}, à toi de jouer`,
        paragraphs: [
          'Ton sujet est approuvé et ta photo validée : il ne reste qu’à soumettre ta candidature à l’appel à speakers.',
          i.kind === 'internal'
            ? `La date limite SheSpeaks est le ${i.date} (${when})${i.callCloses ? ` : elle laisse à l’équipe le temps de relire avant la clôture de l’appel, le ${i.callCloses}` : ''}.`
            : `L’appel à speakers ferme le ${i.date} (${when}).`,
          'Une fois soumise, confirme-le dans ton espace.',
        ],
        facts,
        cta: { label: 'Ouvrir mon espace', url },
      })
    : build(n <= 0 ? 'Last day to submit your application' : `Only ${n} day${n > 1 ? 's' : ''} left to submit your application`, {
        heading: `${first(name)}, over to you`,
        paragraphs: [
          'Your topic is approved and your photo validated: all that is left is to submit your application to the call for speakers.',
          i.kind === 'internal'
            ? `The SheSpeaks deadline is ${i.date} (${when})${i.callCloses ? `: it leaves the team time to proofread before the call closes on ${i.callCloses}` : ''}.`
            : `The call for speakers closes on ${i.date} (${when}).`,
          'Once submitted, confirm it in your space.',
        ],
        facts,
        cta: { label: 'Open my space', url },
      });
}
/** Her coach wrote to her (a reply under an exchange, or a message on its own): the text, and her space to answer. */
export function candidateCoachMessage(name: string, url: string, loc: Locale, body: string): Built {
  const build = buildFor(loc);
  return loc === 'fr'
    ? build('L’équipe SheSpeaks t’a écrit', { heading: `Bonjour ${first(name)},`, paragraphs: ['L’équipe SheSpeaks t’a écrit :', body, 'Tu peux répondre depuis ton espace.'], cta: { label: 'Répondre dans mon espace', url } })
    : build('The SheSpeaks team wrote to you', { heading: `Hello ${first(name)},`, paragraphs: ['The SheSpeaks team wrote to you:', body, 'You can answer from your space.'], cta: { label: 'Answer in my space', url } });
}
/** The candidate wrote to the coaches; `about`: the exchange she answers under, if any. */
export function coachCandidateMessage(c: { name: string }, body: string, ficheUrl: string, about: string | null = null): Built {
  const line = `${c.name} t’a écrit`;
  return buildTeam(`${c.name} a écrit un message`, { heading: line, paragraphs: [...(about ? [`À propos de : ${about}`] : []), 'Son message :', body], cta: { label: 'Répondre sur sa fiche', url: ficheUrl } });
}
const ANSWER_LABEL: Record<string, string> = {
  choisie: 'a choisi un sujet', aucune: 'ne retient aucun des sujets proposés', approuvee: 'approuve son sujet', changements: 'demande des changements sur son sujet',
  photo_deposee: 'a déposé une nouvelle photo', soumise: 'a soumis sa candidature',
};
/** `topic`: the title of the topic she chose, from the frozen copy of the choice; `ideas`: what she imagines for it (« choisie » only). */
export function coachCandidateAnswered(c: { name: string }, what: string, comment: string | null, ficheUrl: string, topic: string | null = null, ideas: string[] = []): Built {
  const line = `${c.name} ${ANSWER_LABEL[what] ?? 'a répondu'}${topic ? ` : « ${topic} »` : ''}`;
  return buildTeam(line, {
    heading: line,
    paragraphs: [
      ...(ideas.length ? ['Ce qu’elle a imaginé :', ...ideas] : []),
      ...(comment ? ['Son commentaire :', comment] : []),
      ...(!ideas.length && !comment ? ['Ouvre sa fiche pour la suite.'] : []),
    ],
    cta: { label: 'Ouvrir la fiche', url: ficheUrl },
  });
}

// ---------------------------------------------------------------------------
// Coach / admin emails (admin space is in French)
// ---------------------------------------------------------------------------
export function coachNewDiagnostic(
  c: { name: string; eventLabel: string; branchLabel: string; whatsapp: string; email: string | null; subject?: string | null },
  ficheUrl: string,
): Built {
  return buildTeam(`Nouvel intérêt reçu : ${c.name} (${c.eventLabel})`, {
    heading: 'Un formulaire d’intérêt vient d’être soumis',
    paragraphs: ['Une candidate a terminé son parcours. Sa fiche récapitulative est prête à être relue ; reprends contact avec elle pour la suite.'],
    facts: [
      ['Candidate', c.name],
      ['Événement', c.eventLabel],
      ['Point de départ', c.branchLabel],
      ...(c.subject ? ([['Sujet', c.subject]] as [string, string][]) : []),
      ['WhatsApp', c.whatsapp],
      ...(c.email ? ([['Email', c.email]] as [string, string][]) : []),
    ],
    cta: { label: 'Ouvrir la fiche', url: ficheUrl },
  });
}


export interface StalledItem {
  name: string;
  eventLabel: string;
  whatsapp: string;
  email: string | null;
  screenLabel: string;
  hoursIdle: number;
  tier: number;
  url: string;
  /** A prefilled WhatsApp nudge to finish the form (null without a number). */
  waUrl?: string | null;
}
export function coachStalledDigest(recipientName: string, items: StalledItem[], proposalReminders = 0): Built {
  const n = items.length;
  // the subject used to read « Relance à faire », which sounded like a reminder addressed to the coach (#47): it is a list to follow
  return buildTeam(n === 1 ? `À suivre : ${items[0].name} n’a pas fini son formulaire` : `À suivre : ${n} candidates n’ont pas fini leur formulaire`, {
    heading: n === 1 ? 'Une candidate n’a pas terminé son formulaire' : `${n} candidates n’ont pas terminé leur formulaire`,
    paragraphs: [
      `Bonjour ${first(recipientName)}, ${n === 1 ? 'cette candidate a commencé le parcours puis s’est arrêtée' : 'ces candidates ont commencé le parcours puis se sont arrêtées'}.${items.some((i) => i.email) ? (n === 1 ? ' Elle a reçu un rappel automatique par email ce matin.' : ' Celles qui ont laissé une adresse ont reçu un rappel automatique par email ce matin.') : ''} Un message WhatsApp personnel est souvent le meilleur coup de pouce : le lien ci-dessous l’ouvre avec un message prêt à envoyer.`,
      ...items.map(
        (i) =>
          `• ${i.name} — ${i.eventLabel} — arrêtée à « ${i.screenLabel} » depuis ${i.hoursIdle < 48 ? `${i.hoursIdle} h` : `${Math.round(i.hoursIdle / 24)} jours`} (relance n° ${i.tier})${i.waUrl ? `\n  Relancer sur WhatsApp : ${i.waUrl}` : `\n  WhatsApp : ${i.whatsapp}`}${i.email ? `\n  Email : ${i.email}` : ''}\n  Fiche : ${i.url}`,
      ),
      ...(proposalReminders > 0 ? [`Propositions relancées ce matin : ${proposalReminders}`] : []),
    ],
    cta: { label: 'Voir les candidates en cours', url: `${appUrl()}/admin/candidates?status=en_cours` },
  });
}

export function candidateAssignedEmail(coachName: string, candidateName: string, url: string): Built {
  return buildTeam('Une candidate t’a été confiée', {
    heading: 'Une candidate t’a été confiée',
    paragraphs: [`Bonjour ${first(coachName)}, ${candidateName} fait désormais partie des candidates que tu accompagnes. Sa fiche est prête : tu y trouves son parcours, ses messages et la suite à lui proposer.`],
    facts: [['Candidate', candidateName]],
    cta: { label: 'Ouvrir la fiche', url },
  });
}

/** The 6-digit code that opens a space (candidate) or the coach space: typed on the page where it was asked, never a link. */
export function loginCodeEmail(code: string, loc: Locale, who: 'candidate' | 'coach'): Built {
  const footer = who === 'coach' ? 'SheSpeaks · espace coach' : undefined;
  return loc === 'fr'
    ? build(who === 'coach' ? `Ton code de connexion SheSpeaks : ${code}` : `Ton code SheSpeaks : ${code}`, {
      heading: code,
      paragraphs: ['Tape ce code sur la page où tu l’as demandé. Il est valable 10 minutes et ne sert qu’une fois.', 'Si tu n’as rien demandé, ignore cet email.'],
      footer,
      why: 'code',
    })
    : build(who === 'coach' ? `Your SheSpeaks login code: ${code}` : `Your SheSpeaks code: ${code}`, {
      heading: code,
      paragraphs: ['Type this code on the page where you asked for it. It is valid for 10 minutes and works only once.', 'If you didn’t ask for it, ignore this email.'],
      footer: who === 'coach' ? 'SheSpeaks · coach space' : undefined,
      why: 'code',
      loc,
    });
}

export function coachInvite(name: string, invitedBy: string, loginUrl: string): Built {
  return build('Invitation à rejoindre SheSpeaks comme coach', {
    heading: `Bienvenue ${first(name)} !`,
    paragraphs: [`${invitedBy} t’invite à rejoindre l’espace coach SheSpeaks pour accompagner des candidates jusqu’au jour J.`, `Connecte-toi sur ${loginUrl} avec cette adresse email : tu recevras un code.`],
    footer: 'SheSpeaks · espace coach',
    why: 'invite',
  });
}
