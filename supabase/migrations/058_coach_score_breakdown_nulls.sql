-- Keep unavailable coach inputs distinguishable from real zero values.
-- The score calculation still treats unavailable npxG/possession as zero,
-- but the recap must not present missing provider data as a measured zero.

create or replace function public.get_coach_stats(
  p_league_competition_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_lc record;
  v_result jsonb;
begin
  select league_id, competition_id, season_id, coach_multiplier
    into v_lc
  from public.league_competitions
  where id = p_league_competition_id;

  if v_lc.league_id is null or not public.is_league_member(v_lc.league_id) then
    raise exception 'Accesso negato';
  end if;

  with raw as (
    select
      a.real_coach_id as coach_id,
      rc.name as coach_name,
      rc.image_url,
      rt.name as team_name,
      t.matchday_number,
      t.real_team_id,
      t.goals_for,
      t.goals_against,
      coalesce(
        t.result,
        case
          when t.goals_for > t.goals_against then 'win'
          when t.goals_for < t.goals_against then 'loss'
          when t.goals_for = t.goals_against then 'draw'
          else null
        end
      ) as result,
      case
        when t.goals_against is null then null
        else t.goals_against = 0
      end as clean_sheet,
      t.npxg,
      t.possession,
      case when t.possession is null then null when t.possession <= 1 then t.possession * 100 else t.possession end as possession_pct,
      t.shots_total,
      t.shots_on_target,
      t.shots_off_target,
      t.shots_blocked,
      t.big_chances,
      t.corners
    from public.coach_fixture_assignments a
    join public.team_match_stats t
      on t.fixture_id = a.fixture_id
     and t.real_team_id = a.real_team_id
    join public.real_coaches rc on rc.id = a.real_coach_id
    join public.real_teams rt on rt.id = a.real_team_id
    where a.competition_id = v_lc.competition_id
      and a.season_id = v_lc.season_id
    group by
      a.real_coach_id, rc.name, rc.image_url, rt.name, t.matchday_number, t.real_team_id,
      t.goals_for, t.goals_against, t.result, t.npxg, t.possession,
      t.shots_total, t.shots_on_target, t.shots_off_target, t.shots_blocked,
      t.big_chances, t.corners
  ),
  scored as (
    select
      raw.*,
      case
        when raw.result is null then null
        when raw.result = 'win' then 1
        when raw.result = 'loss' then -1
        else 0
      end::numeric as result_points,
      raw.npxg::numeric as npxg_points,
      case
        when raw.possession_pct is null then null
        when raw.possession_pct >= 60 then 0.5
        else 0
      end::numeric as possession_bonus,
      public.compute_coach_points(raw.result, raw.npxg, raw.possession, v_lc.coach_multiplier) as points
    from raw
  ),
  grouped as (
    select
      coach_id,
      max(coach_name) as coach_name,
      max(image_url) as image_url,
      string_agg(distinct team_name, ' / ' order by team_name) as team_name,
      count(*)::integer as played_count,
      round(sum(points), 2) as total_points,
      round(avg(points), 2) as avg_points,
      round(max(points), 2) as best_points,
      round(min(points), 2) as worst_points,
      count(*) filter (where result = 'win')::integer as wins,
      count(*) filter (where result = 'draw')::integer as draws,
      count(*) filter (where result = 'loss')::integer as losses,
      round(100.0 * count(*) filter (where result = 'win') / nullif(count(*), 0), 2) as win_rate,
      coalesce(sum(goals_for), 0)::integer as goals_for,
      coalesce(sum(goals_against), 0)::integer as goals_against,
      count(*) filter (where clean_sheet is true)::integer as clean_sheets,
      round(avg(npxg), 2) as avg_npxg,
      round(avg(possession_pct), 2) as avg_possession,
      round(avg(shots_total), 2) as avg_shots,
      round(avg(shots_on_target), 2) as avg_shots_on_target,
      max(matchday_number) as last_matchday,
      jsonb_agg(
        jsonb_build_object(
          'matchday_number', matchday_number,
          'points', round(points, 2),
          'result', result,
          'goals_for', goals_for,
          'goals_against', goals_against,
          'clean_sheet', clean_sheet,
          'npxg', npxg,
          'possession', possession_pct,
          'shots_total', shots_total,
          'shots_on_target', shots_on_target,
          'shots_off_target', shots_off_target,
          'shots_blocked', shots_blocked,
          'big_chances', big_chances,
          'corners', corners,
          'breakdown', jsonb_build_object(
            'result', result_points,
            'npxg', npxg_points,
            'possession', possession_bonus
          )
        )
        order by matchday_number
      ) as history
    from scored
    group by coach_id
  ),
  ranked as (
    select grouped.*, row_number() over (order by total_points desc, coach_name) as rank
    from grouped
  )
  select coalesce(jsonb_agg(to_jsonb(ranked) order by rank), '[]'::jsonb)
    into v_result
  from ranked;

  return v_result;
end;
$function$;

revoke execute on function public.get_coach_stats(uuid) from public, anon;
grant execute on function public.get_coach_stats(uuid) to authenticated;
