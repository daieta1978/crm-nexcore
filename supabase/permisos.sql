-- =====================================================================
-- SI-NEX - Usuarios que ven todo menos la pantalla Usuarios
-- Pegar todo este archivo en Supabase > SQL Editor > New query > Run
-- No modifica ni borra datos. Requiere schema.sql y usuarios.sql.
-- Se puede correr más de una vez (repetirlo si se agrega una tabla nueva).
--
--   admin  : ve y edita todo, y gestiona usuarios
--   member : ve todo y edita lo propio (lo da de alta un administrador)
--   user   : ve solo lo propio (así queda quien se registra por su cuenta)
-- =====================================================================

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('user','member','admin'));

-- ¿Al usuario actual lo habilitó un administrador?
create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('member','admin'));
$$;
grant execute on function public.is_member() to authenticated;

-- Se suma a las reglas existentes: solo amplía la lectura.
do $$
declare t text;
begin
  foreach t in array array['companies','contacts','deals','activities','invoices'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "habilitados ven todo" on public.%I', t);
      execute format('create policy "habilitados ven todo" on public.%I for select to authenticated using (public.is_member())', t);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
