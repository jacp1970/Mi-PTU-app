-- =============================================================================
-- Mi PTU - Esquema SQL + Reglas RLS Definitivas para Supabase (PostgreSQL)
-- Aislamiento estricto multi-familia (tenant isolation por family_group_id)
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

-- 6. Índices para rendimiento de las comprobaciones RLS
create index if not exists idx_family_members_user_group
  on public.family_members (user_id, family_group_id);
create index if not exists idx_family_members_group_user
  on public.family_members (family_group_id, user_id);
create index if not exists idx_patients_family_group_id
  on public.patients (family_group_id);
create index if not exists idx_medications_family_group_id
  on public.medications (family_group_id);
create index if not exists idx_medications_patient_id
  on public.medications (patient_id);
create index if not exists idx_medication_boxes_family_group_id
  on public.medication_boxes (family_group_id);
create index if not exists idx_medication_boxes_medication_id
  on public.medication_boxes (medication_id);

-- 7. Helper SECURITY DEFINER para comprobar pertenencia a una familia sin recursión RLS
create or replace function public.is_family_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and p_group_id is not null
    and exists (
      select 1
      from public.family_members fm
      where fm.family_group_id = p_group_id
        and fm.user_id = auth.uid()
    );
$$;

-- 8. Funciones RPC seguras para crear familias e invitaciones (única vía para añadir miembros)
create or replace function public.preview_family_invite(p_invite_code text)
returns table (id uuid, name text, invite_code text)
language sql
security definer
set search_path = public
as $$
  select fg.id, fg.name, fg.invite_code
  from public.family_groups fg
  where length(regexp_replace(upper(trim(coalesce(p_invite_code, ''))), '[^A-Z0-9]', '', 'g')) >= 6
    and upper(fg.invite_code) = regexp_replace(upper(trim(coalesce(p_invite_code, ''))), '[^A-Z0-9]', '', 'g')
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
  v_clean_code text := regexp_replace(upper(trim(coalesce(p_invite_code, ''))), '[^A-Z0-9]', '', 'g');
  v_group public.family_groups%rowtype;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para aceptar la invitación.';
  end if;

  if length(v_clean_code) < 6 then
    raise exception 'Código de invitación no válido.';
  end if;

  select * into v_group
  from public.family_groups fg
  where upper(fg.invite_code) = v_clean_code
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
  v_clean_code text := regexp_replace(upper(trim(coalesce(p_invite_code, ''))), '[^A-Z0-9]', '', 'g');
  v_group public.family_groups%rowtype;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para crear un grupo familiar.';
  end if;

  if v_clean_name = '' then
    raise exception 'El nombre del grupo es obligatorio.';
  end if;

  if length(v_clean_code) < 6 then
    v_clean_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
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

-- Borrado total de datos de la cuenta del usuario autenticado (familias propias/individuales, pacientes, medicamentos, cajas)
create or replace function public.wipe_my_account_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_target_group_ids uuid[];
  v_deleted_groups integer := 0;
  v_left_groups integer := 0;
  v_orphan_group_ids uuid[];
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para borrar tus datos.';
  end if;

  select coalesce(array_agg(fg.id), '{}'::uuid[])
  into v_target_group_ids
  from public.family_groups fg
  where fg.created_by = v_uid
     or (
       exists (
         select 1 from public.family_members fm
         where fm.family_group_id = fg.id and fm.user_id = v_uid
       )
       and (
         select count(*) from public.family_members fm2
         where fm2.family_group_id = fg.id
       ) <= 1
     );

  if cardinality(v_target_group_ids) > 0 then
    delete from public.medication_boxes where family_group_id = any(v_target_group_ids);
    delete from public.medications where family_group_id = any(v_target_group_ids);
    delete from public.patients where family_group_id = any(v_target_group_ids);
    delete from public.family_members where family_group_id = any(v_target_group_ids);
    delete from public.family_groups where id = any(v_target_group_ids);
    get diagnostics v_deleted_groups = row_count;
  end if;

  delete from public.family_members where user_id = v_uid;
  get diagnostics v_left_groups = row_count;

  select coalesce(array_agg(fg.id), '{}'::uuid[])
  into v_orphan_group_ids
  from public.family_groups fg
  where not exists (
    select 1 from public.family_members fm where fm.family_group_id = fg.id
  );

  if cardinality(v_orphan_group_ids) > 0 then
    delete from public.medication_boxes where family_group_id = any(v_orphan_group_ids);
    delete from public.medications where family_group_id = any(v_orphan_group_ids);
    delete from public.patients where family_group_id = any(v_orphan_group_ids);
    delete from public.family_groups where id = any(v_orphan_group_ids);
    v_deleted_groups := v_deleted_groups + cardinality(v_orphan_group_ids);
  end if;

  return jsonb_build_object(
    'deleted_groups', v_deleted_groups,
    'left_groups', v_left_groups
  );
end;
$$;

-- Eliminación definitiva de la cuenta: borra todos los datos y elimina auth.users (correo, contraseña, nombre y sesiones)
create or replace function public.delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_wipe_result jsonb;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para eliminar tu cuenta.';
  end if;

  v_wipe_result := public.wipe_my_account_data();
  delete from auth.users where id = v_uid;

  return jsonb_build_object(
    'account_deleted', true,
    'wipe', v_wipe_result
  );
end;
$$;

