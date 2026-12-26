-- =========================================================
-- Corporate ID management: ID categories, departments, job titles, card design
-- templates, card settings, and special-occasion announcements.
--
-- Run AFTER 2026-12-25-identity-verification.sql. Safe to run more than once.
-- It only adds: no existing row is deleted, and cards already registered keep
-- their number, their QR code and their status.
--
-- Take a backup first (Supabase Dashboard > Database > Backups), then run this in
-- the SQL Editor BEFORE deploying the new code. The current website keeps working
-- with the updated database.
--
-- Existing structures that are extended instead of duplicated:
--   company profile     -> company_settings
--   ID card audit log   -> verification_audit_logs
--   company ID number   -> company_id_cards.staff_id
-- =========================================================

-- ---------- Company profile ----------
-- These four are public facts about the company (company_settings is readable by the website)
alter table company_settings add column if not exists cac_registration_type text;
alter table company_settings add column if not exists tagline text;
alter table company_settings add column if not exists brand_primary_color text;
alter table company_settings add column if not exists brand_secondary_color text;
update company_settings set
  company_name = coalesce(nullif(company_name, ''), 'SHEREBOY TECH LTD'),
  cac_number = case when cac_number is null or cac_number in ('', '[INSERT CAC NUMBER HERE]') then '9364652' else cac_number end,
  tagline = coalesce(tagline, 'Engineering Tomorrow''s Digital Solutions.'),
  brand_primary_color = coalesce(brand_primary_color, '#0ea5e9'),
  brand_secondary_color = coalesce(brand_secondary_color, '#000000')
where id = 1;

-- ---------- Who may assign and confirm executive positions ----------
-- The main administrator (ADMIN_USERNAME) always can, and grants it to others.
alter table users add column if not exists executive_authority boolean not null default false;

-- ---------- Card design templates ----------
create table if not exists id_card_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  current_version_id uuid,
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint id_card_templates_default_active check (is_active or not is_default)
);
create unique index if not exists id_card_templates_name_key on id_card_templates (lower(name));
create unique index if not exists id_card_templates_one_default on id_card_templates (is_default) where is_default;

-- New artwork makes a new version; earlier versions are kept and can be restored.
-- The files are in the PRIVATE storage bucket.
create table if not exists id_card_template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references id_card_templates (id) on delete restrict,
  version integer not null check (version > 0),
  front_path text,
  front_mime text,
  back_path text,
  back_mime text,
  layout jsonb not null,
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists id_card_template_versions_key on id_card_template_versions (template_id, version);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'id_card_templates_current_version_fk') then
    alter table id_card_templates add constraint id_card_templates_current_version_fk
      foreign key (current_version_id) references id_card_template_versions (id) on delete set null;
  end if;
end $$;

