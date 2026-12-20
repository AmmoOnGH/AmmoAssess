-- LO details, and automatic tagging of questions that are not from a Year 4
-- knowledge objective. Run once, after 002 and before loading the objectives.

begin;

alter table public.qbank_los
  add column topic  text not null default '',
  add column year   text not null default '',          -- '4', '5' or '' (not marked)
  add column domain text not null default 'knowledge'
    check (domain in ('knowledge','skills','behaviours'));
alter table public.qbank_los
  add column core boolean generated always as (domain = 'knowledge' and year <> '5') stored;

-- Done in the database so whatever generates questions cannot forget it.
create function public.tag_from_lo() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lo public.qbank_los;
        label text;
        tags jsonb;
begin
  select * into lo from public.qbank_los where id = new.lo_id;
  if not found then
    raise exception 'unknown lo_id %', new.lo_id;
  end if;
  tags := coalesce(new.data->'tags', '[]'::jsonb) - 'not-year4-knowledge';
  if lo.core then
    new.data := (new.data - 'extra') || jsonb_build_object('tags', tags);
  else
    label := concat_ws(' · ',
      case when lo.year = '5' then 'Year 5' end,
      case lo.domain when 'skills' then 'Skills'
                     when 'behaviours' then 'Professional behaviours' end);
    new.data := new.data || jsonb_build_object(
      'extra', label, 'tags', tags || '["not-year4-knowledge"]'::jsonb);
  end if;
  return new;
end $$;

create trigger tag_qbank_question before insert or update of lo_id, data on public.qbank_questions
  for each row execute function public.tag_from_lo();

commit;
