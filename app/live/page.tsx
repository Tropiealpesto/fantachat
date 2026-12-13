"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AppBar from "../components/AppBar";
import BottomNav from "../components/BottomNav";
import LoadingScreen from "../components/LoadingScreen";
import CompetitionBadge from "../components/CompetitionBadge";
import TeamBadge, { type BadgePattern } from "../components/TeamBadge";
import { useRequireApp } from "../hooks/useRequireApp";
import { rpcJson, fmt, signedFmt } from "../../lib/rpc";
import { supabase } from "../../lib/supabaseClient";
import { humanError } from "../../lib/humanError";

type LivePlayer = {
  real_player_id?: string | null;
  role: string;
  name: string;
  team: string;
  points: number;
  image_url?: string | null;
};

type LiveRow = {
  user_id: string;
  team_name: string;
  live_score: number;
  projected_total: number;
  players: LivePlayer[];
  rank: number;
};

type LiveData = {
  matchday?: {
    id: string;
    number: number;
    status: string;
  } | null;
  rows: LiveRow[];
};

const empty: LiveData = {
  matchday: null,
  rows: [],
};

const ROLE_META: Record<string, { bg: string; fg: string; label: string }> = {
  P: { bg: "#FEF3C7", fg: "#B45309", label: "P" },
  D: { bg: "#DCFCE7", fg: "#15803D", label: "D" },
  C: { bg: "#DBEAFE", fg: "#2563EB", label: "C" },
  A: { bg: "#FEE2E2", fg: "#DC2626", label: "A" },
  AL: { bg: "#F5F3FF", fg: "#7C3AED", label: "AL" },
};

const ROLE_ORDER: Record<string, number> = {
  AL: 0,
  P: 1,
  D: 2,
  C: 3,
  A: 4,
};

function sortLivePlayers(players: LivePlayer[]) {
  return [...players].sort(
    (a, b) =>
      (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) ||
      pLabel(a).localeCompare(pLabel(b))
  );
}

function pLabel(p: LivePlayer) {
  if (p.role === "AL") return p.name;
  return p.role === "P" ? p.team || p.name : p.name;
}

function pSub(p: LivePlayer) {
  if (p.role === "AL") return `Allenatore - ${p.team}`;
  return p.role === "P" ? "Portiere" : `${p.role} · ${p.team}`;
}

function liveValue(v: number) {
  return signedFmt(v);
}

function liveColor(v: number) {
  if (v > 0) return "#15803d";
  if (v < 0) return "#dc2626";
  return "#64748b";
}

function formatUpdatedAt(value: Date | null) {
  if (!value) return "In attesa del primo aggiornamento";

  return `Ultimo aggiornamento ${new Intl.DateTimeFormat("it-IT", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(value)}`;
}

function matchdayStatusLabel(status?: string | null) {
  switch ((status ?? "").toLowerCase()) {
    case "open":
      return "in corso";
    case "completed":
    case "locked":
    case "closed":
      return "risultati definitivi";
    default:
      return "da giocare";
  }
}

function playerKey(role: string, name?: string | null, team?: string | null) {
  return `${role}|${(name ?? "").trim().toLowerCase()}|${(team ?? "").trim().toLowerCase()}`;
}

function RoleDot({ role, size = 26 }: { role: string; size?: number }) {
  const meta =
    ROLE_META[role] ?? {
      bg: "#f1f5f9",
      fg: "#475569",
      label: role,
    };

  return (
    <span
      className={`fc-role-badge fc-role-${role}`}
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        display: "inline-grid",
        placeItems: "center",
        background: meta.bg,
        color: meta.fg,
        fontSize: Math.max(10, size * 0.38),
        fontWeight: 900,
        border: "1px solid rgba(255,255,255,.9)",
        boxShadow: "0 1px 4px rgba(15,23,42,.06)",
        flexShrink: 0,
      }}
    >
      {meta.label}
    </span>
  );
}

