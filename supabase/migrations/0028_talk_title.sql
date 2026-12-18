-- A talk's title on the public site, written on the talk in either language. Empty: the subject title, in the language of her talk.
alter table talks add column if not exists title_fr text;
alter table talks add column if not exists title_en text;
