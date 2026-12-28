-- =====================================================================
-- SI-NEX - Módulo de facturación y cobros
-- Pegar todo este archivo en Supabase > SQL Editor > New query > Run
-- Solo agrega la tabla de facturas: no modifica ni borra datos existentes.
-- Requiere haber corrido antes schema.sql. Se puede correr más de una vez.
-- =====================================================================

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  number text not null,
  -- Sin "on delete": no se puede borrar una empresa que tiene facturas.
  company_id uuid not null references public.companies(id),
  deal_id uuid references public.deals(id) on delete set null,
  description text,
  issue_date date not null default current_date,
  due_date date,
  currency text not null default 'ARS' check (currency in ('ARS','USD')),
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'pendiente' check (status in ('pendiente','parcial','cobrada','anulada')),
  collected_amount numeric(14,2) not null default 0,
  collected_date date,
  notes text,
  created_at timestamptz not null default now(),
  constraint invoices_collected_check check (
    (status in ('pendiente','anulada') and collected_amount = 0)
    or (status = 'parcial' and collected_amount > 0 and collected_amount < amount)
    or (status = 'cobrada' and collected_amount = amount)
  )
);

-- Seguridad: igual que el resto de las tablas (cada usuario lo suyo, admin todo)
alter table public.invoices enable row level security;

drop policy if exists "leer propios" on public.invoices;
drop policy if exists "crear propios" on public.invoices;
drop policy if exists "editar propios" on public.invoices;
drop policy if exists "borrar propios" on public.invoices;

create policy "leer propios" on public.invoices for select
  using (owner_id = auth.uid() or public.is_admin());
create policy "crear propios" on public.invoices for insert
  with check (owner_id = auth.uid());
create policy "editar propios" on public.invoices for update
  using (owner_id = auth.uid() or public.is_admin())
  with check (owner_id = auth.uid() or public.is_admin());
create policy "borrar propios" on public.invoices for delete
  using (owner_id = auth.uid() or public.is_admin());

-- Si ya se corrió permisos.sql, los usuarios habilitados también ven las facturas de todos.
do $$
begin
  if to_regprocedure('public.is_member()') is not null then
    drop policy if exists "habilitados ven todo" on public.invoices;
    create policy "habilitados ven todo" on public.invoices for select to authenticated using (public.is_member());
  end if;
end $$;

grant select, insert, update, delete on public.invoices to authenticated;

-- Que la API vea la tabla nueva enseguida
notify pgrst, 'reload schema';
