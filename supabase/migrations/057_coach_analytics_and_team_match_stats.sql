-- FantaChat - coach analytics and team performance by fixture
--
-- Team performance belongs to a fixture. Coach history is assigned at the
-- same granularity so a mid-season change never rewrites past data.

alter table public.real_coaches
  drop constraint if exists real_coaches_competition_id_real_team_id_key;

create table if not exists public.team_match_stats (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references public.competitions(id) on delete cascade,
  season_id uuid not null references public.seasons(id) on delete cascade,
  fixture_id uuid not null references public.fixtures(id) on delete cascade,
  sportmonks_fixture_id bigint,
  matchday_number integer not null,
  real_team_id uuid not null references public.real_teams(id) on delete cascade,
  goals_for integer,
  goals_against integer,
  result text check (result is null or result in ('win', 'draw', 'loss')),
  clean_sheet boolean,
  npxg numeric,
  possession numeric,
  shots_total integer,
  shots_on_target integer,
  shots_off_target integer,
  shots_blocked integer,
  big_chances integer,
  corners integer,
  source text not null default 'manual',
  updated_at timestamp with time zone not null default now(),
  unique (fixture_id, real_team_id)
);

create table if not exists public.coach_fixture_assignments (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references public.competitions(id) on delete cascade,
  season_id uuid not null references public.seasons(id) on delete cascade,
  fixture_id uuid not null references public.fixtures(id) on delete cascade,
  sportmonks_fixture_id bigint,
  matchday_number integer not null,
  real_team_id uuid not null references public.real_teams(id) on delete cascade,
  real_coach_id uuid not null references public.real_coaches(id) on delete restrict,
  source text not null default 'manual',
  updated_at timestamp with time zone not null default now(),
  unique (fixture_id, real_team_id)
);

-- Repair tables created by an earlier partial attempt.
do $repair$
begin
  if to_regclass('public.team_match_stats') is not null then
    alter table public.team_match_stats
      add column if not exists competition_id uuid,
      add column if not exists season_id uuid,
      add column if not exists fixture_id uuid,
      add column if not exists sportmonks_fixture_id bigint,
      add column if not exists matchday_number integer,
      add column if not exists real_team_id uuid,
      add column if not exists goals_for integer,
      add column if not exists goals_against integer,
      add column if not exists result text,
      add column if not exists clean_sheet boolean,
      add column if not exists npxg numeric,
      add column if not exists possession numeric,
      add column if not exists shots_total integer,
      add column if not exists shots_on_target integer,
      add column if not exists shots_off_target integer,
      add column if not exists shots_blocked integer,
      add column if not exists big_chances integer,
      add column if not exists corners integer,
      add column if not exists source text,
      add column if not exists updated_at timestamp with time zone;
  end if;

  if to_regclass('public.coach_fixture_assignments') is not null then
    alter table public.coach_fixture_assignments
      add column if not exists competition_id uuid,
      add column if not exists season_id uuid,
      add column if not exists fixture_id uuid,
      add column if not exists sportmonks_fixture_id bigint,
      add column if not exists matchday_number integer,
      add column if not exists real_team_id uuid,
      add column if not exists real_coach_id uuid,
      add column if not exists source text,
      add column if not exists updated_at timestamp with time zone;
  end if;
end
$repair$;

create unique index if not exists team_match_stats_fixture_team_uidx
  on public.team_match_stats(fixture_id, real_team_id);

create unique index if not exists coach_fixture_assignments_fixture_team_uidx
  on public.coach_fixture_assignments(fixture_id, real_team_id);

create index if not exists team_match_stats_lookup_idx
  on public.team_match_stats(competition_id, season_id, matchday_number, real_team_id);

create index if not exists team_match_stats_fixture_idx
  on public.team_match_stats(fixture_id, real_team_id);

create index if not exists coach_fixture_assignments_coach_idx
  on public.coach_fixture_assignments(competition_id, season_id, real_coach_id, matchday_number);

create index if not exists coach_fixture_assignments_team_idx
  on public.coach_fixture_assignments(competition_id, season_id, real_team_id, matchday_number);

alter table public.team_match_stats enable row level security;
alter table public.coach_fixture_assignments enable row level security;

