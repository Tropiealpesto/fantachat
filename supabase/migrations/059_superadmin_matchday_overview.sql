-- Show the real matchday state behind the global superadmin controls.
-- A global matchday is materialized once for every active league competition,
-- so the UI needs an aggregated view instead of guessing from the selected day.

create or replace function public.superadmin_get_matchday_overview(
  p_competition_id uuid,
  p_season_id uuid
)
returns table(
  matchday_number integer,
  status text,
  league_count integer,
  open_league_count integer,
  slot_start timestamp with time zone,
  deadline_end_at timestamp with time zone,
  updated_at timestamp with time zone
)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_app_admin() then
    raise exception 'Solo superadmin';
  end if;

  if not exists (
    select 1
    from public.seasons s
    where s.id = p_season_id
      and s.competition_id = p_competition_id
  ) then
    raise exception 'Stagione non valida per questa competizione';
  end if;

  return query
  select
    m.number as matchday_number,
    case
      when count(*) filter (where m.status = 'open') > 0 then 'open'
      when count(*) filter (where m.status = 'completed') > 0 then 'completed'
      when count(*) filter (where m.status = 'locked') > 0 then 'locked'
      else 'scheduled'
    end as status,
    (
      select count(*)::integer
      from public.league_competitions lc
      where lc.competition_id = p_competition_id
        and lc.season_id = p_season_id
        and lc.status = 'active'
    ) as league_count,
    case
      when count(*) filter (where m.status = 'open') > 0 then (
        select count(*)::integer
        from public.league_competitions lc
        where lc.competition_id = p_competition_id
          and lc.season_id = p_season_id
          and lc.status = 'active'
      )
      else 0
    end as open_league_count,
    min(m.slot_start) as slot_start,
    max(m.deadline_end_at) as deadline_end_at,
    max(m.updated_at) as updated_at
  from public.matchdays m
  where m.season_id = p_season_id
  group by m.number
  order by m.number;
end;
$function$;

revoke execute on function public.superadmin_get_matchday_overview(uuid, uuid) from public, anon;
grant execute on function public.superadmin_get_matchday_overview(uuid, uuid) to authenticated;
