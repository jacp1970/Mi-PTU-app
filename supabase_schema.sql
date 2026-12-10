-- =============================================================================
-- Mi PTU - Esquema SQL para Supabase (PostgreSQL)
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1. Grupos familiares (family_groups)
create table if not exists public.family_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique,
  created_by text not null,
  created_at timestamptz not null default now()
);

-- 2. Miembros de cada grupo familiar (family_members)
create table if not exists public.family_members (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  user_id text not null,
  role text not null default 'admin',
  joined_at timestamptz not null default now(),
  unique (family_group_id, user_id)
);

-- 3. Pacientes del grupo familiar (patients)
create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  name text not null,
  birth_date text,
  cip_code text,
  notes text,
  health_card_url text,
  created_at timestamptz not null default now()
);

-- 4. Medicamentos y pauta PTU (medications)
create table if not exists public.medications (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  cn_code text,
  name text not null,
  active_ingredient text,
  dose_per_unit text,
  indication text,
  discount_mode text not null default 'auto',
  schedule_times jsonb not null default '[]'::jsonb,
  min_stock double precision not null default 10,
  min_stock_type text not null default 'units',
  stock_base double precision not null default 0,
  reference_timestamp timestamptz not null default now(),
  units_per_box double precision not null default 30,
  created_at timestamptz not null default now()
);

-- 5. Cajas individuales con lote y fecha de caducidad FEFO (medication_boxes)
create table if not exists public.medication_boxes (
  id uuid primary key default gen_random_uuid(),
  medication_id uuid not null references public.medications(id) on delete cascade,
  batch_code text not null,
  expiry_date text not null,
  initial_units double precision not null,
  remaining_units double precision not null,
  created_at timestamptz not null default now()
);
