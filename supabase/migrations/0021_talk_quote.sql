-- The home page shows a short quote from each speaker's testimonial (one or two sentences, copied from it by the coach), not the whole
-- testimonial: a talk without a quote stays in Talks and on its page, off the home page. Additive only.
alter table talks add column if not exists quote_fr text;
alter table talks add column if not exists quote_en text;