function PlayerAvatar({ player, size = 24 }: { player: LivePlayer; size?: number }) {
  const [failed, setFailed] = useState(false);
  const meta =
    ROLE_META[player.role] ?? {
      bg: "#f1f5f9",
      fg: "#475569",
      label: player.role,
    };

  if (player.image_url && !failed) {
    return (
      <span
        className="fc-player-avatar"
        style={{
          ...s.playerAvatar,
          width: size,
          height: size,
          borderColor: meta.fg,
        }}
      >
        <img
          src={player.image_url}
          alt=""
          style={s.playerAvatarImg}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
        <span style={{ ...s.playerAvatarRole, background: meta.fg }}>
          {meta.label}
        </span>
      </span>
    );
  }

  return <RoleDot role={player.role} size={size} />;
}

export default function LivePage() {
  const app = useRequireApp(true);
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<LiveData>(empty);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [memberColors, setMemberColors] = useState<
    Record<string, { primary: string | null; secondary: string | null; pattern: BadgePattern | null }>
  >({});
  const [playerImages, setPlayerImages] = useState<Record<string, string | null>>({});
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  useEffect(() => {
    if (!app.ready || !app.competitionId) return;

    let off = false;

    async function loadImages() {
      const { data: players } = await supabase
        .from("real_players")
        .select("id,name,role,team,image_url,real_team_id")
        .eq("competition_id", app.competitionId)
        .eq("active", true);

      const teamIds = Array.from(new Set((players ?? []).map((p) => p.real_team_id).filter(Boolean))) as string[];
      let logos = new Map<string, string | null>();

      if (teamIds.length > 0) {
        const { data: teams } = await supabase
          .from("real_teams")
          .select("id,logo_url")
          .in("id", teamIds);

        logos = new Map((teams ?? []).map((team) => [team.id, team.logo_url ?? null]));
      }

      const images: Record<string, string | null> = {};

      for (const player of players ?? []) {
        const image = player.image_url ?? logos.get(player.real_team_id ?? "") ?? null;
        images[String(player.id)] = image;
        images[playerKey(player.role, player.name, player.team)] = image;
        if (player.role === "P") images[playerKey(player.role, player.team, player.team)] = image;
      }

      if (!off) setPlayerImages(images);
    }

    loadImages();

    return () => {
      off = true;
    };
  }, [app.ready, app.competitionId]);
  useEffect(() => {
    if (!app.ready || !app.activeLeagueCompetitionId) return;

    let off = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    const stopPollingWhenClosed = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    async function load() {
      let nextData: LiveData = empty;

      try {
        nextData = await rpcJson<LiveData>(
          "get_live_data",
          { p_league_competition_id: app.activeLeagueCompetitionId },
          empty
        );

        if (!off) {
          setData(nextData ?? empty);
          setErr(null);
          setLastUpdatedAt(new Date());
        }
      } catch (e: any) {
        if (!off) setErr(humanError(e));
      } finally {
        if (!off) setLoading(false);
      }

      if (off) return;

      if (nextData?.matchday?.status === "open") {
        if (!timer) timer = setInterval(load, 15000);
      } else {
        stopPollingWhenClosed();
      }
    }

    load();

    return () => {
      off = true;
      stopPollingWhenClosed();
    };
  }, [app.ready, app.activeLeagueCompetitionId]);

  useEffect(() => {
    if (!app.ready || !app.activeLeagueId) return;

    let off = false;

    supabase
      .rpc("get_league_members", { p_league_id: app.activeLeagueId })
      .then(({ data }) => {
        if (off) return;

        const mc: Record<
          string,
          { primary: string | null; secondary: string | null; pattern: BadgePattern | null }
        > = {};

        ((data as any[] | null) ?? []).forEach((m) => {
          mc[m.user_id] = {
            primary: m.color_primary ?? null,
            secondary: m.color_secondary ?? null,
            pattern: m.kit_pattern ?? "split",
          };
        });

        setMemberColors(mc);
      });

    return () => {
      off = true;
    };
  }, [app.ready, app.activeLeagueId]);

  useEffect(() => {
    if (app.userId && data.rows.some((r) => r.user_id === app.userId)) {
      setOpen((o) =>
        o[app.userId!] === undefined ? { ...o, [app.userId!]: true } : o
      );
    }
  }, [data.rows, app.userId]);

  if (!app.ready || loading) return <LoadingScreen />;

  const accent = app.competitionTheme.primary;
  const secondary = "#e07b1a";
  const isLive = data.matchday?.status === "open";
  const liveTone = isLive ? secondary : accent;

  return (
    <>
      <AppBar
        league={app.leagueName}
        team={app.teamName}
        onMenuOpen={app.openDrawer}
      />

      <main style={s.container}>
        <section className="fc-live-head" style={s.head}>
          <div style={s.headTop}>
            <CompetitionBadge
              name={app.competitionName}
              type={app.competitionType}
            />

            <span className="fc-live-pill" style={{ ...s.livePill, color: liveTone }}>
              <span style={{ ...s.liveDot, background: liveTone }} />
              {data.matchday ? (isLive ? "LIVE" : "CHIUSA") : "—"}
            </span>
          </div>

          <h1 style={s.title}>Classifica live</h1>

          <p style={s.sub}>
            {data.matchday
              ? `Giornata ${data.matchday.number} · ${matchdayStatusLabel(data.matchday.status)}`
              : "Nessuna giornata attiva"}
          </p>

          <div style={s.updatedAt} aria-live="polite">
            <span style={s.updatedDot} />
            {formatUpdatedAt(lastUpdatedAt)} · {isLive ? "aggiornamento automatico" : "dati finali"}
          </div>

        </section>

        {err && <div style={s.err}>{err}</div>}

        <section style={s.list} data-tutorial-target="live-list">
          {data.rows.map((r) => {
            const own = r.user_id === app.userId;
            const isOpen = !!open[r.user_id];
            const c = memberColors[r.user_id];

            return (
              <article
                key={r.user_id}
                className={`fc-live-team-card${own ? " is-own" : ""}`}
                data-tutorial-target={data.rows[0]?.user_id === r.user_id ? "live-row" : undefined}
                style={{
                  ...s.teamCard,
                  ...(own ? { borderColor: accent, background: "#f3fbf5" } : {}),
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setOpen((o) => ({ ...o, [r.user_id]: !o[r.user_id] }))
                  }
                  style={s.teamTop}
                >
                  <div style={{ ...s.rank, color: own ? accent : "#64748b" }}>
                    {r.rank}
                  </div>

                  <TeamBadge
                    name={r.team_name}
                    primary={c?.primary ?? null}
                    secondary={c?.secondary ?? null}
                    pattern={c?.pattern ?? "split"}
                    size={30}
                  />

                  <div style={s.teamInfo}>
                    <div style={s.nameRow}>
                      <span style={s.teamName}>{r.team_name}</span>
                      {own && <span style={{ ...s.youTag, background: accent }}>TU</span>}
                    </div>

                    <div style={{ ...s.toggle, color: own ? accent : "#94a3b8" }}>
                      {isOpen ? "▾ nascondi giocatori" : "▸ mostra giocatori"}
                    </div>
                  </div>

                  <div style={s.scoreBox}>
                    <div style={s.scorePair}>
                      <strong
                        style={{
                          ...s.liveScore,
                          color: liveColor(r.live_score),
                        }}
                      >
                        {liveValue(r.live_score)}
                      </strong>
                      <small>live</small>
                    </div>

                    <div style={s.scoreSeparator} />

                    <div style={s.scorePair}>
                      <strong style={s.projected}>{fmt(r.projected_total)}</strong>
                      <small>in classifica</small>
                    </div>

                    <span style={s.chevron}>{isOpen ? "⌃" : "⌄"}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="fc-live-players" style={s.players}>
                    {r.players.length === 0 ? (
                      <div style={s.noLineup}>Nessuna formazione schierata.</div>
                    ) : (
                      sortLivePlayers(r.players).map((p, i) => {
                        const player = {
                          ...p,
                          image_url:
                            p.image_url ??
                            (p.real_player_id ? playerImages[p.real_player_id] : null) ??
                            playerImages[playerKey(p.role, p.name, p.team)] ??
                            playerImages[playerKey(p.role, p.team, p.team)] ??
                            null,
                        };

                        const canOpenStats = Boolean(player.real_player_id && player.role !== "AL");

                        return (
                        <button
                          key={`${p.name}-${i}`}
                          type="button"
                          disabled={!canOpenStats}
                          className="fc-live-player-row"
                          onClick={() => {
                            if (canOpenStats) router.push(`/giocatore/${player.real_player_id}?from=live`);
                          }}
                          style={{
                            ...s.playerRow,
                            ...s.playerRowButton,
                            cursor: canOpenStats ? "pointer" : "default",
                          }}
                          aria-label={canOpenStats ? `Apri statistiche di ${pLabel(player)}` : undefined}
                        >
                          <div style={s.playerLeft}>
                            <PlayerAvatar player={player} size={24} />
                          </div>

                          <div style={s.playerInfo}>
                            <div style={s.playerName}>{pLabel(player)}</div>
                            <div style={s.playerSub}>{pSub(player)}</div>
                          </div>

                          <span
                            style={{
                              ...s.playerPoints,
                              color: liveColor(player.points),
                            }}
                          >
                            {liveValue(player.points)}
                          </span>
                          {canOpenStats && <span style={s.playerArrow} aria-hidden="true">›</span>}
                        </button>
                        );
                      })
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {!data.rows.length && (
            <div style={s.emptyCard}>
              Nessun dato live disponibile per questa giornata.
            </div>
          )}
        </section>

        <p style={s.refresh}>
          I dati si aggiornano automaticamente ogni 15 secondi. Tocca un giocatore per aprire le statistiche.
        </p>
      </main>

      <BottomNav />
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  container: {
    maxWidth: 520,
    margin: "0 auto",
    padding: "10px 12px 90px",
    display: "grid",
    gap: 8,
  },

  head: {
    background: "white",
    border: "1px solid #e5e7eb",
    borderRadius: 10,
    padding: 10,
    boxShadow: "0 2px 10px rgba(15,23,42,.035)",
  },

  headTop: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },

  livePill: {
    marginLeft: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: 7,
    borderRadius: 7,
    background: "#fff3e4",
    border: "1px solid #f4c99d",
    padding: "4px 7px",
    fontSize: 10,
    fontWeight: 900,
  },

  liveDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
  },

  title: {
    margin: "10px 0 2px",
    fontSize: 19,
    lineHeight: 1.05,
    letterSpacing: "-0.02em",
    fontWeight: 900,
    color: "#0f172a",
  },

  sub: {
    margin: 0,
    fontSize: 11.5,
    color: "#64748b",
    fontWeight: 750,
  },

  updatedAt: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
    color: "#64748b",
    fontSize: 10,
    fontWeight: 750,
  },

  updatedDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    background: "#16a34a",
    boxShadow: "0 0 0 3px #dcfce7",
    flexShrink: 0,
  },

  list: {
    display: "grid",
    gap: 6,
  },

  teamCard: {
    background: "white",
    border: "1px solid #e5e7eb",
    borderRadius: 9,
    padding: 0,
    overflow: "hidden",
    boxShadow: "0 1px 6px rgba(15,23,42,.03)",
  },

  teamTop: {
    width: "100%",
    border: 0,
    background: "transparent",
    padding: "8px 9px",
    display: "grid",
    gridTemplateColumns: "22px 30px minmax(0,1fr) auto",
    gap: 7,
    alignItems: "center",
    fontFamily: "inherit",
    cursor: "pointer",
    textAlign: "left",
  },

  rank: {
    fontSize: 13,
    fontWeight: 900,
    textAlign: "center",
  },

  teamInfo: {
    minWidth: 0,
  },

  nameRow: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
  },

  teamName: {
    color: "#0f172a",
    fontSize: 13,
    fontWeight: 850,
    letterSpacing: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },

  youTag: {
    color: "white",
    fontSize: 9,
    fontWeight: 900,
    borderRadius: 4,
    padding: "1px 5px",
    flexShrink: 0,
  },

  toggle: {
    marginTop: 2,
    fontSize: 10,
    fontWeight: 750,
  },

  scoreBox: {
    display: "grid",
    gridTemplateColumns: "auto 1px auto auto",
    gap: 6,
    alignItems: "center",
    whiteSpace: "nowrap",
  },

  scorePair: {
    display: "grid",
    justifyItems: "end",
    gap: 0,
  },

  liveScore: {
    fontSize: 14,
    lineHeight: 1,
    fontWeight: 900,
  },

  projected: {
    color: "#334155",
    fontSize: 14,
    lineHeight: 1,
    fontWeight: 900,
  },

  scoreSeparator: {
    width: 1,
    height: 24,
    background: "#f4c99d",
  },

  chevron: {
    color: "#64748b",
    fontSize: 15,
    lineHeight: 1,
    paddingLeft: 2,
  },

  players: {
    margin: "0 9px 9px",
    border: "1px solid #eef2f7",
    borderRadius: 7,
    overflow: "hidden",
    background: "white",
  },

  playerRow: {
    minHeight: 38,
    display: "grid",
    gridTemplateColumns: "22px minmax(0, 1fr) auto 12px",
    gap: 7,
    alignItems: "center",
    padding: "6px 8px",
    borderBottom: "1px solid #f1f5f9",
  },

  playerRowButton: {
    width: "100%",
    border: 0,
    background: "white",
    textAlign: "left",
    fontFamily: "inherit",
  },

  playerArrow: {
    color: "#94a3b8",
    fontSize: 18,
    lineHeight: 1,
    fontWeight: 700,
  },

  playerLeft: {
    position: "relative",
    width: 26,
    height: 26,
    display: "grid",
    alignItems: "center",
  },

  playerAvatar: {
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    borderRadius: "50%",
    background: "#f1f5f9",
    border: "1px solid #e5e7eb",
    boxShadow: "0 2px 7px rgba(15,23,42,.12)",
    flexShrink: 0,
  },

  playerAvatarImg: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    borderRadius: "50%",
    display: "block",
  },

  playerAvatarRole: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 14,
    height: 14,
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    color: "white",
    border: "1.5px solid white",
    fontSize: 7,
    lineHeight: 1,
    fontWeight: 1000,
  },

  playerInfo: {
    minWidth: 0,
  },

  playerName: {
    color: "#0f172a",
    fontSize: 12,
    fontWeight: 850,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },

  playerSub: {
    marginTop: 1,
    color: "#64748b",
    fontSize: 10,
    fontWeight: 650,
  },

  playerPoints: {
    minWidth: 36,
    textAlign: "center",
    padding: 0,
    borderRadius: 0,
    background: "transparent",
    fontSize: 12,
    fontWeight: 900,
  },

  noLineup: {
    padding: 10,
    color: "#94a3b8",
    fontSize: 13,
    fontWeight: 900,
  },

  emptyCard: {
    background: "white",
    border: "1px solid #e5e7eb",
    borderRadius: 9,
    padding: 14,
    color: "#64748b",
    fontWeight: 900,
    textAlign: "center",
    boxShadow: "0 1px 6px rgba(15,23,42,.03)",
  },

  refresh: {
    margin: "0",
    textAlign: "center",
    color: "#64748b",
    fontSize: 11.5,
    fontWeight: 700,
    padding: "2px 0",
  },

  err: {
    background: "#fff1f2",
    color: "#991b1b",
    padding: 12,
    borderRadius: 14,
    fontWeight: 800,
  },
};
