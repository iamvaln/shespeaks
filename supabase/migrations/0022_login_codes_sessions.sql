-- Email + code login for everyone (spec 2026-12-12 « connexion par code »): server-side sessions (only the hash of the key is stored),
-- the one-time codes sent by email (only an HMAC of the code), the coaches' block/allow rules on email domains, and the date an
-- address was proven to be read by its owner. Additive only: the old token and password columns stay until the last task.
create table if not exists sessions (
  id integer generated always as identity primary key,
  token_hash text not null unique,        -- sha256 of the cookie's key, never the key itself
  subject text not null check (subject in ('candidate', 'coach')),
  candidate_id integer references candidates(id) on delete cascade,
  coach_id integer references coaches(id) on delete cascade,
  created_at timestamp not null default (now() at time zone 'utc'),
  last_seen_at timestamp not null default (now() at time zone 'utc'),
  expires_at timestamp not null,
  revoked_at timestamp,
  check (
    (subject = 'candidate' and candidate_id is not null and coach_id is null)
    or (subject = 'coach' and coach_id is not null and candidate_id is null)
  )
);
create index if not exists idx_sessions_candidate on sessions (candidate_id);
create index if not exists idx_sessions_coach on sessions (coach_id);
alter table sessions enable row level security;

create table if not exists login_codes (
  id integer generated always as identity primary key,
  purpose text not null check (purpose in ('candidate', 'coach')),
  mailbox text not null,                  -- the normalised address the code was sent to
  code_hash text not null,                -- HMAC of the 6 digits, never the digits
  payload jsonb,                          -- what to create once the code is proven (a new dossier)
  expires_at timestamp not null,
  attempts integer not null default 0,
  used_at timestamp,
  created_at timestamp not null default (now() at time zone 'utc')
);
create index if not exists idx_login_codes_mailbox on login_codes (purpose, mailbox);
alter table login_codes enable row level security;

create table if not exists email_domain_rules (
  id integer generated always as identity primary key,
  domain text not null unique,
  kind text not null check (kind in ('block', 'allow')),
  reason text,
  created_by integer references coaches(id) on delete set null,
  created_at timestamp not null default (now() at time zone 'utc')
);
alter table email_domain_rules enable row level security;

alter table candidates add column if not exists email_verified_at timestamp;
alter table coaches add column if not exists email_verified_at timestamp;

-- Candidates who already answered a proposal or wrote to the coach have shown they read this mailbox: the earliest of those moments.
-- backfill:begin
update candidates c
set email_verified_at = v.at
from (
  select candidate_id, min(at) as at
  from (
    select candidate_id, answered_at as at from proposals where answered_at is not null
    union all
    select candidate_id, created_at as at from messages where author = 'candidate'
  ) e
  group by candidate_id
) v
where v.candidate_id = c.id and c.email_verified_at is null;
-- backfill:end
