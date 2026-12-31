-- She no longer wants the reminders and the news by email (the link at the bottom of those emails, or noted by the team on her fiche).
-- Null: she receives them. The emails her journey needs (codes, confirmation, exchanges with the team) do not look at it. Additive only.
alter table candidates add column if not exists emails_off_at timestamp;
