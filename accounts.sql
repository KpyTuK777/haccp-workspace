begin;

create table if not exists public.academy_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  completed jsonb not null default '{}'::jsonb,
  attempts jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(completed) = 'object'),
  check (jsonb_typeof(attempts) = 'array')
);

alter table public.academy_progress enable row level security;

revoke all on public.academy_progress from anon, authenticated;
grant select, insert, update on public.academy_progress to authenticated;

drop policy if exists "Read own progress" on public.academy_progress;
create policy "Read own progress" on public.academy_progress
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Insert own progress" on public.academy_progress;
create policy "Insert own progress" on public.academy_progress
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Update own progress" on public.academy_progress;
create policy "Update own progress" on public.academy_progress
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Serialize device updates on the user's row. Repeated submissions are idempotent.
create or replace function public.save_academy_progress(expected_user uuid, lesson_progress jsonb, test_attempts jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  account_id uuid := auth.uid();
begin
  if account_id is null or account_id is distinct from expected_user then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if jsonb_typeof(lesson_progress) is distinct from 'object'
    or jsonb_typeof(test_attempts) is distinct from 'array'
    or pg_column_size(test_attempts) > 2000000
    or pg_column_size(lesson_progress) > 20000 then
    raise exception 'Invalid progress payload' using errcode = '22023';
  end if;

  insert into public.academy_progress as progress (user_id, completed, attempts)
  values (account_id, lesson_progress, test_attempts)
  on conflict (user_id) do update set
    completed = progress.completed || excluded.completed,
    attempts = (
      select coalesce(jsonb_agg(attempt order by attempt->>'at', attempt::text), '[]'::jsonb)
      from (
        select value as attempt from jsonb_array_elements(progress.attempts)
        union
        select value as attempt from jsonb_array_elements(excluded.attempts)
      ) combined
    ),
    updated_at = now();
end;
$$;

revoke all on function public.save_academy_progress(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_academy_progress(uuid, jsonb, jsonb) to authenticated;

commit;
