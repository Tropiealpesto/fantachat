import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";

const SPORTMONKS_SERIE_A_ID = 384;
const SERIE_A_SLUG = "serie-a";
const SPORTMONKS_BASE_URL = "https://api.sportmonks.com/v3/football";

const STAT_TYPES = {
  goals: ["Goals"],
  assists: ["Assists"],
  yellow: ["Yellowcards", "Yellow Cards"],
  red: ["Redcards", "Red Cards"],
  penMissed: ["Penalty Missed", "Penalties Missed"],
  penSaved: ["Penalty Saved", "Penalties Saved"],
  xg: ["Expected Goals (xG)", "Expected Goals"],
  xa: ["Expected Assists (xA)", "Expected Assists"],
  npxg: ["Non-Penalty Expected Goals", "Non Penalty Expected Goals", "Non-Penalty xG", "Non Penalty xG", "npxG", "NPxG"],
  passesCompleted: ["Accurate Passes", "Successful Passes"],
  passAccuracy: ["Accurate Passes Percentage", "Successful Passes Percentage"],
  tackles: ["Tackles"],
  interceptions: ["Interceptions"],
  saves: ["Saves"],
  possession: ["Ball Possession %", "Possession", "Ball Possession"],
  shotsTotal: ["Total Shots", "Shots Total", "Total shots"],
  shotsOnTarget: ["Shots On Target", "On Target", "Shots on Target", "Shots on target"],
  shotsOffTarget: ["Shots Off Target", "Off Target", "Shots off Target"],
  shotsBlocked: ["Blocked Shots", "Shots Blocked", "Blocked shots"],
  bigChances: ["Big Chances Created", "Big Chances"],
  corners: ["Corner Kicks", "Corners"],
};

function readLocalEnv(path) {
  if (!existsSync(path)) return {};

  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      })
  );
}

const env = { ...readLocalEnv(resolve(process.cwd(), ".env.local")), ...process.env };

function supabaseJwtRole(key) {
  try {
    const payload = JSON.parse(Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8"));
    return payload.role ?? null;
  } catch {
    return null;
  }
}

let supabase = null;

function ensureRuntimeEnv() {
  for (const key of ["SPORTMONKS_API_TOKEN", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    if (!env[key]) {
      throw new Error(`Manca ${key}. Aggiungila nelle Environment Variables di Vercel e redeploya.`);
    }
  }

  if (supabaseJwtRole(env.SUPABASE_SERVICE_ROLE_KEY) !== "service_role") {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY non sembra una service role key valida.");
  }

  if (!supabase) {
    supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
  }
}

let selectedMatchday = 0;
let fixturesWindowHoursBefore = null;
let fixturesWindowHoursAfter = null;
let statsWindowHoursBefore = 8;
let statsWindowHoursAfter = 3;
let expectedLineupsWindowHours = 72;

async function sportmonks(path, params = {}) {
  const url = new URL(SPORTMONKS_BASE_URL + path);
  url.searchParams.set("api_token", env.SPORTMONKS_API_TOKEN);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, value);
    }
  }

  const response = await fetch(url);
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      `Sportmonks ${response.status} ${path}: ${JSON.stringify(body.errors ?? body.message ?? body)}`
    );
  }

  return body.data;
}

