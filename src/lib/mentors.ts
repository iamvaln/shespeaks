// The « marraine » answer (T5: after her talk, would she support a future candidate in turn?) and the admin list's filter on it.
export type Mentor = 'oui' | 'peut-etre' | 'non';
const MENTORS: readonly Mentor[] = ['oui', 'peut-etre', 'non'];

/** The filter's choices, in the order the drop-down shows them. */
export const MENTOR_FILTERS = [['', 'Toutes les réponses'], ['oui', 'Marraines : oui'], ['ouvertes', 'Marraines : oui ou peut-être']] as const;

/** The stored answer (JSON text in answers.value), or null: none, unreadable or unknown (a dossier from before the question). */
export function mentorOf(stored: string | null | undefined): Mentor | null {
  if (!stored) return null;
  try {
    const v = JSON.parse(stored);
    return MENTORS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

/** Whether a row stays under the filter. An unknown filter is ignored, like the list's other filters. */
export function matchesMentor(mentor: Mentor | null, filter: string): boolean {
  if (filter === 'oui') return mentor === 'oui';
  if (filter === 'ouvertes') return mentor === 'oui' || mentor === 'peut-etre';
  return true;
}
