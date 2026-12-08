-- Talks given by the speakers, shown on the public site (home testimonials, /talks, a page per talk). A talk is one speaker at one event of
-- the calendar: what the coach fills in « Sur le site » (public name, bilingual tagline, summary and testimonial) and its stage photos, with
-- one portrait kept out of the gallery. Nothing is public unless `published` is set, the speaker is at « Jour J » and the event exists
-- (decided in the code). Candidacy photos (table photos) stay private. Additive only.
create table if not exists talks (
  id integer generated always as identity primary key,
  candidate_id integer not null references candidates(id) on delete cascade,
  event_id integer not null references devfest_events(id) on delete cascade,
  published integer not null default 0,
  published_at timestamp,
  public_name text,
  tagline_fr text, tagline_en text,
  summary_fr text, summary_en text,
  testimonial_fr text, testimonial_en text,
  created_at timestamp not null default (now() at time zone 'utc'),
  updated_at timestamp not null default (now() at time zone 'utc'),
  unique (candidate_id, event_id)
);

create table if not exists talk_photos (
  id integer generated always as identity primary key,
  talk_id integer not null references talks(id) on delete cascade,
  filename text not null,           -- object path under talks/<talk id>/ in the uploads storage
  mime text not null, size integer not null,
  width integer, height integer,
  position integer not null default 0,
  is_portrait integer not null default 0,
  created_at timestamp not null default (now() at time zone 'utc')
);
create index if not exists idx_talk_photos_talk on talk_photos(talk_id);
create unique index if not exists uq_talk_photos_portrait on talk_photos(talk_id) where is_portrait = 1; -- one portrait per talk, even with two uploads at once

alter table talks enable row level security;
alter table talk_photos enable row level security;