async function selectOne(table, lookup, columns = "*") {
  let query = supabase.from(table).select(columns).limit(1);
  for (const [key, value] of Object.entries(lookup)) {
    query = value === null ? query.is(key, null) : query.eq(key, value);
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(`${table} select: ${error.message}`);
  return data;
}

async function updateById(table, id, values, columns = "*") {
  const { data, error } = await supabase.from(table).update(values).eq("id", id).select(columns).single();
  if (error) throw new Error(`${table} update: ${error.message}`);
  return data;
}

async function insertOne(table, values, columns = "*") {
  const { data, error } = await supabase.from(table).insert(values).select(columns).single();
  if (error) throw new Error(`${table} insert: ${error.message}`);
  return data;
}

async function upsertByLookup(table, lookup, values, columns = "*") {
  const existing = await selectOne(table, lookup, "id");
  if (existing?.id) return updateById(table, existing.id, values, columns);
  return insertOne(table, { ...lookup, ...values }, columns);
}

async function selectAll(table, lookup, columns = "*") {
  let from = 0;
  const pageSize = 1000;
  const rows = [];

  while (true) {
    let query = supabase.from(table).select(columns).range(from, from + pageSize - 1);
    for (const [key, value] of Object.entries(lookup)) query = query.eq(key, value);

    const { data, error } = await query;
    if (error) throw new Error(`${table} select: ${error.message}`);

    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

function chunks(values, size = 100) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

async function mapWithConcurrency(values, concurrency, worker) {
  const results = new Array(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      results[index] = await worker(values[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

async function updateRowsByIds(table, ids, values) {
  if (!ids.length) return 0;

  let count = 0;
  for (const batch of chunks(ids)) {
    const { data, error } = await supabase.from(table).update(values).in("id", batch).select("id");
    if (error) throw new Error(`${table} update: ${error.message}`);
    count += data?.length ?? 0;
  }

  return count;
}

async function updateRowsByColumn(table, column, valuesToMatch, values, extraLookup = {}) {
  if (!valuesToMatch.length) return 0;

  let count = 0;
  for (const batch of chunks(valuesToMatch)) {
    let query = supabase.from(table).update(values).in(column, batch).select("id");
    for (const [key, value] of Object.entries(extraLookup)) query = query.eq(key, value);

    const { data, error } = await query;
    if (error) throw new Error(`${table} update: ${error.message}`);
    count += data?.length ?? 0;
  }

  return count;
}

async function optionalUpdateRowsByColumn(table, column, valuesToMatch, values, extraLookup = {}) {
  try {
    return await updateRowsByColumn(table, column, valuesToMatch, values, extraLookup);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("schema cache") || message.includes("does not exist")) return 0;
    throw error;
  }
}

function flattenFixtures(scheduleRows) {
  const fixtures = [];

  for (const stage of scheduleRows ?? []) {
    for (const round of stage.rounds ?? []) {
      for (const fixture of round.fixtures ?? []) {
        fixtures.push({
          ...fixture,
          stage_name: stage.name ?? null,
          round_name: round.name ?? null,
        });
      }
    }
  }

  return fixtures;
}

function roleFromPosition(position) {
  const name = String(position?.developer_name ?? position?.code ?? position?.name ?? "").toLowerCase();
  if (name.includes("defender")) return "D";
  if (name.includes("midfielder")) return "C";
  if (name.includes("attacker") || name.includes("forward")) return "A";
  return null;
}

function roleFromPositionId(positionId) {
  const id = Number(positionId);
  if (id === 24) return "P";
  if (id === 25) return "D";
  if (id === 26) return "C";
  if (id === 27) return "A";
  return null;
}

function scoreForParticipant(fixture, participantId) {
  return fixture.scores?.find(
    (score) => score.participant_id === participantId && score.description === "CURRENT"
  )?.score?.goals ?? null;
}

function participantByLocation(fixture, location) {
  return fixture.participants?.find((team) => team.meta?.location === location);
}

function fixtureStatus(stateId) {
  const id = Number(stateId);
  if (id === 1) return "scheduled";
  if (id === 2 || id === 3 || id === 22) return "live";
  if (id >= 5) return "completed";
  return "scheduled";
}

function matchdayNumber(fixture) {
  const source = String(fixture.round_name ?? fixture.round?.name ?? "");
  const match = source.match(/(\d+)(?!.*\d)/);
  const parsed = Number.parseInt(match?.[1] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function normalizeStatName(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\-/]+/g, " ")
    .replace(/[()%]/g, " ")
    .replace(/\s+/g, " ");
}

function statNames(detail) {
  return [
    detail.type?.name,
    detail.type?.developer_name,
    detail.type?.code,
  ].map(normalizeStatName).filter(Boolean);
}

function numericStatValue(value) {
  return nullableNumericStatValue(value) ?? 0;
}

function nullableNumericStatValue(value) {
  let raw = value;
  if (raw && typeof raw === "object") {
    raw = raw.value ?? raw.number ?? raw.total ?? raw.amount ?? raw.display ?? raw.display_value;
  }
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const parsed = Number(String(raw ?? "").replace("%", "").replace(",", ".").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function statRawValue(detail) {
  return detail?.data?.value ?? detail?.value ?? detail?.data?.number ?? detail?.data?.total ?? null;
}

function statParticipantId(stat) {
  return stat?.participant_id
    ?? stat?.participant?.id
    ?? stat?.participant?.participant_id
    ?? stat?.team_id
    ?? stat?.team?.id
    ?? null;
}

function statValue(details, names, options = {}) {
  const wanted = names.map(normalizeStatName);
  const excluded = (options.exclude ?? []).map(normalizeStatName);
  const exact = Boolean(options.exact);
  const rows = (details ?? []).filter((detail) => {
    const types = statNames(detail);
    if (types.length === 0) return false;
    if (excluded.some((name) => types.some((type) => type === name || type.includes(name)))) return false;
    if (exact) return wanted.some((name) => types.some((type) => type === name));
    return wanted.some((name) => types.some((type) => type === name || type.includes(name)));
  });

  const found =
    rows.find((detail) => {
      const types = statNames(detail);
      return wanted.some((name) => types.some((type) => type === name));
    }) ?? rows[0];

  return numericStatValue(statRawValue(found));
}

export function intStatValue(details, names, options = {}) {
  return Math.trunc(Math.max(0, statValue(details, names, options)));
}

function eventCount(events, playerId, names) {
  const wanted = names.map((name) => name.toLowerCase());
  return (events ?? []).filter((event) => {
    if (event.player_id !== playerId) return false;
    const type = String(event.type?.name ?? event.type?.developer_name ?? event.info ?? "").toLowerCase();
    return wanted.some((name) => type === name || type.includes(name));
  }).length;
}

function teamStatValue(statistics, participantId, names, options = {}) {
  const wanted = names.map(normalizeStatName);
  const excluded = (options.exclude ?? []).map(normalizeStatName);
  const rows = (statistics ?? []).filter((stat) => {
    if (Number(statParticipantId(stat)) !== Number(participantId)) return false;
    const types = statNames(stat);
    if (types.length === 0) return false;
    if (excluded.some((name) => types.some((type) => type === name || type.includes(name)))) return false;
    return wanted.some((name) => types.some((type) => type === name || type.includes(name)));
  });

  const found =
    rows.find((stat) => {
      const types = statNames(stat);
      return wanted.some((name) => types.some((type) => type === name));
    }) ?? rows[0];

  return numericStatValue(statRawValue(found));
}

function teamIntStatValue(statistics, participantId, names, options = {}) {
  return Math.trunc(Math.max(0, teamStatValue(statistics, participantId, names, options)));
}

function nullableTeamStatValue(statistics, participantId, names, options = {}) {
  const wanted = names.map(normalizeStatName);
  const excluded = (options.exclude ?? []).map(normalizeStatName);
  const rows = (statistics ?? []).filter((stat) => {
    if (Number(statParticipantId(stat)) !== Number(participantId)) return false;
    const types = statNames(stat);
    if (types.length === 0) return false;
    if (excluded.some((name) => types.some((type) => type === name || type.includes(name)))) return false;
    return wanted.some((name) => types.some((type) => type === name || type.includes(name)));
  });

  if (!rows.length) return null;
  const found = rows.find((stat) => {
    const types = statNames(stat);
    return wanted.some((name) => types.some((type) => type === name));
  }) ?? rows[0];
  return nullableNumericStatValue(statRawValue(found));
}

function expectedStatValue(detail, participantId, names) {
  const wanted = names.map(normalizeStatName);
  const expectedRows = [
    ...(Array.isArray(detail?.expected) ? detail.expected : []),
    ...(Array.isArray(detail?.xGFixture?.expected) ? detail.xGFixture.expected : []),
  ];
  const rows = expectedRows.filter((stat) => {
    if (Number(statParticipantId(stat)) !== Number(participantId)) return false;
    const types = [
      stat.type?.name,
      stat.type?.developer_name,
      stat.type?.code,
      stat.type_name,
      stat.type_code,
    ].map(normalizeStatName).filter(Boolean);
    return wanted.some((name) => types.some((type) => type === name || type.includes(name)));
  });
  const found = rows[0];
  return nullableNumericStatValue(statRawValue(found));
}

function displayName(person) {
  return person?.display_name ?? person?.common_name ?? person?.name ?? [person?.firstname, person?.lastname].filter(Boolean).join(" ");
}

function imageUrl(...values) {
  const value = values.find((item) => typeof item === "string" && item.trim());
  if (!value || /\/placeholder\.png$/i.test(value)) return null;
  return value;
}

function coachForParticipant(detail, participantId) {
  const rows = Array.isArray(detail?.coaches) ? detail.coaches : [];
  const teamRows = rows.filter((candidate) => {
    const teamId = candidate?.team_id ?? candidate?.participant_id ?? candidate?.team?.id ?? candidate?.participant?.id;
    return Number(teamId) === Number(participantId);
  });
  const fixtureDate = parseSportmonksDate(detail?.starting_at)?.getTime() ?? NaN;
  const item = teamRows.find((candidate) => {
    const start = candidate?.start ? new Date(`${candidate.start}T00:00:00Z`).getTime() : -Infinity;
    const end = candidate?.end ? new Date(`${candidate.end}T23:59:59Z`).getTime() : Infinity;
    return Number.isFinite(fixtureDate) && fixtureDate >= start && fixtureDate <= end;
  }) ?? teamRows.find((candidate) => candidate?.active) ?? teamRows[0];
  if (!item) return null;

  const coach = item.coach ?? item.manager ?? item;
  const id = coach?.id ?? item.coach_id ?? item.manager_id;
  const name = displayName(coach);
  if (!id || !name) return null;

  return {
    sportmonks_id: Number(id),
    name,
    image_url: imageUrl(coach.image_path, item.image_path),
  };
}

async function ensureSerieA() {
  const league = await sportmonks(`/leagues/${SPORTMONKS_SERIE_A_ID}`, {
    include: "currentSeason;seasons",
  });

  const currentSeason = league.currentseason ?? league.seasons?.find((season) => season.is_current);
  if (!currentSeason?.id) throw new Error("Sportmonks non ha restituito la stagione corrente della Serie A.");

  const competition = await upsertByLookup(
    "competitions",
    { slug: SERIE_A_SLUG },
    {
      name: "Serie A",
      type: "campionato",
      default_total_matchdays: 38,
      theme_key: "campionato",
      active: true,
      sportmonks_league_id: league.id,
    },
    "id,name,slug,sportmonks_league_id"
  );

  const season = await upsertByLookup(
    "seasons",
    { competition_id: competition.id, sportmonks_id: currentSeason.id },
    {
      name: currentSeason.name ?? "Stagione corrente",
      total_matchdays: 38,
      active: true,
    },
    "id,name,sportmonks_id"
  );

  return { league, competition, season };
}

async function importTeamsPlayersAndCoaches(competition, season) {
  const teams = await sportmonks(`/teams/seasons/${season.sportmonks_id}`, {
    include: "coaches.coach;players.player;players.position",
    per_page: "50",
  });

  const currentSportmonksTeamIds = new Set();
  const currentSportmonksPlayerIds = new Set();
  const currentSportmonksCoachIds = new Set();

  let teamCount = 0;
  let playerCount = 0;
  let keeperCount = 0;
  let coachCount = 0;

  for (const team of teams ?? []) {
    if (team.id) currentSportmonksTeamIds.add(Number(team.id));

    const realTeam = await upsertByLookup(
      "real_teams",
      { competition_id: competition.id, sportmonks_id: team.id },
      {
        name: team.name,
        country: "Italia",
        logo_url: imageUrl(team.image_path),
        short_code: team.short_code ?? null,
        active: true,
      },
      "id,name,sportmonks_id"
    );

    await upsertByLookup(
      "competition_real_teams",
      { competition_id: competition.id, real_team_id: realTeam.id },
      { active: true },
      "id"
    ).catch(() => null);

    teamCount += 1;

    await upsertByLookup(
      "real_players",
      {
        competition_id: competition.id,
        real_team_id: realTeam.id,
        role: "P",
        source: "sportmonks_team_keeper",
      },
      {
        name: team.name,
        team: team.name,
        active: true,
        sportmonks_id: null,
        sportmonks_team_id: team.id,
        sportmonks_position_id: 24,
        sportmonks_detailed_position_id: null,
        image_url: imageUrl(team.image_path),
      },
      "id"
    );
    keeperCount += 1;

    for (const squadPlayer of team.players ?? []) {
      const role = roleFromPosition(squadPlayer.position);
      const player = squadPlayer.player;
      const name = displayName(player);

      if (!role || !player?.id || !name) continue;
      currentSportmonksPlayerIds.add(Number(player.id));

      const realPlayer = await upsertByLookup(
        "real_players",
        { competition_id: competition.id, sportmonks_id: player.id },
        {
          name,
          role,
          team: team.name,
          active: true,
          real_team_id: realTeam.id,
          sportmonks_team_id: team.id,
          sportmonks_position_id: squadPlayer.position_id ?? player.position_id ?? null,
          sportmonks_detailed_position_id: squadPlayer.detailed_position_id ?? player.detailed_position_id ?? null,
          image_url: imageUrl(player.image_path, squadPlayer.image_path),
          source: "sportmonks_player",
        },
        "id"
      );

      await upsertByLookup(
        "competition_players",
        { competition_id: competition.id, real_player_id: realPlayer.id },
        { active: true },
        "id"
      ).catch(() => null);

      playerCount += 1;
    }

    const activeCoach = (team.coaches ?? []).find((item) => item.active) ?? team.coaches?.[0];
    const coach = activeCoach?.coach;
    const coachName = displayName(coach);

    if (coach?.id && coachName) {
      currentSportmonksCoachIds.add(Number(coach.id));
      await upsertByLookup(
        "real_coaches",
        { competition_id: competition.id, sportmonks_id: coach.id },
        {
          real_team_id: realTeam.id,
          name: coachName,
          active: true,
          sportmonks_id: coach.id,
          sportmonks_team_id: team.id,
          image_url: imageUrl(coach.image_path, activeCoach.image_path),
        },
        "id"
      );
      coachCount += 1;
    }
  }

  const deactivated = await deactivateMissingCatalogRows(competition, {
    sportmonksTeamIds: currentSportmonksTeamIds,
    sportmonksPlayerIds: currentSportmonksPlayerIds,
    sportmonksCoachIds: currentSportmonksCoachIds,
  });

  return { teamCount, playerCount, keeperCount, coachCount, deactivated };
}

async function deactivateMissingCatalogRows(competition, current) {
  const activeTeams = await selectAll(
    "real_teams",
    { competition_id: competition.id, active: true },
    "id,sportmonks_id"
  );
  const inactiveTeamIds = activeTeams
    .filter((team) => team.sportmonks_id && !current.sportmonksTeamIds.has(Number(team.sportmonks_id)))
    .map((team) => team.id);

  const activePlayers = await selectAll(
    "real_players",
    { competition_id: competition.id, source: "sportmonks_player", active: true },
    "id,sportmonks_id"
  );
  const inactivePlayerIds = activePlayers
    .filter((player) => player.sportmonks_id && !current.sportmonksPlayerIds.has(Number(player.sportmonks_id)))
    .map((player) => player.id);

  const activeKeepers = await selectAll(
    "real_players",
    { competition_id: competition.id, source: "sportmonks_team_keeper", active: true },
    "id,sportmonks_team_id"
  );
  const inactiveKeeperIds = activeKeepers
    .filter((keeper) => keeper.sportmonks_team_id && !current.sportmonksTeamIds.has(Number(keeper.sportmonks_team_id)))
    .map((keeper) => keeper.id);

  const activeCoaches = await selectAll(
    "real_coaches",
    { competition_id: competition.id, active: true },
    "id,sportmonks_id"
  );
  const inactiveCoachIds = activeCoaches
    .filter((coach) => coach.sportmonks_id && !current.sportmonksCoachIds.has(Number(coach.sportmonks_id)))
    .map((coach) => coach.id);

  const realPlayers = await updateRowsByIds("real_players", [...inactivePlayerIds, ...inactiveKeeperIds], {
    active: false,
  });
  const competitionPlayers = await optionalUpdateRowsByColumn(
    "competition_players",
    "real_player_id",
    [...inactivePlayerIds, ...inactiveKeeperIds],
    { active: false },
    { competition_id: competition.id }
  );
  const realTeams = await updateRowsByIds("real_teams", inactiveTeamIds, { active: false });
  const competitionTeams = await optionalUpdateRowsByColumn(
    "competition_real_teams",
    "real_team_id",
    inactiveTeamIds,
    { active: false },
    { competition_id: competition.id }
  );
  const realCoaches = await updateRowsByIds("real_coaches", inactiveCoachIds, { active: false });

  return { realPlayers, competitionPlayers, realTeams, competitionTeams, realCoaches };
}

async function getOrCreateMatchday(seasonId, number) {
  const existing = await selectOne("matchdays", { season_id: seasonId, number }, "id,number,status");
  if (existing?.id) return existing;

  return insertOne(
    "matchdays",
    { season_id: seasonId, number, status: "scheduled" },
    "id,number,status"
  );
}

function parseSportmonksDate(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const normalized = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw)
    ? raw
    : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date : null;
}

async function importFixtures(competition, season, options = {}) {
  const schedule = await sportmonks(`/schedules/seasons/${season.sportmonks_id}`);
  let fixtures = flattenFixtures(schedule).filter((fixture) => matchdayNumber(fixture));

  const matchday = Number(options.matchday ?? 0);
  const from = options.from ? new Date(options.from) : null;
  const to = options.to ? new Date(options.to) : null;

  if (matchday > 0) {
    fixtures = fixtures.filter((fixture) => matchdayNumber(fixture) === matchday);
  } else if (from || to) {
    fixtures = fixtures.filter((fixture) => {
      const startsAt = parseSportmonksDate(fixture.starting_at);
      if (!startsAt) return false;
      return (!from || startsAt >= from) && (!to || startsAt <= to);
    });
  }

  let fixtureCount = 0;

  for (const fixture of fixtures) {
    const number = matchdayNumber(fixture);
    await getOrCreateMatchday(season.id, number);

    const home = participantByLocation(fixture, "home");
    const away = participantByLocation(fixture, "away");
    if (!home?.id || !away?.id) continue;

    const homeTeam = await selectOne("real_teams", {
      competition_id: competition.id,
      sportmonks_id: home.id,
    }, "id");
    const awayTeam = await selectOne("real_teams", {
      competition_id: competition.id,
      sportmonks_id: away.id,
    }, "id");

    if (!homeTeam?.id || !awayTeam?.id) continue;

    await upsertByLookup(
      "fixtures",
      { competition_id: competition.id, season_id: season.id, sportmonks_id: fixture.id },
      {
        matchday_number: number,
        home_team_id: homeTeam.id,
        away_team_id: awayTeam.id,
        starts_at: fixture.starting_at ? new Date(`${fixture.starting_at}Z`).toISOString() : null,
        status: fixtureStatus(fixture.state_id),
        sportmonks_state_id: fixture.state_id ?? null,
        home_score: scoreForParticipant(fixture, home.id),
        away_score: scoreForParticipant(fixture, away.id),
        result_info: fixture.result_info ?? null,
        name: fixture.name ?? `${home.name} vs ${away.name}`,
        updated_at: new Date().toISOString(),
      },
      "id"
    );

    fixtureCount += 1;
  }

  return { fixtureCount };
}

async function findTeamBySportmonks(competitionId, sportmonksTeamId) {
  if (sportmonksTeamId == null) return null;
  return selectOne("real_teams", { competition_id: competitionId, sportmonks_id: sportmonksTeamId }, "id,name");
}

async function resolveCoachForFixture(competition, realTeam, participantId, detail) {
  const providerCoach = coachForParticipant(detail, participantId);

  if (providerCoach?.sportmonks_id && providerCoach.name) {
    const existing = await selectOne(
      "real_coaches",
      { competition_id: competition.id, sportmonks_id: providerCoach.sportmonks_id },
      "id,real_team_id,sportmonks_id,active"
    );
    const values = {
      real_team_id: realTeam.id,
      name: providerCoach.name,
      sportmonks_team_id: participantId,
      image_url: providerCoach.image_url,
    };

    if (existing?.id) return updateById("real_coaches", existing.id, values, "id,real_team_id,sportmonks_id,active");

    return insertOne(
      "real_coaches",
      {
        competition_id: competition.id,
        ...values,
        sportmonks_id: providerCoach.sportmonks_id,
        active: false,
      },
      "id,real_team_id,sportmonks_id,active"
    );
  }

  return selectOne(
    "real_coaches",
    { competition_id: competition.id, real_team_id: realTeam.id, active: true },
    "id,real_team_id,sportmonks_id"
  );
}

async function findPlayerBySportmonks(competitionId, sportmonksPlayerId) {
  if (sportmonksPlayerId == null) return null;
  return selectOne("real_players", { competition_id: competitionId, sportmonks_id: sportmonksPlayerId }, "id,role,real_team_id");
}

async function findKeeperByTeam(competitionId, realTeamId) {
  if (realTeamId == null) return null;
  return selectOne(
    "real_players",
    { competition_id: competitionId, real_team_id: realTeamId, role: "P", source: "sportmonks_team_keeper" },
    "id,role,real_team_id"
  );
}

async function importStatsForFixture(competition, season, fixture) {
  const detail = await sportmonks(`/fixtures/${fixture.sportmonks_id}`, {
    include: "participants;scores;state;lineups.details.type;events.type;statistics.type;formations;coaches;xGFixture",
  });

  const home = participantByLocation(detail, "home");
  const away = participantByLocation(detail, "away");
  if (!home?.id || !away?.id) return { playerStats: 0, keeperStats: 0, coachStats: 0 };

  const homeGoals = scoreForParticipant(detail, home.id);
  const awayGoals = scoreForParticipant(detail, away.id);
  const teamScores = new Map([
    [home.id, { goalsFor: homeGoals ?? 0, goalsAgainst: awayGoals ?? 0 }],
    [away.id, { goalsFor: awayGoals ?? 0, goalsAgainst: homeGoals ?? 0 }],
  ]);

  let playerStats = 0;
  let keeperStats = 0;
  let coachStats = 0;

  for (const lineup of detail.lineups ?? []) {
    if (lineup?.player_id == null) continue;
    const realPlayer = await findPlayerBySportmonks(competition.id, lineup.player_id);
    if (!realPlayer?.id || realPlayer.role === "P") continue;

    const details = lineup.details ?? [];
    const conceded = teamScores.get(lineup.team_id)?.goalsAgainst ?? 0;
    const yellow = intStatValue(details, STAT_TYPES.yellow, { exact: true }) || eventCount(detail.events, lineup.player_id, STAT_TYPES.yellow);
    const red = intStatValue(details, STAT_TYPES.red, { exact: true }) || eventCount(detail.events, lineup.player_id, STAT_TYPES.red);

    await upsertByLookup(
      "player_stats",
      {
        competition_id: competition.id,
        season_id: season.id,
        matchday_number: fixture.matchday_number,
        real_player_id: realPlayer.id,
      },
      {
        goals: intStatValue(details, STAT_TYPES.goals, { exact: true }),
        assists: intStatValue(details, STAT_TYPES.assists, { exact: true }),
        yellow,
        red,
        pen_missed: intStatValue(details, STAT_TYPES.penMissed, { exact: true }),
        pen_saved: intStatValue(details, STAT_TYPES.penSaved, { exact: true }),
        goals_conceded: conceded,
        clean_sheet: conceded === 0,
        xg: statValue(details, STAT_TYPES.xg) || null,
        xa: statValue(details, STAT_TYPES.xa) || null,
        passes_completed: intStatValue(details, STAT_TYPES.passesCompleted, { exclude: ["percentage", "%"] }),
        pass_accuracy: statValue(details, STAT_TYPES.passAccuracy) || null,
        tackles: intStatValue(details, STAT_TYPES.tackles, { exact: true }),
        interceptions: intStatValue(details, STAT_TYPES.interceptions, { exact: true }),
        npxg: statValue(details, STAT_TYPES.npxg) || null,
        saves: intStatValue(details, STAT_TYPES.saves, { exact: true }),
        save_pct: null,
        sportmonks_fixture_id: detail.id,
        source: "sportmonks",
        updated_at: new Date().toISOString(),
      },
      "id"
    );

    playerStats += 1;
  }

  for (const participant of [home, away]) {
    const realTeam = await findTeamBySportmonks(competition.id, participant.id);
    if (!realTeam?.id) continue;

    const keeper = await findKeeperByTeam(competition.id, realTeam.id);
    const score = teamScores.get(participant.id);
    const saves = teamIntStatValue(detail.statistics, participant.id, STAT_TYPES.saves);
    const conceded = score?.goalsAgainst ?? 0;
    const savePct = saves + conceded > 0 ? (saves / (saves + conceded)) * 100 : null;

    if (keeper?.id) {
      await upsertByLookup(
        "player_stats",
        {
          competition_id: competition.id,
          season_id: season.id,
          matchday_number: fixture.matchday_number,
          real_player_id: keeper.id,
        },
        {
          goals: 0,
          assists: 0,
          yellow: 0,
          red: 0,
          pen_missed: 0,
          pen_saved: 0,
          goals_conceded: conceded,
          clean_sheet: conceded === 0,
          xg: null,
          xa: null,
          passes_completed: 0,
          pass_accuracy: null,
          tackles: 0,
          interceptions: 0,
          npxg: null,
          saves,
          save_pct: savePct,
          sportmonks_fixture_id: detail.id,
          source: "sportmonks",
          updated_at: new Date().toISOString(),
        },
        "id"
      );
      keeperStats += 1;
    }

    const result =
      score.goalsFor > score.goalsAgainst ? "win" :
      score.goalsFor < score.goalsAgainst ? "loss" :
      "draw";

    const npxg = expectedStatValue(detail, participant.id, STAT_TYPES.npxg)
      ?? nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.npxg);
    const possession = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.possession);
    const shotsTotal = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.shotsTotal);
    const shotsOnTarget = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.shotsOnTarget);
    const shotsOffTarget = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.shotsOffTarget);
    const shotsBlocked = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.shotsBlocked);
    const bigChances = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.bigChances);
    const corners = nullableTeamStatValue(detail.statistics, participant.id, STAT_TYPES.corners);

    await upsertByLookup(
      "team_match_stats",
      {
        fixture_id: fixture.id,
        real_team_id: realTeam.id,
      },
      {
        competition_id: competition.id,
        season_id: season.id,
        sportmonks_fixture_id: detail.id,
        matchday_number: fixture.matchday_number,
        goals_for: score.goalsFor,
        goals_against: score.goalsAgainst,
        result,
        clean_sheet: score.goalsAgainst === 0,
        npxg,
        possession,
        shots_total: shotsTotal == null ? null : Math.trunc(Math.max(0, shotsTotal)),
        shots_on_target: shotsOnTarget == null ? null : Math.trunc(Math.max(0, shotsOnTarget)),
        shots_off_target: shotsOffTarget == null ? null : Math.trunc(Math.max(0, shotsOffTarget)),
        shots_blocked: shotsBlocked == null ? null : Math.trunc(Math.max(0, shotsBlocked)),
        big_chances: bigChances == null ? null : Math.trunc(Math.max(0, bigChances)),
        corners: corners == null ? null : Math.trunc(Math.max(0, corners)),
        source: "sportmonks",
        updated_at: new Date().toISOString(),
      },
      "id"
    );

    const realCoach = await resolveCoachForFixture(competition, realTeam, participant.id, detail);
    if (realCoach?.id) {
      await upsertByLookup(
        "coach_fixture_assignments",
        {
          fixture_id: fixture.id,
          real_team_id: realTeam.id,
        },
        {
          competition_id: competition.id,
          season_id: season.id,
          sportmonks_fixture_id: detail.id,
          matchday_number: fixture.matchday_number,
          real_coach_id: realCoach.id,
          source: coachForParticipant(detail, participant.id) ? "sportmonks" : "current_catalog_fallback",
          updated_at: new Date().toISOString(),
        },
        "id"
      );
    }

    await upsertByLookup(
      "coach_stats",
      {
        competition_id: competition.id,
        season_id: season.id,
        matchday_number: fixture.matchday_number,
        real_team_id: realTeam.id,
      },
      {
        result,
        npxg,
        possession,
        sportmonks_fixture_id: detail.id,
        updated_at: new Date().toISOString(),
      },
      "id"
    );
    coachStats += 1;
  }

  await upsertByLookup(
    "fixtures",
    { competition_id: competition.id, season_id: season.id, sportmonks_id: detail.id },
    {
      matchday_number: fixture.matchday_number,
      home_team_id: fixture.home_team_id,
      away_team_id: fixture.away_team_id,
      starts_at: fixture.starts_at,
      status: fixtureStatus(detail.state_id),
      sportmonks_state_id: detail.state_id ?? null,
      home_score: homeGoals,
      away_score: awayGoals,
      result_info: detail.result_info ?? null,
      name: detail.name ?? fixture.name,
      updated_at: new Date().toISOString(),
    },
    "id"
  );

  return { playerStats, keeperStats, coachStats };
}

