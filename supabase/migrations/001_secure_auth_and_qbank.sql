-- AmmoAssess: Supabase login, row-level security and qbank tables.
-- Run the whole file once in the Supabase SQL editor. It runs as one transaction.
-- Back up first. Deploy the matching app version straight afterwards:
-- the old app cannot read anything once this has run.

begin;

-- ── Profiles ────────────────────────────────────────────────────────────────
-- One row per login. New logins start as 'pending', which can access nothing.
create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  username      text not null unique,
  role          text not null default 'pending'
                check (role in ('pending','student','admin','generator')),
  assigned_exam text not null default '',
  created_at    timestamptz not null default now()
);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, username)
  values (new.id, split_part(new.email, '@', 1));
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;

create function public.admin_delete_user(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'admin only';
  end if;
  if target = auth.uid() then
    raise exception 'cannot delete yourself';
  end if;
  delete from auth.users where id = target;
end $$;

revoke execute on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

-- ── Existing tables ─────────────────────────────────────────────────────────
alter table public.results add column user_id uuid default auth.uid();

-- Remove whatever policies exist now, then turn row-level security on.
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('questions','exams','results','users')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

alter table public.questions enable row level security;
alter table public.exams     enable row level security;
alter table public.results   enable row level security;
-- The old users table is kept but gets no policy, so nobody can reach it
-- through the API. Drop it once the new logins work.
alter table public.users     enable row level security;
alter table public.profiles  enable row level security;

revoke all on public.questions, public.exams, public.results,
              public.users, public.profiles from anon;

create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.my_role() = 'admin');
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

create policy questions_read on public.questions for select to authenticated
  using (public.my_role() in ('admin','student','generator'));
create policy questions_insert on public.questions for insert to authenticated
  with check (public.my_role() in ('admin','generator'));
create policy questions_admin_update on public.questions for update to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy questions_admin_delete on public.questions for delete to authenticated
  using (public.my_role() = 'admin');

create policy exams_read on public.exams for select to authenticated
  using (public.my_role() in ('admin','student'));
create policy exams_admin on public.exams for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

create policy results_insert on public.results for insert to authenticated
  with check (user_id = auth.uid() and public.my_role() in ('admin','student'));
create policy results_read on public.results for select to authenticated
  using (user_id = auth.uid() or public.my_role() = 'admin');

-- ── Qbank ───────────────────────────────────────────────────────────────────
create table public.qbank_questions (
  id           uuid primary key default gen_random_uuid(),
  lo_id        text not null,
  data         jsonb not null,   -- stem, options, answer, explanation, tags, sources
  generated_on date not null default ((now() at time zone 'Australia/Perth')::date),
  retired      boolean not null default false
);
create index on public.qbank_questions (lo_id);

create table public.qbank_attempts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_id uuid not null references public.qbank_questions(id) on delete cascade,
  chosen      text not null check (chosen in ('A','B','C','D','E')),
  correct     boolean not null,
  flagged     boolean not null default false,
  answered_at timestamptz not null default now()
);
create index on public.qbank_attempts (user_id, question_id);

create table public.qbank_reports (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_id uuid not null references public.qbank_questions(id) on delete cascade,
  reason      text not null default '',
  created_at  timestamptz not null default now()
);

-- A report pulls the question until an admin restores it.
create function public.retire_reported() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.qbank_questions set retired = true where id = new.question_id;
  return new;
end $$;

create trigger on_qbank_report after insert on public.qbank_reports
  for each row execute function public.retire_reported();

alter table public.qbank_questions enable row level security;
alter table public.qbank_attempts  enable row level security;
alter table public.qbank_reports   enable row level security;

revoke all on public.qbank_questions, public.qbank_attempts,
              public.qbank_reports from anon;

create policy qbank_read on public.qbank_questions for select to authenticated
  using (public.my_role() in ('admin','generator')
         or (public.my_role() = 'student' and not retired));
create policy qbank_insert on public.qbank_questions for insert to authenticated
  with check (public.my_role() in ('admin','generator'));
create policy qbank_admin_update on public.qbank_questions for update to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy qbank_admin_delete on public.qbank_questions for delete to authenticated
  using (public.my_role() = 'admin');

create policy attempts_own on public.qbank_attempts for all to authenticated
  using (user_id = auth.uid() and public.my_role() in ('admin','student'))
  with check (user_id = auth.uid() and public.my_role() in ('admin','student'));

create policy reports_insert on public.qbank_reports for insert to authenticated
  with check (user_id = auth.uid() and public.my_role() in ('admin','student'));
create policy reports_read on public.qbank_reports for select to authenticated
  using (user_id = auth.uid() or public.my_role() = 'admin');

commit;
