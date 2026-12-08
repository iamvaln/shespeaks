// The programme's figures on the home page (night band, validated on a mockup). Props only: the page loads the figures and gives null when
// there is nothing to show (nobody on stage yet, or the database failing).
import type { Figures } from '@/lib/proof';
import type { Locale } from '@/lib/questions';
import { t } from '@/lib/i18n';

export function ProofBand({ figures, locale }: { figures: Figures | null; locale: Locale }) {
  if (!figures) return null;
  const d = t(locale).home.proof;
  const values = [figures.applicants, figures.sent, figures.selected, figures.onStage];
  return (
    <section className="lp-section lp-proof" data-theme="nuit" aria-labelledby="h-proof">
      <div className="lp-wrap lp-proof-inner">
        <div>
          <p className="lp-eyebrow lp-eyebrow-night">{d.eyebrow}</p>
          <h2 id="h-proof" className="lp-h2">{d.title(figures.onStage)}</h2>
        </div>
        <ul className="lp-proof-stats">
          {d.figures.map(([what, how], i) => (
            <li key={what}><span className="lp-proof-num">{values[i]}</span><span className="lp-proof-what">{what}</span><span className="lp-proof-how">{how}</span></li>
          ))}
        </ul>
        {figures.events.length > 0 && (
          <p className="lp-proof-events"><span>{d.events(figures.events.length)}</span>{figures.events.map((e) => <span key={e.id} className="lp-proof-chip">{e.name}</span>)}</p>
        )}
      </div>
    </section>
  );
}