async function importStats(competition, season) {
  let query = supabase
    .from("fixtures")
    .select("id,sportmonks_id,matchday_number,home_team_id,away_team_id,starts_at,name,status")
    .eq("competition_id", competition.id)
    .eq("season_id", season.id)
    .not("sportmonks_id", "is", null);

  if (selectedMatchday > 0) {
    query = query.eq("matchday_number", selectedMatchday);
  } else {
    const from = new Date(Date.now() - statsWindowHoursBefore * 60 * 60 * 1000).toISOString();
    const to = new Date(Date.now() + statsWindowHoursAfter * 60 * 60 * 1000).toISOString();
    query = query.gte("starts_at", from).lte("starts_at", to);
  }

  const { data: fixtures, error } = await query.order("matchday_number", { ascending: true });
  if (error) throw new Error(`fixtures stats select: ${error.message}`);

  const playableFixtures = fixtures ?? [];

  const totals = { fixtures: 0, playerStats: 0, keeperStats: 0, coachStats: 0, recalcs: 0 };

  const fixtureResults = await mapWithConcurrency(
    playableFixtures,
    4,
    (fixture) => importStatsForFixture(competition, season, fixture)
  );

  for (const result of fixtureResults) {
    totals.fixtures += 1;
    totals.playerStats += result.playerStats;
    totals.keeperStats += result.keeperStats;
    totals.coachStats += result.coachStats;
  }

  const matchdays = [...new Set(playableFixtures.map((fixture) => fixture.matchday_number))].filter(Boolean);
  for (const number of matchdays) {
    const matchday = await selectOne("matchdays", { season_id: season.id, number }, "id");
    if (!matchday?.id) continue;

    const { data: leagueCompetitions, error: lcError } = await supabase
      .from("league_competitions")
      .select("id")
      .eq("competition_id", competition.id)
      .eq("season_id", season.id)
      .eq("status", "active");

    if (lcError) throw new Error(`league_competitions select: ${lcError.message}`);

    for (const leagueCompetition of leagueCompetitions ?? []) {
      const { error: recalcError } = await supabase.rpc("recalc_competition_matchday", {
        p_league_competition_id: leagueCompetition.id,
        p_matchday_id: matchday.id,
      });
      if (recalcError) throw new Error(`recalc_competition_matchday: ${recalcError.message}`);
      totals.recalcs += 1;
    }
  }

  return totals;
}

