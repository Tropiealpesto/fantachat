-- FantaChat - show every season matchday in the statistics selector
--
-- Already opened days remain white in the client; scheduled days are shown
-- in the selector as unavailable/future days instead of being hidden.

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
  select md.number, md.status
  from public.matchdays md
  where md.season_id = v_lc.season_id
  order by md.number asc;
end;
$function$;

revoke execute on function public.get_player_stats_matchdays(uuid) from public, anon;
grant execute on function public.get_player_stats_matchdays(uuid) to authenticated;
