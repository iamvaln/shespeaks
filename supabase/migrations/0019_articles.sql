-- Articles on the public site (/articles, a page per article, the « À lire » card on the home page). Written by a coach in one language
-- (source_lang), the other one proposed by AI and saved only by her; translation_basis remembers the source text the other language was
-- last saved against, so the admin can say when it may be out of date. Images belong to their article, numbered in it (the body places
-- them with [image N]), with at most one cover. Nothing is public unless `published` is set (decided in the code). Additive only.
create table if not exists articles (
  id integer generated always as identity primary key,
  source_lang text not null check (source_lang in ('fr', 'en')),
  published integer not null default 0,
  published_at timestamp,
  title_fr text, title_en text,
  lead_fr text, lead_en text,
  body_fr text, body_en text,
  translation_basis text,
  next_photo_num integer not null default 1, -- the number the next image takes: a counter, so a deleted number (even the last) never comes back
  created_at timestamp not null default (now() at time zone 'utc'),
  updated_at timestamp not null default (now() at time zone 'utc')
);

create table if not exists article_photos (
  id integer generated always as identity primary key,
  article_id integer not null references articles(id) on delete cascade,
  num integer not null,              -- « image N » in the body; never reused after a deletion
  filename text not null,            -- object path under articles/<article id>/ in the uploads storage
  mime text not null, size integer not null,
  width integer, height integer,
  is_cover integer not null default 0,
  caption_fr text, caption_en text,
  created_at timestamp not null default (now() at time zone 'utc'),
  unique (article_id, num)
);
create unique index if not exists uq_article_photos_cover on article_photos(article_id) where is_cover = 1;

alter table articles enable row level security;
alter table article_photos enable row level security;
