-- The home page shows a short quote from a speaker's testimonial (one or two sentences, copied from it by the coach), not the whole
-- testimonial, for at most three talks the coach chooses (`on_home`, checked in the code). The quote is also at the top of her talk page.
-- Additive only.
alter table talks add column if not exists quote_fr text;
alter table talks add column if not exists quote_en text;
alter table talks add column if not exists on_home integer not null default 0;
