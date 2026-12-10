-- FantaChat - derive statistics matchday badges from real data availability
--
-- Matchday.status is an operational state and can remain completed/locked even
-- when the statistics import has not produced any player rows yet. The
-- statistics selector must show those days as future/empty instead of green.

create or replace function public.get_player_stats_matchdays(
  p_league_competition_id uuid
)
returns table(
  matchday_number integer,
  status text
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_lc record;
begin
  select competition_id, season_id, league_id
    into v_lc
  from public.league_competitions
  where id = p_league_competition_id;

  if v_lc.league_id is null or not public.is_league_member(v_lc.league_id) then
    raise exception 'Accesso negato';
  end if;

  return query
  select
    md.number,
    case
      when md.status = 'open' then 'open'
      when exists (
        select 1
        from public.player_stats ps
        where ps.competition_id = v_lc.competition_id
          and ps.season_id = v_lc.season_id
          and ps.matchday_number = md.number
      ) then 'completed'
      else 'scheduled'
    end::text
  from public.matchdays md
  where md.season_id = v_lc.season_id
  order by md.number asc;
end;
$function$;

revoke execute on function public.get_player_stats_matchdays(uuid) from public, anon;
grant execute on function public.get_player_stats_matchdays(uuid) to authenticated;
