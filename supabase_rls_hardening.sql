-- =============================================================================
-- Mi PTU - Blindaje RLS definitivo para base de datos Supabase existente
-- =============================================================================
-- Pega y ejecuta este script completo en:
--   Supabase Dashboard -> SQL Editor -> New query -> Run
--
-- Es idempotente y NO borra ningún dato existente:
--   1. Limpia cualquier política antigua/permisiva (p. ej. USING (true)).
--   2. Crea la función auxiliar is_family_member() sin recursión infinita.
--   3. Actualiza las funciones RPC seguras de creación e invitación de familias.
--   4. Revoca todo acceso directo de usuarios no autenticados (anon).
--   5. Activa RLS estricto con validación cruzada entre paciente/medicamento/caja.
-- =============================================================================

begin;

-- 1. Índices para acelerar las comprobaciones de pertenencia en cada consulta RLS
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

-- 2. Función auxiliar SECURITY DEFINER (evita recursión infinita en family_members)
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

-- 3. Funciones RPC seguras (única vía permitida para crear familia o unirse por código)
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

-- 3b. Funciones RPC seguras para borrado total de datos y eliminación definitiva de la cuenta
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

-- 4. Privilegios mínimos en funciones RPC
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

-- 5. Privilegios mínimos en tablas (cero acceso directo para anon)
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

-- 6. Activar RLS en las 5 tablas y limpiar políticas anteriores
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

-- 7. Políticas RLS definitivas

-- family_groups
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

-- family_members (sin INSERT ni UPDATE directo: solo RPCs pueden añadir miembros)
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

-- patients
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

-- medications (verifica además que el paciente pertenezca a la misma familia)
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

-- medication_boxes (verifica además que el medicamento pertenezca a la misma familia)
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

commit;

-- =============================================================================
-- Verificación rápida (opcional: ejecuta tras el script para comprobar el estado)
-- =============================================================================
-- 1) Comprobar que RLS está activo en las 5 tablas:
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('family_groups', 'family_members', 'patients', 'medications', 'medication_boxes')
order by tablename;

-- 2) Comprobar que solo existen las políticas rls_* definitivas:
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in ('family_groups', 'family_members', 'patients', 'medications', 'medication_boxes')
order by tablename, policyname;
