// The speakers' voices on the home page: a short quote from the testimonial of the talks put there, with her portrait, each card
// leading to her talk page (where the whole testimonial is). A slider: three cards in view on a wide screen, the others one swipe away.
import Link from 'next/link';
import type { PublicTalk } from '@/lib/talks';
import type { Locale } from '@/lib/questions';
import { t } from '@/lib/i18n';
import { Icon } from './LandingIcons';
import { VoicesSlider } from './VoicesSlider';

export function Voices({ talks, locale }: { talks: PublicTalk[]; locale: Locale }) {
  if (!talks.length) return null;
  const d = t(locale).home.voices;
  return (
    <section className="lp-section lp-voices" aria-labelledby="h-voices">
      <div className="lp-wrap">
        <div className="lp-head">
          <div>
            <p className="lp-eyebrow">{d.eyebrow}</p>
            <h2 id="h-voices" className="lp-h2">{d.title}</h2>
          </div>
          <Link className="lp-link" href="/talks">{d.all} <Icon name="arrow" size={16} /></Link>
        </div>
        <VoicesSlider prev={d.prev} next={d.next}>
          {talks.map((x) => (
            <li key={x.id} className="lp-voice">
              <Link href={`/talks/${x.slug}`} className="lp-voice-link">
                <blockquote><p lang={x.lang.quote ?? undefined}>{x.quote}</p></blockquote>
                <div className="lp-voice-who">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {x.portraitId ? <img src={`/api/talk-photos/${x.portraitId}`} alt="" width={80} height={80} loading="lazy" decoding="async" /> : <span className="lp-voice-ph" aria-hidden="true" />}
                  <span><strong>{x.name}</strong><span lang={x.lang.title ?? undefined}>{x.title}</span><span className="lp-voice-ev">{x.event.name}</span></span>
                </div>
              </Link>
            </li>
          ))}
        </VoicesSlider>
      </div>
    </section>
  );
}
