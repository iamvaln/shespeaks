-- New dossiers are created without a plaintext access key (sign-in is by email and a one-time code). Additive: the previous release,
-- which still writes a key, and the new one, which writes none, both run on this schema. The column itself goes in 0025, a later release.
alter table candidates alter column token drop not null;
