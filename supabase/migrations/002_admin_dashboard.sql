-- Learning-objective list and the numbers shown on the admin home page.
-- Run the whole file once in the Supabase SQL editor, after 001.

begin;

-- Kept in the database, not in the app, so course content is not published.
create table public.qbank_los (
  id    text primary key,        -- matches qbank_questions.lo_id
  title text not null,
  unit  text not null default 'Other'
);
alter table public.qbank_los enable row level security;
revoke all on public.qbank_los from anon;

create policy los_read on public.qbank_los for select to authenticated
  using (public.my_role() in ('admin','student','generator'));
create policy los_insert on public.qbank_los for insert to authenticated
  with check (public.my_role() in ('admin','generator'));
create policy los_admin_update on public.qbank_los for update to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy los_admin_delete on public.qbank_los for delete to authenticated
  using (public.my_role() = 'admin');

-- Returns totals only. A function, so admins need no access to other people's
-- individual attempts (which would also mix into their own qbank history).
create function public.admin_dashboard() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare out jsonb;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'admin only';
  end if;

  with active as (
    select id, lo_id, generated_on from public.qbank_questions where not retired
  ),
  latest as (
    select distinct on (a.user_id, a.question_id) a.user_id, a.correct
    from public.qbank_attempts a join active q on q.id = a.question_id
    order by a.user_id, a.question_id, a.answered_at desc, a.id desc
  ),
  people as (
    select p.username, p.role,
           count(l.user_id) as done,
           count(*) filter (where l.correct) as correct
    from public.profiles p left join latest l on l.user_id = p.id
    where p.role in ('admin','student')
    group by p.id, p.username, p.role
  ),
  per_lo as (
    select lo.id, lo.unit, count(q.id) as n
    from public.qbank_los lo left join active q on q.lo_id = lo.id
    group by lo.id, lo.unit
  ),
  units as (
    select unit, count(*) as los, count(*) filter (where n > 0) as covered, sum(n) as questions
    from per_lo group by unit
  ),
  mine as (
    select count(*) as sittings, round(avg((data->>'pct')::numeric)) as avg
    from public.results where user_id = auth.uid()
  )
  select jsonb_build_object(
    'exams',          (select count(*) from public.exams),
    'exam_questions', (select count(*) from public.questions),
    'sittings',       (select count(*) from public.results),
    'avg_score',      (select round(avg((data->>'pct')::numeric)) from public.results),
    'students',       (select count(*) from public.profiles where role = 'student'),
    'my_sittings',    (select sittings from mine),
    'my_avg',         (select avg from mine),
    'questions',      (select count(*) from active),
    'added_week',     (select count(*) from active
                       where generated_on > (now() at time zone 'Australia/Perth')::date - 7),
    'retired',        (select count(*) from public.qbank_questions where retired),
    'los',            (select count(*) from per_lo),
    'los_covered',    (select count(*) from per_lo where n > 0),
    'lo_questions',   (select coalesce(sum(n), 0) from per_lo),
    'units',          (select coalesce(jsonb_agg(to_jsonb(units) order by unit), '[]') from units),
    'people',         (select coalesce(jsonb_agg(to_jsonb(people) order by username), '[]') from people)
  ) into out;
  return out;
end $$;

revoke execute on function public.admin_dashboard() from public, anon;
grant execute on function public.admin_dashboard() to authenticated;

commit;
