// Where a candidate stands in the interest form (« écran 4 sur 7 »), for the coach's lists and the reminder emails. Pure: no database.
import { SCREENS, flowFor, resumeScreen, type Branch } from './questions.ts';

/** Whether the event she chose asks the transmission questions, from the event rows (devfest_events.ask_transmission). */
export function transmissionFor(c: { city: string | null }, events: { city: string; ask_transmission?: number | null }[]): boolean {
  return !!c.city && events.some((e) => e.city === c.city && e.ask_transmission === 1);
}

export function screenProgress(c: { branch: Branch | null; current_screen: string }, transmission = false) {
  const flow = flowFor(c.branch, transmission);
  const current = resumeScreen(c.branch, c.current_screen, transmission);
  const idx = Math.max(0, flow.indexOf(current));
  return { done: idx + 1, total: (c.branch ? flow.length : 5 + (transmission ? 1 : 0)) + 1, label: SCREENS[current]?.title.fr ?? current };
}

/** The title of the screen she resumes on (the WhatsApp nudge says where she stopped), in her language: « Transmission » only when her event asks it. */
export function screenLabelFor(c: { branch: Branch | null; current_screen: string; locale: 'fr' | 'en' }, transmission = false): string {
  const current = resumeScreen(c.branch, c.current_screen, transmission);
  return SCREENS[current]?.title[c.locale] ?? current;
}
