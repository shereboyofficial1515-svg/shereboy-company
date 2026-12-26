-- =========================================================
-- Identity verification: company ID cards, verification requests,
-- their results, internal notes and an append-only audit log.
--
-- Safe to run more than once. Adds new tables only; no existing table is changed.
-- Take a backup first (Supabase Dashboard > Database > Backups), then run this in
-- the SQL Editor. Until it is run, /verify says the service isn't open yet and the
-- dashboard asks for this update.
--
-- Passport photographs are kept in the PRIVATE storage bucket (SUPABASE_PRIVATE_BUCKET),
-- never in the public one.
-- =========================================================

create table if not exists company_id_cards (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null,
  full_name text not null,
  job_title text not null,
  department text not null,
  issue_date date not null,
  expiry_date date not null,
  -- "Expired" is not stored: it follows from expiry_date, so it can never be out of date
  status text not null default 'active' check (status in ('active', 'suspended', 'revoked')),
  status_reason text,
  status_changed_at timestamptz,
  photo_path text,
  photo_mime text,
  -- The QR token is random. Lookups use its SHA-256 hash. The encrypted copy lets the
  -- server draw the same QR code again; its key is only in the server's environment.
  token_hash text not null,
  token_encrypted text not null,
  token_issued_at timestamptz not null default now(),
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_id_cards_dates check (expiry_date > issue_date),
  constraint company_id_cards_staff_id_format check (staff_id ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$')
);
create unique index if not exists company_id_cards_staff_id_key on company_id_cards (staff_id);
create unique index if not exists company_id_cards_token_hash_key on company_id_cards (token_hash);
create index if not exists company_id_cards_status_idx on company_id_cards (status, expiry_date);
create index if not exists company_id_cards_created_idx on company_id_cards (created_at desc);

create table if not exists verification_requests (
  id uuid primary key default gen_random_uuid(),
  reference text not null,
  -- Empty when the scanned code or typed number matches no card. The visitor is not told.
  card_id uuid references company_id_cards (id) on delete restrict,
  lookup_method text not null check (lookup_method in ('qr', 'manual')),
  submitted_staff_id text,
  requester_name text not null,
  requester_email text not null,
  requester_organization text,
  relationship text not null,
  reason text not null check (reason in ('employment', 'business', 'partnership', 'professional', 'security', 'general', 'other')),
  reason_other text,
  purpose text not null,
  consent_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'under_review', 'approved', 'rejected', 'completed')),
  suspected_spam boolean not null default false,
  submitter_hash text,
  duplicate_hash text not null,
  confirmation_status text not null default 'pending'
    check (confirmation_status in ('pending', 'sent', 'failed', 'not_sent')),
  confirmation_attempts integer not null default 0,
  confirmation_error text,
  reviewed_by text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint verification_requests_other_reason check (reason <> 'other' or reason_other is not null)
);
create unique index if not exists verification_requests_reference_key on verification_requests (reference);
-- One open request per person asking and card: blocks double submissions even when simultaneous
create unique index if not exists verification_requests_open_key on verification_requests (duplicate_hash)
  where status in ('pending', 'under_review');
create index if not exists verification_requests_status_idx on verification_requests (status, created_at desc);
create index if not exists verification_requests_created_idx on verification_requests (created_at desc);
create index if not exists verification_requests_card_idx on verification_requests (card_id);
create index if not exists verification_requests_email_idx on verification_requests (requester_email, created_at desc);

-- One final decision per request. The verified details are copied here, so a later
-- edit of the card never changes what was confirmed.
create table if not exists verification_results (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references verification_requests (id) on delete restrict,
  outcome text not null check (outcome in ('verified', 'not_verified')),
  rejection_reason text check (rejection_reason in ('no_match', 'not_valid', 'insufficient', 'declined')),
  verified_name text,
  verified_position text,
  verified_staff_id text,
  decided_by text not null,
  decided_at timestamptz not null default now(),
  -- Only the hash of the result link is stored
  token_hash text not null,
  token_expires_at timestamptz not null,
  email_status text not null default 'pending' check (email_status in ('pending', 'sent', 'failed')),
  email_attempts integer not null default 0,
  email_error text,
  email_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint verification_results_shape check (
    (outcome = 'verified' and verified_name is not null and verified_staff_id is not null and rejection_reason is null)
    or (outcome = 'not_verified' and verified_name is null and verified_staff_id is null and verified_position is null and rejection_reason is not null)
  )
);
create unique index if not exists verification_results_request_key on verification_results (request_id);
create unique index if not exists verification_results_token_key on verification_results (token_hash);

create table if not exists verification_notes (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references verification_requests (id) on delete cascade,
  note text not null,
  admin_username text not null,
  created_at timestamptz not null default now()
);
create index if not exists verification_notes_request_idx on verification_notes (request_id, created_at);

create table if not exists verification_audit_logs (
  id uuid primary key default gen_random_uuid(),
  card_id uuid references company_id_cards (id) on delete restrict,
  request_id uuid references verification_requests (id) on delete restrict,
  action text not null,
  actor text not null,
  details text,
  created_at timestamptz not null default now()
);
create index if not exists verification_audit_card_idx on verification_audit_logs (card_id, created_at desc);
create index if not exists verification_audit_request_idx on verification_audit_logs (request_id, created_at desc);
create index if not exists verification_audit_created_idx on verification_audit_logs (created_at desc);

-- ---------- Rules the database enforces whatever the application does ----------

-- A revoked card stays revoked
create or replace function identity_card_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'revoked' and new.status <> 'revoked' then
    raise exception 'A revoked identity card cannot be reactivated' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists company_id_cards_guard on company_id_cards;
create trigger company_id_cards_guard before update on company_id_cards
  for each row execute function identity_card_guard();

-- "Verified" can only be recorded for a card that is valid at that moment. The row lock
-- makes a suspension at the same instant wait its turn, so neither can slip past the other.
create or replace function verification_result_guard() returns trigger language plpgsql set search_path = public as $$
declare
  card company_id_cards%rowtype;
  today date := (now() at time zone 'Africa/Lagos')::date;
begin
  if new.outcome = 'verified' then
    select c.* into card from company_id_cards c
      join verification_requests r on r.card_id = c.id
      where r.id = new.request_id for share of c;
    if not found or card.status <> 'active' or card.expiry_date < today or card.issue_date > today then
      raise exception 'This identity card is not valid, so it cannot be verified' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists verification_results_guard on verification_results;
create trigger verification_results_guard before insert on verification_results
  for each row execute function verification_result_guard();

-- Entries can be added to the audit log, never changed or removed
create or replace function verification_audit_guard() returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'The verification audit log cannot be changed' using errcode = 'insufficient_privilege';
end $$;
drop trigger if exists verification_audit_logs_guard on verification_audit_logs;
create trigger verification_audit_logs_guard before update or delete on verification_audit_logs
  for each row execute function verification_audit_guard();

-- The server uses the service role key, which bypasses RLS. With RLS on and no
-- policies, none of this can be read or written with the public anon key.
alter table company_id_cards enable row level security;
alter table verification_requests enable row level security;
alter table verification_results enable row level security;
alter table verification_notes enable row level security;
alter table verification_audit_logs enable row level security;

-- Check afterwards: five rows, all with rowsecurity = true
-- select tablename, rowsecurity from pg_tables where tablename like 'verification_%' or tablename = 'company_id_cards';
