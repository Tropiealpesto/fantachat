-- Require an explicit finalization before the next matchday can be opened.

create or replace function public.superadmin_open_matchday_for_competition(
  p_competition_id uuid,
  p_season_id uuid,
  p_number integer,
  p_start_at timestamp with time zone default now()
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_matchday_id uuid;
  v_slots integer;
  v_slot_start timestamp with time zone;
  v_slot_cutoff timestamp with time zone;
  v_submission_deadline timestamp with time zone;
  v_open_number integer;
  v_previous_status text;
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

  if p_number is null or p_number < 1 then
    raise exception 'Numero giornata non valido';
  end if;

  select max(number)
    into v_open_number
  from public.matchdays
  where season_id = p_season_id
    and status = 'open';

  if v_open_number is not null then
    raise exception 'Devi prima chiudere la giornata % prima di aprire la giornata %', v_open_number, p_number;
  end if;

  if p_number > 1 then
    select status
      into v_previous_status
    from public.matchdays
    where season_id = p_season_id
      and number = p_number - 1
    limit 1;

    if v_previous_status is null then
      raise exception 'Devi prima creare e chiudere la giornata % prima di aprire la giornata %', p_number - 1, p_number;
    end if;

    if v_previous_status not in ('completed', 'locked', 'closed') then
      raise exception 'Devi prima chiudere la giornata % prima di aprire la giornata %', p_number - 1, p_number;
    end if;
  end if;

  v_submission_deadline := p_start_at;
  v_slot_cutoff := p_start_at - interval '1 hour';

  select id
    into v_matchday_id
  from public.matchdays
  where season_id = p_season_id
    and number = p_number
  limit 1;

  if v_matchday_id is null then
    insert into public.matchdays(season_id, number, status, slot_end, deadline_end_at, updated_at)
    values(p_season_id, p_number, 'open', v_slot_cutoff, v_submission_deadline, now())
    returning id into v_matchday_id;
  else
    update public.matchdays
    set status = 'open',
        slot_end = v_slot_cutoff,
        deadline_end_at = v_submission_deadline,
        updated_at = now()
    where id = v_matchday_id;
  end if;

  v_slots := public.superadmin_generate_lineup_slots(v_matchday_id, null, p_start_at);

  select slot_start
    into v_slot_start
  from public.matchdays
  where id = v_matchday_id;

  insert into public.messages(league_id, league_competition_id, matchday_id, user_id, content, kind)
  select lc.league_id, lc.id, v_matchday_id, null, 'Aperta giornata ' || p_number, 'matchday'
  from public.league_competitions lc
  where lc.competition_id = p_competition_id
    and lc.season_id = p_season_id
    and lc.status = 'active';

  return 'Giornata ' || p_number || ' aperta. Prima partita: ' || to_char(p_start_at, 'DD/MM HH24:MI') || '. Fine slot: ' || to_char(v_slot_cutoff, 'DD/MM HH24:MI') || '. Chiusura formazioni: ' || to_char(v_submission_deadline, 'DD/MM HH24:MI') || '. Primo slot: ' || coalesce(to_char(v_slot_start, 'DD/MM HH24:MI'), '-') || '. Slot creati: ' || v_slots;
end;
$function$;

create or replace function public.superadmin_close_matchday_for_competition(
  p_competition_id uuid,
  p_season_id uuid,
  p_number integer
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_matchday_id uuid;
  v_lc record;
  v_recalcs integer := 0;
  v_status text;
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

  select id, status
    into v_matchday_id, v_status
  from public.matchdays
  where season_id = p_season_id
    and number = p_number
  limit 1;

  if v_matchday_id is null then
    raise exception 'La giornata % non è stata creata', p_number;
  end if;

  if v_status <> 'open' then
    raise exception 'La giornata % non è in corso o è già stata chiusa', p_number;
  end if;

  for v_lc in
    select id
    from public.league_competitions
    where competition_id = p_competition_id
      and season_id = p_season_id
      and status = 'active'
  loop
    perform public.recalc_competition_matchday(v_lc.id, v_matchday_id);
    v_recalcs := v_recalcs + 1;
  end loop;

  update public.matchdays
  set status = 'locked',
      updated_at = now()
  where id = v_matchday_id;

  return 'Giornata ' || p_number || ' chiusa. Leghe ricalcolate: ' || v_recalcs;
end;
$function$;

revoke execute on function public.superadmin_open_matchday_for_competition(uuid, uuid, integer, timestamp with time zone) from public, anon;
revoke execute on function public.superadmin_close_matchday_for_competition(uuid, uuid, integer) from public, anon;

grant execute on function public.superadmin_open_matchday_for_competition(uuid, uuid, integer, timestamp with time zone) to authenticated;
grant execute on function public.superadmin_close_matchday_for_competition(uuid, uuid, integer) to authenticated;
