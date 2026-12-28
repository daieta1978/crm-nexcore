-- =====================================================================
-- SI-NEX - Pantalla de usuarios
-- Pegar todo este archivo en Supabase > SQL Editor > New query > Run
-- Solo agrega campos al perfil: no modifica ni borra datos existentes.
-- Requiere haber corrido antes schema.sql. Se puede correr más de una vez.
-- =====================================================================

alter table public.profiles add column if not exists first_name text;
alter table public.profiles add column if not exists last_name text;
alter table public.profiles add column if not exists phone text;

-- La función "usuarios" (Edge Function) completa el perfil al dar de alta
grant usage on schema public to service_role;
grant select, insert, update on public.profiles to service_role;

-- Que la API vea los campos nuevos enseguida
notify pgrst, 'reload schema';
