-- Who has which role (admin, coach; cumulative). Roles and their permissions are fixed in code (src/lib/permissions.ts); only the
-- assignment lives here. granted_by is null for this backfill and for the first start. Nobody loses a right they have today:
-- every member gets coach, every active member admin too; an admin then takes away what is too much.
create table if not exists team_roles (
  coach_id integer not null references coaches(id) on delete cascade,
  role text not null check (role in ('admin', 'coach')),
  granted_at timestamp not null default (now() at time zone 'utc'),
  granted_by integer references coaches(id) on delete set null,
  primary key (coach_id, role)
);
insert into team_roles (coach_id, role) select id, 'coach' from coaches on conflict do nothing;
insert into team_roles (coach_id, role) select id, 'admin' from coaches where active = 1 on conflict do nothing;
alter table team_roles enable row level security;
