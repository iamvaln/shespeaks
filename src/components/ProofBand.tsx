// The programme's figures on the home page (night band, validated on a mockup). Props only: the page loads the figures and gives null when
// there is nothing to show (nobody on stage yet, or the database failing).
import type { Figures } from '@/lib/proof';
import type { Locale } from '@/lib/questions';
import { t } from '@/lib/i18n';

export function ProofBand({ figures, locale }: { figures: Figures | null; locale: Locale }) {
  if (!figures) return null;
  const d = t(locale).home.proof;
  const n = figures.events.length;
  // the events are a count, not a list of names: it reads the same at 2 and at 20, and never as a DevFest programme (they are on /talks)
  const stats: [number, string, string][] = [
    ...d.figures.map(([what, how], i): [number, string, string] => [[figures.applicants, figures.sent, figures.selected, figures.onStage][i], what, how]),
    ...(n > 0 ? [[n, d.eventsFigure.what(n), d.eventsFigure.how] as [number, string, string]] : []),
  ];
  return (
    <section className="lp-section lp-proof" data-theme="nuit" aria-labelledby="h-proof">
      <div className="lp-wrap lp-proof-inner">
        <div>
          <p className="lp-eyebrow lp-eyebrow-night">{d.eyebrow}</p>
          <h2 id="h-proof" className="lp-h2">{d.title(figures.onStage)}</h2>
        </div>
        <ul className="lp-proof-stats">
          {stats.map(([value, what, how]) => (
            <li key={how}><span className="lp-proof-num">{value}</span><span className="lp-proof-what">{what}</span><span className="lp-proof-how">{how}</span></li>
          ))}
        </ul>
      </div>
    </section>
  );
}