function expectedLineupStatus(typeId) {
  const id = Number(typeId);
  if (id === 77614) return "starter";
  if (id === 77615) return "candidate";
  if (id === 11) return "starter";
  if (id === 12) return "substitute";
  return "unknown";
}

async function fixturesForExpectedLineups(competition, season) {
  let query = supabase
    .from("fixtures")
    .select("id,sportmonks_id,matchday_number,starts_at,name")
    .eq("competition_id", competition.id)
    .eq("season_id", season.id)
    .not("sportmonks_id", "is", null);

  if (selectedMatchday > 0) {
    query = query.eq("matchday_number", selectedMatchday);
  } else {
    const from = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const to = new Date(Date.now() + expectedLineupsWindowHours * 60 * 60 * 1000).toISOString();
    query = query.gte("starts_at", from).lte("starts_at", to);
  }

  const { data, error } = await query.order("starts_at", { ascending: true });
  if (error) throw new Error(`fixtures expected lineups select: ${error.message}`);
  return data ?? [];
}

function isExpectedLineupsAccessError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("403") && message.toLowerCase().includes("expectedlineups");
}

async function importExpectedLineupsForFixture(competition, season, fixture) {
  let detail;
  try {
    detail = await sportmonks(`/fixtures/${fixture.sportmonks_id}`, {
      include: "expectedLineups",
    });
  } catch (error) {
    if (isExpectedLineupsAccessError(error)) return { count: 0, skipped: true };
    throw error;
  }

  const rows = detail.expectedlineups ?? detail.expectedLineups ?? [];
  let count = 0;

  for (const item of rows) {
    if (!item?.team_id || !item?.player_name) continue;

    const realTeam = await findTeamBySportmonks(competition.id, item.team_id);
    const realPlayer = item.player_id
      ? await findPlayerBySportmonks(competition.id, item.player_id)
      : null;

    await upsertByLookup(
      "fixture_expected_lineups",
      {
        competition_id: competition.id,
        season_id: season.id,
        sportmonks_fixture_id: fixture.sportmonks_id,
        sportmonks_team_id: item.team_id,
        sportmonks_player_id: item.player_id ?? null,
        type_id: item.type_id ?? null,
      },
      {
        fixture_id: fixture.id,
        matchday_number: fixture.matchday_number,
        real_team_id: realTeam?.id ?? null,
        real_player_id: realPlayer?.id ?? null,
        player_name: item.player_name,
        jersey_number: item.jersey_number ?? null,
        role: roleFromPositionId(item.position_id),
        sportmonks_position_id: item.position_id ?? null,
        sportmonks_detailed_position_id: item.detailed_position_id ?? null,
        formation_field: item.formation_field ?? null,
        formation_position: item.formation_position ?? null,
        lineup_status: expectedLineupStatus(item.type_id),
        raw: item,
        updated_at: new Date().toISOString(),
      },
      "id"
    );

    count += 1;
  }

  return { count, skipped: false };
}

