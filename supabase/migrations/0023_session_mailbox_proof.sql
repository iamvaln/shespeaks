-- A session proves the mailbox only when it was opened by a correct login code (or switched from such a session).
-- A dossier made through the form without a code holds an unproven session: it must not list or open the mailbox's other dossiers.
alter table sessions add column if not exists mailbox_proven boolean not null default false;
