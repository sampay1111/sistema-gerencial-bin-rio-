
-- Execute este código no SQL Editor do Supabase.

create table if not exists public.workspace_data (
  user_id uuid primary key
    references auth.users(id)
    on delete cascade,

  payload jsonb not null default
    '{"products":[],"movements":[],"contacts":[]}'::jsonb,

  updated_at timestamptz not null default now()
);

-- Ativar proteção por usuário
alter table public.workspace_data
enable row level security;

-- Permitir que cada usuário consulte apenas seus dados
drop policy if exists "Users can read own workspace"
on public.workspace_data;

create policy "Users can read own workspace"
on public.workspace_data
for select
to authenticated
using (auth.uid() = user_id);

-- Permitir que cada usuário cadastre seus próprios dados
drop policy if exists "Users can insert own workspace"
on public.workspace_data;

create policy "Users can insert own workspace"
on public.workspace_data
for insert
to authenticated
with check (auth.uid() = user_id);

-- Permitir que cada usuário atualize seus próprios dados
drop policy if exists "Users can update own workspace"
on public.workspace_data;

create policy "Users can update own workspace"
on public.workspace_data
for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

-- Permitir que cada usuário exclua seus próprios dados
drop policy if exists "Users can delete own workspace"
on public.workspace_data;

create policy "Users can delete own workspace"
on public.workspace_data
for delete
to authenticated
using (auth.uid() = user_id);

grant select, insert, update, delete
on public.workspace_data
to authenticated;