async function importExpectedLineups(competition, season) {
  const fixtures = await fixturesForExpectedLineups(competition, season);
  const totals = { fixtures: fixtures.length, expectedLineups: 0, skippedFixtures: 0 };

  const fixtureResults = await mapWithConcurrency(
    fixtures,
    4,
    (fixture) => importExpectedLineupsForFixture(competition, season, fixture)
  );

  for (const result of fixtureResults) {
    totals.expectedLineups += result.count;
    if (result.skipped) totals.skippedFixtures += 1;
  }

  return totals;
}

export async function runSportmonksSync(options = {}) {
  ensureRuntimeEnv();

  const onlyCatalog = Boolean(options.catalog);
  const onlyFixtures = Boolean(options.fixtures);
  const onlyStats = Boolean(options.stats);
  const onlyExpectedLineups = Boolean(options.expectedLineups);
  const shouldRunAll = !onlyCatalog && !onlyFixtures && !onlyStats && !onlyExpectedLineups;

  selectedMatchday = Number(options.matchday ?? 0);
  fixturesWindowHoursBefore = options.fixturesWindowHoursBefore == null
    ? null
    : Number(options.fixturesWindowHoursBefore);
  fixturesWindowHoursAfter = options.fixturesWindowHoursAfter == null
    ? null
    : Number(options.fixturesWindowHoursAfter);
  statsWindowHoursBefore = Number(options.statsWindowHoursBefore ?? 8);
  statsWindowHoursAfter = Number(options.statsWindowHoursAfter ?? 3);
  expectedLineupsWindowHours = Number(options.expectedLineupsWindowHours ?? 72);

  const { competition, season } = await ensureSerieA();
  const summary = {
    competition: competition.name,
    season: season.name,
    catalog: null,
    fixtures: null,
    stats: null,
    expectedLineups: null,
  };

  if (shouldRunAll || onlyCatalog) {
    summary.catalog = await importTeamsPlayersAndCoaches(competition, season);
  }

  if (shouldRunAll || onlyFixtures) {
    const hasFixtureWindow = fixturesWindowHoursBefore != null || fixturesWindowHoursAfter != null;
    const fixtureFrom = hasFixtureWindow
      ? new Date(Date.now() - (fixturesWindowHoursBefore ?? 0) * 60 * 60 * 1000).toISOString()
      : undefined;
    const fixtureTo = hasFixtureWindow
      ? new Date(Date.now() + (fixturesWindowHoursAfter ?? 0) * 60 * 60 * 1000).toISOString()
      : undefined;

    summary.fixtures = await importFixtures(competition, season, {
      matchday: selectedMatchday,
      from: fixtureFrom,
      to: fixtureTo,
    });
  }

  if (shouldRunAll || onlyStats) {
    summary.stats = await importStats(competition, season);
  }

  if (shouldRunAll || onlyExpectedLineups) {
    summary.expectedLineups = await importExpectedLineups(competition, season);
  }

  return summary;
}

function parseCliOptions(argv) {
  const args = new Set(argv);
  return {
    catalog: args.has("--catalog"),
    fixtures: args.has("--fixtures"),
    stats: args.has("--stats"),
    expectedLineups: args.has("--expected-lineups"),
    matchday: Number(argv.find((arg) => arg.startsWith("--matchday="))?.split("=")[1] ?? 0),
  };
}

async function main() {
  const summary = await runSportmonksSync(parseCliOptions(process.argv.slice(2)));
  console.log(JSON.stringify(summary, null, 2));
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";

if (import.meta.url === entrypoint) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