-- Preserve the data already imported before this migration. Historical rows
-- without a fixture id are matched to the only fixture for that team/day when
-- possible; new imports always use the exact fixture id.
insert into public.team_match_stats (
  competition_id,
  season_id,
  fixture_id,
  sportmonks_fixture_id,
  matchday_number,
  real_team_id,
  goals_for,
  goals_against,
  result,
  clean_sheet,
  npxg,
  possession,
  source,
  updated_at
)
select
  cs.competition_id,
  cs.season_id,
  f.id,
  f.sportmonks_id,
  cs.matchday_number,
  cs.real_team_id,
  case when f.home_team_id = cs.real_team_id then f.home_score else f.away_score end,
  case when f.home_team_id = cs.real_team_id then f.away_score else f.home_score end,
  cs.result,
  case
    when f.home_score is null or f.away_score is null then null
    when case when f.home_team_id = cs.real_team_id then f.away_score else f.home_score end = 0 then true
    else false
  end,
  cs.npxg,
  cs.possession,
  'legacy_backfill',
  coalesce(cs.updated_at, now())
from public.coach_stats cs
join lateral (
  select f.*
  from public.fixtures f
  where f.competition_id = cs.competition_id
    and f.season_id = cs.season_id
    and (
      (cs.sportmonks_fixture_id is not null and f.sportmonks_id = cs.sportmonks_fixture_id)
      or (
        cs.sportmonks_fixture_id is null
        and f.matchday_number = cs.matchday_number
        and (f.home_team_id = cs.real_team_id or f.away_team_id = cs.real_team_id)
      )
    )
  order by case when cs.sportmonks_fixture_id is not null and f.sportmonks_id = cs.sportmonks_fixture_id then 0 else 1 end, f.id
  limit 1
) f on true
on conflict (fixture_id, real_team_id) do update
set sportmonks_fixture_id = excluded.sportmonks_fixture_id,
    goals_for = coalesce(excluded.goals_for, public.team_match_stats.goals_for),
    goals_against = coalesce(excluded.goals_against, public.team_match_stats.goals_against),
    result = coalesce(excluded.result, public.team_match_stats.result),
    clean_sheet = coalesce(excluded.clean_sheet, public.team_match_stats.clean_sheet),
    npxg = coalesce(excluded.npxg, public.team_match_stats.npxg),
    possession = coalesce(excluded.possession, public.team_match_stats.possession),
    updated_at = greatest(public.team_match_stats.updated_at, excluded.updated_at);

insert into public.coach_fixture_assignments (
  competition_id,
  season_id,
  fixture_id,
  sportmonks_fixture_id,
  matchday_number,
  real_team_id,
  real_coach_id,
  source,
  updated_at
)
select
  t.competition_id,
  t.season_id,
  t.fixture_id,
  t.sportmonks_fixture_id,
  t.matchday_number,
  t.real_team_id,
  rc.id,
  'legacy_backfill',
  now()
from public.team_match_stats t
join lateral (
  select rc.id
  from public.real_coaches rc
  where rc.competition_id = t.competition_id
    and rc.real_team_id = t.real_team_id
  order by rc.active desc, rc.created_at desc
  limit 1
) rc on true
where not exists (
  select 1
  from public.coach_fixture_assignments a
  where a.fixture_id = t.fixture_id
    and a.real_team_id = t.real_team_id
);

create or replace function public.superadmin_upsert_coach(
  p_competition_id uuid,
  p_real_team_id uuid,
  p_name text,
  p_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  if not public.is_app_admin() then
    raise exception 'Solo superadmin';
  end if;

  select id
    into v_id
  from public.real_coaches
  where competition_id = p_competition_id
    and real_team_id = p_real_team_id
    and lower(trim(name)) = lower(trim(p_name))
  order by created_at desc
  limit 1;

  if v_id is null then
    insert into public.real_coaches(competition_id, real_team_id, name, active)
    values(p_competition_id, p_real_team_id, trim(p_name), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.real_coaches
    set name = trim(p_name),
        active = coalesce(p_active, true)
    where id = v_id;
  end if;

  if coalesce(p_active, true) then
    update public.real_coaches
    set active = false
    where competition_id = p_competition_id
      and real_team_id = p_real_team_id
      and id <> v_id;
  end if;

  return v_id;
end;
$function$;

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
      case raw.result when 'win' then 1 when 'loss' then -1 else 0 end::numeric as result_points,
      coalesce(raw.npxg, 0)::numeric as npxg_points,
      case when coalesce(raw.possession_pct, 0) >= 60 then 0.5 else 0 end::numeric as possession_bonus,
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

revoke execute on function public.superadmin_upsert_coach(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.superadmin_upsert_coach(uuid, uuid, text, boolean) to authenticated;