-- ---------- ID categories ----------
create table if not exists id_categories (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-Z0-9]{2,8}$'),
  name text not null,
  description text,
  -- Which extra section the form shows
  field_set text not null default 'none' check (field_set in ('none', 'executive', 'management', 'contractor')),
  -- Choices for "classification" (executive classification, management designation, contractor type)
  classifications text[] not null default '{}',
  department_rule text not null default 'optional' check (department_rule in ('optional', 'required', 'hidden')),
  default_validity_months integer not null default 24 check (default_validity_months between 1 and 120),
  max_validity_months integer check (max_validity_months between 1 and 120),
  -- Permissions
  restricted boolean not null default false,
  can_sign boolean not null default false,
  can_head_department boolean not null default true,
  -- Optional visual treatment, drawn over the card template
  accent_color text check (accent_color ~ '^#[0-9a-f]{6}$'),
  accent_style text not null default 'none' check (accent_style in ('none', 'border', 'band')),
  template_id uuid references id_card_templates (id) on delete set null,
  last_number integer not null default 0 check (last_number >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists id_categories_code_key on id_categories (code);
create unique index if not exists id_categories_name_key on id_categories (lower(name));

insert into id_categories (code, name, description, field_set, classifications, default_validity_months, restricted, can_sign, sort_order) values
  ('CEO', 'CEO ID', 'Chief Executive Officer, or the company founder holding the CEO position.', 'executive', '{"Chief Executive"}', 24, true, true, 10),
  ('EXEC', 'Executive ID', 'Executive leadership, executive directors and other officially appointed executive officers.', 'executive', '{"Executive Leadership","Executive Director","Executive Officer"}', 24, true, true, 20),
  ('MGT', 'Management ID', 'Directors, general managers, departmental managers and senior management personnel.', 'management', '{"Director","General Manager","Departmental Manager","Senior Management"}', 24, false, false, 30),
  ('STF', 'Staff ID', 'Regular employees: developers, designers, marketing personnel, administrative employees and other company staff.', 'none', '{}', 24, false, false, 40),
  ('CON', 'Contractor ID', 'External developers, freelancers, project-based professionals, consultants and other authorized contractors.', 'contractor', '{"External Developer","Freelancer","Project-based Professional","External Consultant","Authorized Contractor"}', 6, false, false, 50)
on conflict do nothing;

-- ---------- Departments ----------
create table if not exists department_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists department_groups_name_key on department_groups (lower(name));

create table if not exists departments (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references department_groups (id) on delete restrict,
  name text not null,
  head_card_id uuid references company_id_cards (id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists departments_name_key on departments (lower(name));
create index if not exists departments_group_idx on departments (group_id);

-- The starting list is added once, so departments you rename or delete never come back
do $$ begin
  if not exists (select 1 from department_groups) then
    insert into department_groups (name, sort_order) values
      ('Executive & Corporate Leadership', 10), ('Software & Engineering', 20), ('Technology & Innovation', 30),
      ('Digital Business & Marketing', 40), ('Creative & Media Production', 50), ('Corporate Operations', 60);
    insert into departments (group_id, name)
      select g.id, d.name from (values
        ('Executive & Corporate Leadership', 'Office of the CEO'),
        ('Executive & Corporate Leadership', 'Board of Directors'),
        ('Executive & Corporate Leadership', 'Executive Management'),
        ('Executive & Corporate Leadership', 'Corporate Affairs'),
        ('Software & Engineering', 'Software Engineering'),
        ('Software & Engineering', 'Web Development'),
        ('Software & Engineering', 'Mobile Application Development'),
        ('Software & Engineering', 'Frontend Development'),
        ('Software & Engineering', 'Backend Development'),
        ('Software & Engineering', 'Full-Stack Development'),
        ('Software & Engineering', 'Quality Assurance & Software Testing'),
        ('Software & Engineering', 'DevOps & Cloud Engineering'),
        ('Technology & Innovation', 'Artificial Intelligence & Machine Learning'),
        ('Technology & Innovation', 'Cybersecurity'),
        ('Technology & Innovation', 'IT Support & Infrastructure'),
        ('Technology & Innovation', 'Research & Development'),
        ('Technology & Innovation', 'Product Development'),
        ('Digital Business & Marketing', 'Affiliate Marketing'),
        ('Digital Business & Marketing', 'Digital Marketing'),
        ('Digital Business & Marketing', 'Business Development'),
        ('Digital Business & Marketing', 'Sales & Partnerships'),
        ('Digital Business & Marketing', 'Brand & Communications'),
        ('Creative & Media Production', 'Music Production'),
        ('Creative & Media Production', 'Audio Engineering'),
        ('Creative & Media Production', 'Video Production'),
        ('Creative & Media Production', 'Graphic Design'),
        ('Creative & Media Production', 'UI/UX Design'),
        ('Creative & Media Production', 'Content Creation'),
        ('Corporate Operations', 'Human Resources'),
        ('Corporate Operations', 'Finance & Accounting'),
        ('Corporate Operations', 'Administration'),
        ('Corporate Operations', 'Legal & Compliance'),
        ('Corporate Operations', 'Customer Support'),
        ('Corporate Operations', 'Operations & Logistics')
      ) as d (grp, name) join department_groups g on g.name = d.grp;
  end if;
end $$;

-- ---------- Job titles ----------
-- An empty category or department means "available to all of them"
create table if not exists job_titles (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category_id uuid references id_categories (id) on delete cascade,
  department_id uuid references departments (id) on delete cascade,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists job_titles_key on job_titles (lower(title),
  coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(department_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists job_titles_category_idx on job_titles (category_id);
create index if not exists job_titles_department_idx on job_titles (department_id);

do $$ begin
  if not exists (select 1 from job_titles) then
    insert into job_titles (title, category_id)
      select t.title, c.id from (values
        ('CEO', 'Chief Executive Officer'), ('CEO', 'Founder & Chief Executive Officer'),
        ('EXEC', 'Executive Director'), ('EXEC', 'Executive Officer'),
        ('MGT', 'Director'), ('MGT', 'General Manager'), ('MGT', 'Departmental Manager'), ('MGT', 'Senior Manager'),
        ('STF', 'Software Developer'), ('STF', 'Designer'), ('STF', 'Marketing Officer'), ('STF', 'Administrative Officer'),
        ('CON', 'External Software Developer'), ('CON', 'Freelancer'), ('CON', 'Project Contractor'), ('CON', 'External Consultant')
      ) as t (code, title) join id_categories c on c.code = t.code;
  end if;
end $$;

-- ---------- Card settings (one row; not public, unlike company_settings) ----------
create table if not exists id_card_settings (
  id integer primary key default 1 check (id = 1),
  number_prefix text not null default 'SB' check (number_prefix ~ '^[A-Z0-9]{1,6}$'),
  signatory_name text,
  signatory_title text,
  signature_path text,
  signature_mime text,
  verification_instructions text not null default 'Scan the QR code to request verification of this card.',
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into id_card_settings (id) values (1) on conflict (id) do nothing;

-- ---------- Identity cards ----------
alter table company_id_cards alter column department drop not null;
alter table company_id_cards add column if not exists category_id uuid references id_categories (id) on delete restrict;
alter table company_id_cards add column if not exists department_id uuid references departments (id) on delete restrict;
alter table company_id_cards add column if not exists job_title_id uuid references job_titles (id) on delete set null;
-- The company's own HR number, if it uses one. The company ID number is staff_id.
alter table company_id_cards add column if not exists employee_number text;
alter table company_id_cards add column if not exists classification text;
alter table company_id_cards add column if not exists designation text;
alter table company_id_cards add column if not exists executive_number text;
alter table company_id_cards add column if not exists appointment_date date;
alter table company_id_cards add column if not exists office text;
alter table company_id_cards add column if not exists is_signatory boolean not null default false;
alter table company_id_cards add column if not exists contractor_organization text;
alter table company_id_cards add column if not exists contract_reference text;
-- Choosing an executive category gives nobody authority: an authorized administrator confirms it
alter table company_id_cards add column if not exists authorization_status text not null default 'not_applicable';
alter table company_id_cards add column if not exists authorized_by text;
alter table company_id_cards add column if not exists authorized_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'company_id_cards_authorization') then
    alter table company_id_cards add constraint company_id_cards_authorization
      check (authorization_status in ('not_applicable', 'pending', 'confirmed', 'withdrawn')
        and (authorization_status <> 'confirmed' or authorized_by is not null));
  end if;
end $$;
create unique index if not exists company_id_cards_employee_number_key on company_id_cards (lower(employee_number)) where employee_number is not null and status <> 'revoked';
create unique index if not exists company_id_cards_executive_number_key on company_id_cards (lower(executive_number)) where executive_number is not null and status <> 'revoked';
create index if not exists company_id_cards_category_idx on company_id_cards (category_id);
create index if not exists company_id_cards_department_idx on company_id_cards (department_id);
create index if not exists company_id_cards_expiry_idx on company_id_cards (expiry_date);

-- Company ID numbers: SB-STF-001, SB-STF-002 ... The category row is locked while a number is
-- taken, so two people registering at once can never get the same one, and a failed
-- registration gives its number back.
create or replace function identity_card_number() returns trigger language plpgsql set search_path = public as $$
declare
  cat id_categories%rowtype;
  prefix text;
begin
  if new.staff_id is not null then return new; end if;
  select coalesce((select number_prefix from id_card_settings where id = 1), 'SB') into prefix;
  loop
    update id_categories set last_number = last_number + 1 where id = new.category_id returning * into cat;
    if not found then
      raise exception 'Choose an ID category' using errcode = 'check_violation';
    end if;
    new.staff_id := prefix || '-' || cat.code || '-' || lpad(cat.last_number::text, greatest(3, length(cat.last_number::text)), '0');
    exit when not exists (select 1 from company_id_cards where staff_id = new.staff_id);
  end loop;
  return new;
end $$;
drop trigger if exists company_id_cards_number on company_id_cards;
create trigger company_id_cards_number before insert on company_id_cards
  for each row execute function identity_card_number();

-- A revoked card stays revoked (unchanged), and a number or category, once given, is permanent
create or replace function identity_card_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'revoked' and new.status <> 'revoked' then
    raise exception 'A revoked identity card cannot be reactivated' using errcode = 'check_violation';
  end if;
  if new.staff_id is distinct from old.staff_id then
    raise exception 'A company ID number cannot be changed' using errcode = 'check_violation';
  end if;
  if old.category_id is not null and new.category_id is distinct from old.category_id then
    raise exception 'The ID category of a card cannot be changed' using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- As before, plus: an executive position must have been confirmed
create or replace function verification_result_guard() returns trigger language plpgsql set search_path = public as $$
declare
  card company_id_cards%rowtype;
  today date := (now() at time zone 'Africa/Lagos')::date;
begin
  if new.outcome = 'verified' then
    select c.* into card from company_id_cards c
      join verification_requests r on r.card_id = c.id
      where r.id = new.request_id for share of c;
    if not found or card.status <> 'active' or card.expiry_date < today or card.issue_date > today
      or card.authorization_status in ('pending', 'withdrawn') then
      raise exception 'This identity card is not valid, so it cannot be verified' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

-- Renaming a department or job title updates the cards that use it (revoked cards keep their record)
create or replace function identity_names_follow() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'departments' then
    update company_id_cards set department = new.name where department_id = new.id and status <> 'revoked';
  else
    update company_id_cards set job_title = new.title where job_title_id = new.id and status <> 'revoked';
  end if;
  return null;
end $$;
drop trigger if exists departments_names on departments;
create trigger departments_names after update of name on departments
  for each row when (old.name is distinct from new.name) execute function identity_names_follow();
drop trigger if exists job_titles_names on job_titles;
create trigger job_titles_names after update of title on job_titles
  for each row when (old.title is distinct from new.title) execute function identity_names_follow();

-- ---------- Special occasions and announcements ----------
create table if not exists special_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  occasion text not null default 'Special Company Announcement',
  image_url text,
  link_url text,
  link_label text,
  text_color text not null default '#ffffff' check (text_color ~ '^#[0-9a-f]{6}$'),
  background_color text not null default '#000000' check (background_color ~ '^#[0-9a-f]{6}$'),
  accent_color text not null default '#0ea5e9' check (accent_color ~ '^#[0-9a-f]{6}$'),
  animation text not null default 'scroll' check (animation in ('scroll', 'slide', 'fade', 'float', 'festive', 'static')),
  position text not null default 'top_bar' check (position in ('top_bar', 'hero', 'floating', 'strip')),
  scope text not null default 'site' check (scope in ('home', 'site')),
  -- Exact moments. timezone is the one the times were entered in, for showing them again.
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null default 'Africa/Lagos',
  published boolean not null default false,
  priority integer not null default 5 check (priority between 1 and 10),
  dismissible boolean not null default true,
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint special_announcements_dates check (ends_at > starts_at),
  constraint special_announcements_hero_home check (position <> 'hero' or scope = 'home')
);
create index if not exists special_announcements_live_idx on special_announcements (ends_at) where published;

create table if not exists announcement_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default true,
  -- Never more than one per position; this limits how many positions are used on one page
  max_visible integer not null default 2 check (max_visible between 1 and 4),
  default_timezone text not null default 'Africa/Lagos',
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into announcement_settings (id) values (1) on conflict (id) do nothing;

-- The server uses the service role key, which bypasses RLS. With RLS on and no
-- policies, none of this can be read or written with the public anon key.
alter table id_card_templates enable row level security;
alter table id_card_template_versions enable row level security;
alter table id_categories enable row level security;
alter table department_groups enable row level security;
alter table departments enable row level security;
alter table job_titles enable row level security;
alter table id_card_settings enable row level security;
alter table special_announcements enable row level security;
alter table announcement_settings enable row level security;

-- Makes the new columns visible to the website at once
notify pgrst, 'reload schema';

-- Check afterwards: 5 categories, 34 departments
-- select (select count(*) from id_categories) as categories, (select count(*) from departments) as departments;
