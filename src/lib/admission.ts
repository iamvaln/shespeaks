// Who may still start or go on with the form (the last day to send an interest, the events on offer).
import { getSetting } from './db.ts';
import { findEvent, getFormRefs, listEvents, type Candidate, type EventRow } from './data.ts';
import { admissionOpen, lastFormDay } from './calendar.ts';
import { isoOrNull, todayIso } from './dates.ts';

/**
 * Whether this person may still start or go on with the form: before the last day to send an interest (or admitted by the team),
 * and, to start one, with an event on offer. A form already started closes with her event: a week before its call for speakers closes
 * (she could no longer prepare and submit in time), and at the latest once the event is over. When her event has no date to go by
 * (« Autre », dates to confirm), it closes when no event is on offer any more. `closedOn` is the last day when it is a date that closed it.
 * A finished form is not judged here: its owner goes on with her coach whatever the day (see mayEditDossier).
 */
export type Admission = { open: true } | { open: false; closedOn: string | null };
type Dossier = Pick<Candidate, 'admitted_late_at' | 'city' | 'city_other'>;

/** What the rule needs besides the dossier, read once to judge many. */
export type AdmissionContext = { today: string; interestDeadline: string; events: EventRow[]; anyOffered: boolean };
export async function admissionContext(today = todayIso()): Promise<AdmissionContext> {
  return { today, interestDeadline: await getSetting('interest_deadline'), events: await listEvents(), anyOffered: (await getFormRefs(today)).events.length > 0 };
}

export function admissionFor(c: Dossier | null | undefined, { today, interestDeadline, events, anyOffered }: AdmissionContext): Admission {
  if (c?.admitted_late_at) return { open: true };
  if (!admissionOpen({ today, interestDeadline })) return { open: false, closedOn: isoOrNull(interestDeadline) };
  if (!c) return anyOffered ? { open: true } : { open: false, closedOn: null };
  if (c.city) {
    const ev = findEvent(c, events);
    const last = ev ? lastFormDay(ev) : null;
    if (last ? today > last : !anyOffered) return { open: false, closedOn: last };
  }
  return { open: true };
}

export const admission = async (c: Dossier | null | undefined, today = todayIso()): Promise<Admission> => admissionFor(c, await admissionContext(today));

/** Whether she may still add to her dossier (photos, consent): always once her form is sent, else while it is open to her. */
export const mayEditDossier = async (c: Dossier & Pick<Candidate, 'completed_at'>): Promise<boolean> => !!c.completed_at || (await admission(c)).open;
