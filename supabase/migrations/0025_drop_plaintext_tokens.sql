-- Nothing reads a plaintext access key any more: candidates and coaches sign in with their email and a one-time code (login_codes),
-- and a server session (sessions) carries the rest. The old keys and the tables of the previous systems go.
-- Destructive: take a backup before running this in production. Safe to re-run.
drop table if exists login_tokens;
drop table if exists resume_codes;
alter table candidates drop column if exists token;
