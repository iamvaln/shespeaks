-- What the dossier keeps of Vigie's accepted verdict (never 'block': a blocked check is not saved). A 'review' stays in the team's
-- list until a coach clears it (vigie_cleared_*); a new result resets the clearance.
alter table candidates add column if not exists vigie_check_id text;
alter table candidates add column if not exists vigie_verdict text check (vigie_verdict in ('allow', 'review'));
alter table candidates add column if not exists vigie_reasons jsonb;
alter table candidates add column if not exists vigie_checked_at timestamp;
alter table candidates add column if not exists vigie_cleared_at timestamp;
alter table candidates add column if not exists vigie_cleared_by integer references coaches(id) on delete set null;