-- Permisos mínimos en funciones RPC
revoke all on function public.is_family_member(uuid) from public;
revoke all on function public.preview_family_invite(text) from public;
revoke all on function public.accept_family_invite(text) from public;
revoke all on function public.create_family_group(text, text) from public;
revoke all on function public.wipe_my_account_data() from public;
revoke all on function public.delete_my_account() from public;

grant execute on function public.is_family_member(uuid) to authenticated;
grant execute on function public.preview_family_invite(text) to anon, authenticated;
grant execute on function public.accept_family_invite(text) to authenticated;
grant execute on function public.create_family_group(text, text) to authenticated;
grant execute on function public.wipe_my_account_data() to authenticated;
grant execute on function public.delete_my_account() to authenticated;

-- 9. Privilegios mínimos a nivel de tabla (cero acceso directo para anon)
revoke all on table
  public.family_groups,
  public.family_members,
  public.patients,
  public.medications,
  public.medication_boxes
from anon, public;

grant select, update, delete on table public.family_groups to authenticated;
grant select, delete on table public.family_members to authenticated;
grant select, insert, update, delete on table
  public.patients,
  public.medications,
  public.medication_boxes
to authenticated;

-- 10. Activar RLS y eliminar cualquier política previa permisiva o heredada
alter table public.family_groups enable row level security;
alter table public.family_members enable row level security;
alter table public.patients enable row level security;
alter table public.medications enable row level security;
alter table public.medication_boxes enable row level security;

do $$
declare
  pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'family_groups',
        'family_members',
        'patients',
        'medications',
        'medication_boxes'
      )
  loop
    execute format('drop policy if exists %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  end loop;
end
$$;

-- 11. Políticas RLS definitivas (aislamiento total entre familias)

-- family_groups: solo los miembros pueden leer, renombrar/renovar código o eliminar su familia.
-- La creación directa está bloqueada; se realiza exclusivamente mediante RPC create_family_group.
create policy rls_family_groups_select
  on public.family_groups
  for select
  to authenticated
  using (public.is_family_member(id));

create policy rls_family_groups_update
  on public.family_groups
  for update
  to authenticated
  using (public.is_family_member(id))
  with check (public.is_family_member(id));

create policy rls_family_groups_delete
  on public.family_groups
  for delete
  to authenticated
  using (public.is_family_member(id));

-- family_members: cada usuario solo ve miembros de sus propias familias y solo puede eliminarse a sí mismo (salir).
-- INSERT y UPDATE directos están bloqueados; unirse solo es posible vía accept_family_invite o create_family_group.
create policy rls_family_members_select
  on public.family_members
  for select
  to authenticated
  using (user_id = auth.uid() or public.is_family_member(family_group_id));

create policy rls_family_members_delete_self
  on public.family_members
  for delete
  to authenticated
  using (user_id = auth.uid());

-- patients: acceso estricto solo a miembros de la misma familia
create policy rls_patients_select
  on public.patients
  for select
  to authenticated
  using (public.is_family_member(family_group_id));

create policy rls_patients_insert
  on public.patients
  for insert
  to authenticated
  with check (public.is_family_member(family_group_id));

create policy rls_patients_update
  on public.patients
  for update
  to authenticated
  using (public.is_family_member(family_group_id))
  with check (public.is_family_member(family_group_id));

create policy rls_patients_delete
  on public.patients
  for delete
  to authenticated
  using (public.is_family_member(family_group_id));

-- medications: acceso estricto a miembros + verificación de que patient_id pertenece a la misma familia
create policy rls_medications_select
  on public.medications
  for select
  to authenticated
  using (public.is_family_member(family_group_id));

create policy rls_medications_insert
  on public.medications
  for insert
  to authenticated
  with check (
    public.is_family_member(family_group_id)
    and exists (
      select 1
      from public.patients p
      where p.id = patient_id
        and p.family_group_id = medications.family_group_id
    )
  );

create policy rls_medications_update
  on public.medications
  for update
  to authenticated
  using (public.is_family_member(family_group_id))
  with check (
    public.is_family_member(family_group_id)
    and exists (
      select 1
      from public.patients p
      where p.id = patient_id
        and p.family_group_id = medications.family_group_id
    )
  );

create policy rls_medications_delete
  on public.medications
  for delete
  to authenticated
  using (public.is_family_member(family_group_id));

-- medication_boxes: acceso estricto a miembros + verificación de que medication_id pertenece a la misma familia
create policy rls_medication_boxes_select
  on public.medication_boxes
  for select
  to authenticated
  using (public.is_family_member(family_group_id));

create policy rls_medication_boxes_insert
  on public.medication_boxes
  for insert
  to authenticated
  with check (
    public.is_family_member(family_group_id)
    and exists (
      select 1
      from public.medications m
      where m.id = medication_id
        and m.family_group_id = medication_boxes.family_group_id
    )
  );

create policy rls_medication_boxes_update
  on public.medication_boxes
  for update
  to authenticated
  using (public.is_family_member(family_group_id))
  with check (
    public.is_family_member(family_group_id)
    and exists (
      select 1
      from public.medications m
      where m.id = medication_id
        and m.family_group_id = medication_boxes.family_group_id
    )
  );

create policy rls_medication_boxes_delete
  on public.medication_boxes
  for delete
  to authenticated
  using (public.is_family_member(family_group_id));
