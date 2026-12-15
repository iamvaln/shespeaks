'use client';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  SCREENS, SELF_CHECKS, asksTransmission, flowFor, totalSteps, visibleQuestions, resolveOptions,
  type Answers, type Answer, type Branch, type Locale, type Question, type Refs,
} from '@/lib/questions';
import { assembleAbstract } from '@/lib/abstract';
import { autoChecks } from '@/lib/review';
import { wordCount } from '@/lib/text';
import { t } from '@/lib/i18n';
import { ResumeCode } from './ResumeCode';

// the answers of « Ton profil » wait here (this tab only) while the code is typed, so a refresh shows the code step again
const PENDING_KEY = 'ss_pending_profile';
const PENDING_MAX_MS = 15 * 60 * 1000;
type Pending = { email: string; values: Answers; at: number };

export interface WizardInit {
  candidate: { name: string; branch: Branch | null; current: string; completed: boolean; locale: Locale } | null;
  answers: Answers;
  refs: Refs;
}

export function Wizard({ init, locale }: { init: WizardInit; locale: Locale }) {
  const d = t(locale).wiz;
  const router = useRouter();
  const [answers, setAnswers] = useState<Answers>(init.answers);
  const [screenId, setScreenId] = useState<string>(init.candidate && init.candidate.current !== 'done' ? init.candidate.current : 'profile');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  // Vigie saw a likely typo in the email domain: the domain it suggests, and whether she may keep her address as typed (cleared when P4 changes)
  const [typo, setTypo] = useState<{ suggestion?: string; keepable?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // « Ton profil » is sent: the code sent to her address is typed before anything is saved (a dossier exists once it is)
  const [awaitingCode, setAwaitingCode] = useState<Pending | null>(null);
  // the code opened nothing yet: her address has only finished dossiers, she chooses (the same code serves either choice)
  const [choice, setChoice] = useState<{ code: string } | null>(null);
  const [choiceBusy, setChoiceBusy] = useState(false);
  const [choiceMsg, setChoiceMsg] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, boolean>>(() => Object.fromEntries(SELF_CHECKS.map((s) => [s.code, init.answers[`chk_${s.code}`] === '1'])));
  const [abstractEdited, setAbstractEdited] = useState(() => {
    const stored = init.answers['C-abstract'];
    return typeof stored === 'string' && stored.trim() !== assembleAbstract(init.answers, locale).trim();
  });
  const head = useRef<HTMLHeadingElement>(null);
  const bannerBox = useRef<HTMLDivElement>(null);
  const [bannerFocus, setBannerFocus] = useState(0); // bumped with setBanner when the message must be brought into view
  const first = useRef(true);

  const branch = (answers['D6'] as Branch | undefined) ?? null;
  const transmission = asksTransmission(answers['P2'], init.refs); // the same rule as the server: the event she chose asks for it
  const flow = flowFor(branch, transmission);
  const screen = SCREENS[screenId];
  const idx = Math.max(0, flow.indexOf(screenId));
  const total = totalSteps(branch, transmission);
  const questions = useMemo(() => visibleQuestions(screen, answers), [screen, answers]);

  // a refresh on the code step shows it again
  useEffect(() => {
    try {
      const p = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null;
      if (p && typeof p.email === 'string' && typeof p.at === 'number' && Date.now() - p.at < PENDING_MAX_MS) {
        setAnswers((a) => ({ ...a, ...p.values }));
        setAwaitingCode(p);
      } else sessionStorage.removeItem(PENDING_KEY);
    } catch { /* storage unavailable: she types the profile again */ }
  }, []);

  // after React has committed the banner (a timer can run before it exists): scroll to it and give it focus
  useEffect(() => { if (bannerFocus) bannerBox.current?.focus(); }, [bannerFocus]);

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.scrollTo({ top: 0 });
    head.current?.focus();
  }, [screenId]);

  const set = (code: string, v: Answer) => {
    setAnswers((a) => ({ ...a, [code]: v }));
    if (code === 'P4') setTypo(null);
    if (errors[code]) setErrors((e) => { const n = { ...e }; delete n[code]; return n; });
  };

  function enter(next: string, a: Answers) {
    if (next === 'c2' && !abstractEdited) a = { ...a, 'C-abstract': assembleAbstract(a, locale) };
    setAnswers(a);
    setScreenId(next);
  }

  async function submit(startNew = false, keepEmail?: string) {
    setBusy(true);
    setBanner(null);
    const values: Answers = {};
    for (const q of questions) if (answers[q.code] !== undefined) values[q.code] = answers[q.code];
    if (screen.kind === 'review') for (const s of SELF_CHECKS) values[`chk_${s.code}`] = checks[s.code] ? '1' : '';
    try {
      const r = await fetch('/api/diag/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ screen: screenId, values, startNew, ...(keepEmail ? { keepEmail } : {}) }) });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        if (j.fatal === 'already_completed') { router.replace('/plan'); return; }
        if (j.fatal === 'closed') { router.refresh(); return; } // the page now shows that applications are closed
        if (j.fatal === 'code_needed') {
          const p: Pending = { email: String(values['P4'] ?? ''), values, at: Date.now() };
          try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch { /* no storage: the code step still works until a refresh */ }
          setAwaitingCode(p);
          setBusy(false);
          window.scrollTo({ top: 0 });
          return;
        }
        setErrors(j.errors ?? {});
        setTypo(j.errors?.P4 === 'email_typo' ? { suggestion: j.suggestion, keepable: j.keepable === true } : null);
        const fieldErrors = j.errors && Object.keys(j.errors).length > 0;
        // A failed save is not always the candidate's fault: say what really happened.
        setBanner(fieldErrors ? d.fixErrors : j.fatal === 'no_session' || j.fatal === 'wrong_branch' ? d.fatal.lost : j.fatal === 'rate_limited' ? d.fatal.busy : j.fatal === 'email_rate_limited' ? d.fatal.emailBusy : j.fatal === 'signup_refused' ? d.fatal.refused : d.fatal.other);
        const firstErr = Object.keys(j.errors ?? {})[0];
        // field errors focus the first field; any other failure brings its message into view (the button is at the bottom of a long screen)
        if (firstErr) requestAnimationFrame(() => document.getElementById(`q-${firstErr}`)?.focus());
        else setBannerFocus((n) => n + 1);
        setBusy(false);
        return;
      }
      setErrors({});
      if (j.completed) { router.replace('/plan?done=1'); return; }
      const a = { ...answers };
      if (screen.kind === 'review') for (const s of SELF_CHECKS) a[`chk_${s.code}`] = checks[s.code] ? '1' : '0';
      enter(j.next, a);
    } catch {
      setBanner(d.networkError);
      setBannerFocus((n) => n + 1);
    }
    setBusy(false);
  }

  function forgetPending() {
    try { sessionStorage.removeItem(PENDING_KEY); } catch { /* nothing to clear */ }
  }
  // the code is right: her dossier exists (or was opened, or her email changed) and this browser has its session; the page loads it
  function codeDone() {
    forgetPending();
    window.location.assign('/interet');
  }
  async function resendCode(): Promise<'ok' | 'limited' | 'error'> {
    if (!awaitingCode) return 'error';
    const r = await fetch('/api/diag/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ screen: 'profile', values: awaitingCode.values, keepEmail: awaitingCode.email.trim() }) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    return j?.fatal === 'code_needed' ? 'ok' : r?.status === 429 ? 'limited' : 'error';
  }
  async function chooseOpen() {
    if (!choice || !awaitingCode) return;
    setChoiceBusy(true); setChoiceMsg(null);
    const r = await fetch('/api/acces/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: awaitingCode.email, code: choice.code }) }).catch(() => null);
    const j = (await r?.json().catch(() => null)) as { ok?: boolean; next?: string; others?: number } | null;
    if (r?.ok && j?.ok && j.next) { forgetPending(); window.location.assign(j.others ? '/acces/dossier' : j.next); return; }
    setChoiceBusy(false); setChoiceMsg(t(locale).access.chooseFailed);
  }
  async function chooseNew() {
    if (!choice || !awaitingCode) return;
    setChoiceBusy(true); setChoiceMsg(null);
    const r = await fetch('/api/diag/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: awaitingCode.email, code: choice.code, startNew: true }) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    if (r?.ok && j?.ok) { codeDone(); return; }
    setChoiceBusy(false); setChoiceMsg(t(locale).access.chooseFailed);
  }

  function back() {
    if (idx > 0) { setErrors({}); setBanner(null); setScreenId(flow[idx - 1]); }
  }

  // the last screen of the branch sends the form
  const isLast = branch !== null && idx === flow.length - 1;
  const pct = Math.round(((idx + 1) / total) * 100);

  return (
    <div className="form-shell">
      <div className="container form-container">
        {idx === 0 && !awaitingCode && <p className="label-s"><Link href="/acces">{t(locale).access.link}</Link></p>}
        <div className="progress" role="group" aria-label={d.screenOf(idx + 1, total)}>
          <p className="label-s muted">{d.screenOf(idx + 1, total)}</p>
          <div className="progress-bar" role="progressbar" aria-label={d.screenOf(idx + 1, total)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={d.screenOf(idx + 1, total)}><div style={{ width: `${pct}%` }} /></div>
        </div>

        {awaitingCode && choice ? (
          <section className="form-card stack" aria-labelledby="choice-title">
            <h1 id="choice-title" className="form-title">{d.code.chooseTitle}</h1>
            <p>{d.code.chooseIntro}</p>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <button type="button" className="btn" aria-disabled={choiceBusy || undefined} onClick={() => { if (!choiceBusy) chooseOpen(); }}>{d.code.openSpace}</button>
              <button type="button" className="btn btn-ghost" aria-disabled={choiceBusy || undefined} onClick={() => { if (!choiceBusy) chooseNew(); }}>{t(locale).access.startNew}</button>
            </div>
            {choiceMsg && <p role="alert">{choiceMsg}</p>}
          </section>
        ) : awaitingCode ? (
          <section className="form-card stack" aria-labelledby="code-title">
            <h1 id="code-title" className="form-title" ref={head} tabIndex={-1}>{d.code.title}</h1>
            <p>{(init.candidate ? d.code.introChange : d.code.intro)(awaitingCode.email)}</p>
            <ResumeCode email={awaitingCode.email} d={{ ...t(locale).access, codeSubmit: d.code.confirm, codeFatal: d.fatal.other, codeClosed: t(locale).closed.title }} form={{ resend: resendCode, onDone: codeDone, onChoose: (code) => setChoice({ code }) }} />
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-ghost" onClick={() => { forgetPending(); setAwaitingCode(null); }}>{d.code.wrongAddress}</button>
            </div>
          </section>
        ) : (
        <form className="form-card" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
          <header className="form-head">
            <p className="form-block">{screen.block[locale]}</p>
            <h1 className="form-title" ref={head} tabIndex={-1}>{screen.title[locale]}</h1>
            {screen.intro && <p className="form-intro">{screen.intro[locale]}</p>}
            {screenId === 'profile' && (
              // a new tab: what she has typed on this screen is not saved yet
              <p className="form-intro">{t(locale).privacy.formNote} <a href="/confidentialite" target="_blank" rel="noopener">{t(locale).privacy.formLink}</a></p>
            )}
          </header>

          {banner && <div className="banner" role="alert" ref={bannerBox} tabIndex={-1}>{banner}</div>}

          {questions.map((q) => (
            screen.kind === 'draft' ? (
              <DraftField key={q.code} q={q} locale={locale} value={String(answers[q.code] ?? '')} error={errors[q.code]}
                onChange={(v) => { set(q.code, v); setAbstractEdited(v.trim() !== assembleAbstract(answers, locale).trim()); }}
                onReset={() => { setAbstractEdited(false); set(q.code, assembleAbstract(answers, locale)); }} />
            ) : (
              <Fragment key={q.code}>
                <Field q={q} locale={locale} refs={init.refs} value={answers[q.code]} error={errors[q.code]} onChange={(v) => set(q.code, v)} />
                {q.code === 'P4' && errors.P4 === 'email_typo' && typo && (
                  <div className="form-actions" style={{ marginTop: 8 }}>
                    {typo.suggestion && (
                      <button type="button" className="btn" disabled={busy}
                        onClick={() => set('P4', String(answers.P4 ?? '').replace(/@[^@]*$/, `@${typo.suggestion}`))}>{d.typo.use(typo.suggestion)}</button>
                    )}
                    {typo.keepable && (
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => submit(false, String(answers.P4 ?? '').trim())}>{d.typo.keep}</button>
                    )}
                  </div>
                )}
              </Fragment>
            )
          ))}

          {screen.kind === 'review' && <ReviewGrid locale={locale} title={String(answers['D1-a'] ?? '')} abstract={String(answers['D1-b'] ?? '')} checks={checks} setChecks={setChecks} />}

          <div className="form-actions">
            {idx > 0 ? <button type="button" className="btn btn-ghost" onClick={back} disabled={busy}>{d.back}</button> : <span />}
            <div className="grow">
              <button type="submit" className="btn" disabled={busy}>{busy ? d.saving : isLast ? d.finish : d.next}</button>
            </div>
          </div>
          <p className="small form-note">{d.saved}</p>
        </form>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
function Field({ q, locale, refs, value, error, onChange }: {
  q: Question; locale: Locale; refs: Refs; value: Answer | undefined; error?: string; onChange: (v: Answer) => void;
}) {
  const d = t(locale).wiz;
  const id = `q-${q.code}`;
  const errId = `${id}-err`;
  const opts = resolveOptions(q, refs);
  const label = (
    <>
      {q.label[locale]}
      {!q.required && <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}> · {d.optional}</span>}
    </>
  );
  const helpId = `${id}-help`;
  const describedBy = [(q.help || (q.type === 'multi' && q.max)) && helpId, error && errId].filter(Boolean).join(' ') || undefined;
  const help = (q.help || (q.type === 'multi' && q.max)) && (
    <p className="help" id={helpId}>{q.help?.[locale] ?? ''}{q.type === 'multi' && q.max ? ` ${d.pickUpTo(q.max)}` : ''}</p>
  );
  const err = error && <p className="err" id={errId} role="alert">{d.errors[error] ?? error}</p>;

  if (q.type === 'single' || q.type === 'multi' || q.type === 'scale') {
    const selected = q.type === 'multi' ? ((value as string[] | undefined) ?? []) : value === undefined ? [] : [String(value)];
    const items = q.type === 'scale' ? [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })) : opts.map((o) => ({ value: o.value, label: o.label[locale] }));
    const short = q.type !== 'scale' && items.length >= 4 && items.every((o) => o.label.length <= 22);
    return (
      <fieldset className="q" aria-describedby={describedBy}>
        <legend>{label}</legend>
        {help}
        <div className={q.type === 'scale' ? 'scale' : `opts${short ? ' cols' : ''}`}>
          {items.map((o, i) => {
            const checked = selected.includes(o.value);
            const atMax = q.type === 'multi' && !!q.max && selected.length >= q.max && !checked;
            return (
              <label className={q.type === 'scale' ? 'scale-opt' : 'opt'} key={o.value}>
                <input
                  id={i === 0 ? id : undefined}
                  type={q.type === 'multi' ? 'checkbox' : 'radio'}
                  name={q.code}
                  value={o.value}
                  checked={checked}
                  disabled={atMax}
                  onChange={() => {
                    if (q.type === 'multi') onChange(checked ? selected.filter((x) => x !== o.value) : [...selected, o.value]);
                    else onChange(q.type === 'scale' ? Number(o.value) : o.value);
                  }}
                />
                <span>{o.label}</span>
              </label>
            );
          })}
        </div>
        {q.type === 'scale' && q.scaleLabels && (
          <div className="scale-legend"><span>{q.scaleLabels[0][locale]}</span><span>{q.scaleLabels[1][locale]}</span></div>
        )}
        {err}
      </fieldset>
    );
  }

  const common = {
    id, name: q.code, value: String(value ?? ''), 'aria-invalid': !!error, 'aria-describedby': describedBy,
    placeholder: q.placeholder?.[locale], maxLength: q.maxLength,
  };
  return (
    <div className="q">
      <label className="q-label" htmlFor={id}>{label}</label>
      {help}
      {q.type === 'longtext' ? (
        <textarea className="textarea" {...common} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          className="input" {...common}
          type={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : 'text'}
          inputMode={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : undefined}
          autoComplete={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : q.code === 'P1' ? 'name' : 'off'}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {err}
    </div>
  );
}

function DraftField({ q, locale, value, error, onChange, onReset }: {
  q: Question; locale: Locale; value: string; error?: string; onChange: (v: string) => void; onReset: () => void;
}) {
  const d = t(locale).wiz;
  const words = wordCount(value);
  return (
    <div className="q">
      <label className="q-label" htmlFor={`q-${q.code}`}>{q.label[locale]}</label>
      <textarea id={`q-${q.code}`} className="textarea" style={{ minHeight: 280 }} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} aria-describedby={`q-${q.code}-count${error ? ` q-${q.code}-err` : ''}`} />
      <div className="counter" id={`q-${q.code}-count`}>
        <span className={words >= 80 ? 'good' : ''}>{d.words(words)} · {d.wordsTarget}</span>
        <button type="button" className="link-btn" onClick={onReset}>{d.resetDraft}</button>
      </div>
      {error && <p className="err" id={`q-${q.code}-err`} role="alert">{d.errors[error]}</p>}
    </div>
  );
}

function ReviewGrid({ locale, title, abstract, checks, setChecks }: {
  locale: Locale; title: string; abstract: string; checks: Record<string, boolean>; setChecks: (c: Record<string, boolean>) => void;
}) {
  const d = t(locale).wiz.review;
  const auto = autoChecks(title, abstract);
  const msg = (c: (typeof auto)[number]) =>
    c.code === 'title' ? d.title(c.words ?? 0) : c.code === 'length' ? d.length(c.words ?? 0) : c.code === 'audience' ? d.audience(c.keyword) : d.benefit(c.keyword);
  return (
    <div className="stack">
      <div>
        <p className="label-s" style={{ marginBottom: 10 }}>{d.auto}</p>
        <ul className="checklist">
          {auto.map((c) => (
            <li key={c.code}>
              <span className={`pill ${c.ok ? 'ok' : 'bad'}`}>{c.ok ? d.ok : d.toFix}</span>
              <div><strong>{d.names[c.code]}</strong><div className="small">{msg(c)}</div></div>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="label-s" style={{ marginBottom: 10 }}>{d.self}</p>
        <ul className="checklist">
          {SELF_CHECKS.map((s) => (
            <li key={s.code}>
              <input type="checkbox" id={`chk-${s.code}`} checked={!!checks[s.code]} onChange={(e) => setChecks({ ...checks, [s.code]: e.target.checked })} style={{ width: 22, height: 22, accentColor: 'var(--amber)', marginTop: 2 }} />
              <label htmlFor={`chk-${s.code}`}><strong>{s.label[locale]}</strong><div className="small">{s.rule[locale]}</div></label>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
