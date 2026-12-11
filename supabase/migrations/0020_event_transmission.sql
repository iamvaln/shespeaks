-- Per-event switch: the interest form adds a « Transmission » screen (what the candidate already shares, and in what setting) for the
-- candidates of an event that asks for it (IWD 2027, « Lift as you Climb »). Off for every existing event and by default.
alter table devfest_events add column if not exists ask_transmission integer not null default 0;
