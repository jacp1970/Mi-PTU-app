-- =============================================================================
-- Mi PTU - Esquema SQL para Supabase (PostgreSQL)
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1. Grupos familiares (family_groups)
create table if not exists public.family_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now()
);

-- 2. Miembros de cada grupo familiar (family_members)
create table if not exists public.family_members (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null,
  role text not null default 'admin',
  joined_at timestamptz not null default now(),
  unique (family_group_id, user_id)
);

-- 3. Pacientes del grupo familiar (patients)
create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  name text not null,
  birth_date date,
  health_card_cip text,
  ptu_expiry_date date,
  ptu_alert_enabled boolean not null default false,
  ptu_alert_days_before integer not null default 15,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Medicamentos y pauta PTU (medications)
create table if not exists public.medications (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  national_code text,
  name text not null,
  active_ingredients text,
  dosage text,
  description text,
  deduction_mode text not null default 'auto',
  schedule jsonb not null default '[]'::jsonb,
  min_stock double precision not null default 10,
  stock_base double precision not null default 0,
  stock_reference_at timestamptz not null default now(),
  units_per_box double precision not null default 30,
  next_pickup_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Cajas individuales con lote y fecha de caducidad FEFO (medication_boxes)
create table if not exists public.medication_boxes (
  id uuid primary key default gen_random_uuid(),
  family_group_id uuid not null references public.family_groups(id) on delete cascade,
  medication_id uuid not null references public.medications(id) on delete cascade,
  barcode text not null,
  expiry_date date not null,
  initial_units double precision not null,
  remaining_units double precision not null,
  created_at timestamptz not null default now()
);

-- 6. Funciones RPC para enlaces de invitación (permiten unirse aunque RLS esté activo)
create or replace function public.preview_family_invite(p_invite_code text)
returns table (id uuid, name text, invite_code text)
language sql
security definer
set search_path = public
as $$
  select fg.id, fg.name, fg.invite_code
  from public.family_groups fg
  where upper(fg.invite_code) = upper(trim(coalesce(p_invite_code, '')))
  limit 1;
$$;

create or replace function public.accept_family_invite(p_invite_code text)
returns table (id uuid, name text, invite_code text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_group public.family_groups%rowtype;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para aceptar la invitación.';
  end if;

  select * into v_group
  from public.family_groups fg
  where upper(fg.invite_code) = upper(trim(coalesce(p_invite_code, '')))
  limit 1;

  if not found then
    raise exception 'Código de invitación no válido.';
  end if;

  insert into public.family_members (family_group_id, user_id, role)
  values (v_group.id, v_uid, 'admin')
  on conflict (family_group_id, user_id) do nothing;

  return query select v_group.id, v_group.name, v_group.invite_code;
end;
$$;

create or replace function public.create_family_group(p_name text, p_invite_code text)
returns table (id uuid, name text, invite_code text, created_by text, created_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_name text := trim(coalesce(p_name, ''));
  v_clean_code text := upper(trim(coalesce(p_invite_code, '')));
  v_group public.family_groups%rowtype;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para crear un grupo familiar.';
  end if;

  if v_clean_name = '' then
    raise exception 'El nombre del grupo es obligatorio.';
  end if;

  if v_clean_code = '' then
    v_clean_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  end if;

  insert into public.family_groups (name, invite_code, created_by)
  values (v_clean_name, v_clean_code, v_uid)
  returning * into v_group;

  insert into public.family_members (family_group_id, user_id, role)
  values (v_group.id, v_uid, 'admin')
  on conflict (family_group_id, user_id) do nothing;

  return query
  select v_group.id, v_group.name, v_group.invite_code, v_group.created_by::text, v_group.created_at;
end;
$$;

grant execute on function public.preview_family_invite(text) to anon, authenticated;
grant execute on function public.accept_family_invite(text) to authenticated;
grant execute on function public.create_family_group(text, text) to authenticated;

