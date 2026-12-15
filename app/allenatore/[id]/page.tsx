"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import AppBar from "../../components/AppBar";
import BottomNav from "../../components/BottomNav";
import CompetitionBadge from "../../components/CompetitionBadge";
import DotAreaChart from "../../components/DotAreaChart";
import LoadingScreen from "../../components/LoadingScreen";
import { useRequireApp } from "../../hooks/useRequireApp";
import { rpcJson, fmt, signedFmt } from "../../../lib/rpc";

type CoachHistoryPoint = {
  matchday_number: number;
  points: number;
  result?: string | null;
  goals_for?: number | null;
  goals_against?: number | null;
  clean_sheet?: boolean | null;
  possession?: number | null;
  shots_total?: number | null;
  shots_on_target?: number | null;
  npxg?: number | null;
  breakdown?: {
    result?: number | null;
    npxg?: number | null;
    possession?: number | null;
  } | null;
};

type CoachRow = {
  coach_id: string;
  coach_name: string;
  team_name: string | null;
  image_url?: string | null;
  played_count: number;
  total_points: number;
  avg_points: number;
  best_points: number;
  worst_points: number;
  wins: number;
  draws: number;
  losses: number;
  win_rate: number;
  goals_for: number;
  goals_against: number;
  clean_sheets: number;
  avg_npxg: number | null;
  avg_possession: number | null;
  avg_shots: number | null;
  avg_shots_on_target: number | null;
  last_matchday: number | null;
  history: CoachHistoryPoint[];
};

type View = "overview" | "tactics" | "trend";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function number(value: number | null | undefined) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function pct(value: number | null | undefined) {
  const raw = number(value);
  return raw <= 1 ? raw * 100 : raw;
}

function metricValue(value: number | null | undefined, suffix = "") {
  if (value == null || !Number.isFinite(Number(value))) return "n.d.";
  return `${fmt(value)}${suffix}`;
}

function signedValue(value: number | null | undefined) {
  return value == null || !Number.isFinite(Number(value)) ? "n.d." : signedFmt(value);
}

function percentageValue(value: number | null | undefined) {
  return value == null || !Number.isFinite(Number(value)) ? "n.d." : `${fmt(pct(value))}%`;
}

function CoachAvatar({ coach, size = 72 }: { coach: CoachRow; size?: number }) {
  const [failed, setFailed] = useState(false);

  if (coach.image_url && !failed) {
    return (
      <span className="fc-coach-detail-avatar" style={{ ...s.avatar, width: size, height: size }}>
        <img
          src={coach.image_url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          style={s.avatarImage}
        />
      </span>
    );
  }

  return (
    <span className="fc-coach-detail-avatar" style={{ ...s.avatar, width: size, height: size }}>
      <span style={s.avatarInitials}>{initials(coach.coach_name)}</span>
    </span>
  );
}

function Radar({ values, dark }: { values: number[]; dark: boolean }) {
  const labels = ["Vittorie", "Possesso", "Tiri", "xG", "Solidita"];
  const gridColor = dark ? "#4c7487" : "#dbe7e0";
  const mutedColor = dark ? "#9eafbf" : "#718277";
  const accentColor = dark ? "#8cff22" : "#16834c";
  const fillColor = dark ? "rgba(140,255,34,.24)" : "rgba(22,131,76,.18)";
  const cx = 115;
  const cy = 104;
  const radius = 72;
  const points = (level: number) => labels.map((_, index) => {
    const angle = Math.PI / 2 + index * (2 * Math.PI) / labels.length;
    return `${cx + Math.cos(angle) * radius * level},${cy + Math.sin(angle) * radius * level}`;
  }).join(" ");
  const polygon = labels.map((_, index) => {
    const angle = Math.PI / 2 + index * (2 * Math.PI) / labels.length;
    return `${cx + Math.cos(angle) * radius * values[index]},${cy + Math.sin(angle) * radius * values[index]}`;
  }).join(" ");

  return (
    <svg viewBox="0 0 230 210" role="img" aria-label="Radar del rendimento della squadra" style={s.radar}>
      {[0.33, 0.66, 1].map((level) => <polygon key={level} points={points(level)} fill="none" stroke={gridColor} strokeWidth="1" />)}
      {labels.map((label, index) => {
        const angle = Math.PI / 2 + index * (2 * Math.PI) / labels.length;
        const x = cx + Math.cos(angle) * (radius + 18);
        const y = cy + Math.sin(angle) * (radius + 18);
        return <text key={label} x={x} y={y} textAnchor="middle" fill={mutedColor} fontSize="9" fontWeight="800">{label}</text>;
      })}
      <polygon points={polygon} fill={fillColor} stroke={accentColor} strokeWidth="2.5" />
      {labels.map((label, index) => {
        const angle = Math.PI / 2 + index * (2 * Math.PI) / labels.length;
        const x = cx + Math.cos(angle) * radius * values[index];
        const y = cy + Math.sin(angle) * radius * values[index];
        return <circle key={`${label}-point`} cx={x} cy={y} r="3" fill={accentColor} />;
      })}
    </svg>
  );
}

export default function Allenatore() {
  const app = useRequireApp(true);
  const params = useParams();
  const router = useRouter();
  const [coach, setCoach] = useState<CoachRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("overview");
  const [openMatchday, setOpenMatchday] = useState<number | null>(null);

  useEffect(() => {
    if (!app.ready || !app.activeLeagueCompetitionId || !params?.id) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setLoading(true);
      setError(null);
    });

    rpcJson<CoachRow[]>("get_coach_stats", { p_league_competition_id: app.activeLeagueCompetitionId })
      .then((rows) => {
        if (!active) return;
        const found = (rows ?? []).find((row) => row.coach_id === String(params.id)) ?? null;
        setCoach(found);
        if (!found) setError("Scheda allenatore non disponibile.");
      })
      .catch(() => {
        if (active) setError("Non riesco a caricare la scheda allenatore.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [app.ready, app.activeLeagueCompetitionId, params?.id]);

  const radarValues = useMemo(() => {
    if (!coach) return [0, 0, 0, 0, 0];
    const played = Math.max(1, number(coach.played_count));
    return [
      Math.min(1, pct(coach.win_rate) / 100),
      Math.min(1, pct(coach.avg_possession) / 75),
      Math.min(1, number(coach.avg_shots) / 18),
      Math.min(1, number(coach.avg_npxg) / 2.4),
      Math.min(1, number(coach.clean_sheets) / played),
    ];
  }, [coach]);

  if (!app.ready || loading) return <LoadingScreen />;

  return (
    <>
      <AppBar league={app.leagueName} team={app.teamName} onMenuOpen={app.openDrawer} />

      <main className="fc-coach-page" style={s.container}>
        <button type="button" className="fc-coach-back" style={s.back} onClick={() => router.push("/statistiche")}>
          ← Torna alle statistiche
        </button>

        {error || !coach ? (
          <div className="fc-player-card" style={s.card}>{error ?? "Scheda allenatore non disponibile."}</div>
        ) : (
          <>
            <section className="fc-coach-hero" style={s.hero}>
              <div style={s.heroTop}>
                <CompetitionBadge name={app.competitionName} type={app.competitionType} />
                <span className="fc-coach-example" style={s.example}>DATI REALI</span>
              </div>

              <div style={s.identity}>
                <CoachAvatar coach={coach} size={78} />
                <div style={{ minWidth: 0 }}>
                  <span style={s.eyebrow}>ALLENATORE</span>
                  <h1 style={s.title}>{coach.coach_name}</h1>
                  <p style={s.subtitle}>{coach.team_name ?? "Squadra"} · profilo squadra</p>
                </div>
              </div>

              <div style={s.kpis}>
                <Kpi label="Media" value={fmt(coach.avg_points)} />
                <Kpi label="Vittorie" value={String(coach.wins)} />
                <Kpi label="Clean sheet" value={String(coach.clean_sheets)} />
              </div>
            </section>

            <nav className="fc-coach-tabs" style={s.tabs} aria-label="Sezioni allenatore">
              {(["overview", "tactics", "trend"] as View[]).map((item) => (
                <button
                  key={item}
                  type="button"
                  className={view === item ? "is-active" : undefined}
                  style={{ ...s.tab, ...(view === item ? s.tabActive : {}) }}
                  onClick={() => setView(item)}
                >
                  {item === "overview" ? "Panoramica" : item === "tactics" ? "Tattica" : "Trend"}
                </button>
              ))}
            </nav>

            {view === "overview" && (
              <>
                <section className="fc-coach-grid" style={s.grid}>
                  <div className="fc-coach-panel" style={s.panel}>
                    <h2 style={s.sectionTitle}>Radar tattico</h2>
                    <p style={s.sectionSub}>Profilo derivato dalle prestazioni della squadra.</p>
                    <Radar values={radarValues} dark={app.uiTheme === "dark"} />
                  </div>
                  <div className="fc-coach-panel" style={s.panel}>
                    <h2 style={s.sectionTitle}>Impatto</h2>
                    <p style={s.sectionSub}>Numeri aggregati delle giornate disponibili.</p>
                    <Metric label="Gol fatti" value={String(coach.goals_for)} />
                    <Metric label="Gol subiti" value={String(coach.goals_against)} tone="negative" />
                    <Metric label="Tiri a partita" value={metricValue(coach.avg_shots)} />
                    <Metric label="Possesso medio" value={percentageValue(coach.avg_possession)} />
                  </div>
                </section>

                <section className="fc-coach-read" style={s.readPanel}>
                  <h2 style={s.sectionTitle}>Lettura della stagione</h2>
                  <p style={s.readText}>L'allenatore entra nel fantacalcio attraverso i dati della squadra: risultati, produzione offensiva, possesso e solidita difensiva.</p>
                  <div style={s.readBadges}>
                    <span className="fc-coach-chip fc-coach-chip-green" style={s.readBadge}>{coach.wins} vittorie</span>
                    <span className="fc-coach-chip fc-coach-chip-orange" style={s.readBadge}>{coach.clean_sheets} clean sheet</span>
                    <span className="fc-coach-chip" style={s.readBadge}>{coach.played_count} giornate</span>
                  </div>
                </section>

                <CoachRecap
                  history={coach.history ?? []}
                  openMatchday={openMatchday}
                  onToggle={(matchday) => setOpenMatchday((current) => current === matchday ? null : matchday)}
                />
              </>
            )}

            {view === "tactics" && (
              <section className="fc-coach-panel" style={s.largePanel}>
                <h2 style={s.sectionTitle}>Dati tattici disponibili</h2>
                <p style={s.sectionSub}>Questa vista usa dati importati per la squadra. n.d. = dato non disponibile.</p>
                <div style={s.tacticRows}>
                  <Metric label="Possesso medio" value={percentageValue(coach.avg_possession)} />
                  <Metric label="Tiri a partita" value={metricValue(coach.avg_shots)} />
                  <Metric label="Tiri nello specchio a partita" value={metricValue(coach.avg_shots_on_target)} />
                  <Metric label="npxG a partita" value={metricValue(coach.avg_npxg)} />
                  <Metric label="Percentuale vittorie" value={percentageValue(coach.win_rate)} />
                </div>
              </section>
            )}

            {view === "trend" && (
              <section className="fc-coach-panel" style={s.largePanel}>
                <div style={s.sectionHead}>
                  <div>
                    <h2 style={s.sectionTitle}>Trend per giornata</h2>
                    <p style={s.sectionSub}>Punteggio dell'allenatore nelle giornate importate.</p>
                  </div>
                  <strong style={s.trendScore}>{signedFmt(coach.total_points)}</strong>
                </div>
                <DotAreaChart
                  points={(coach.history ?? []).map((item) => ({ label: `G${item.matchday_number}`, value: number(item.points) }))}
                  accentIndex={(coach.history ?? []).length - 1}
                  ariaLabel="Trend del punteggio allenatore"
                  height={180}
                  dark={app.uiTheme === "dark"}
                />
                <div style={s.historyList}>
                  {(coach.history ?? []).slice(-5).reverse().map((item) => (
                    <div className="fc-coach-history-row" style={s.historyRow} key={item.matchday_number}>
                      <span>G{item.matchday_number}</span>
                      <small>{item.result === "win" ? "Vittoria" : item.result === "loss" ? "Sconfitta" : "Pareggio"}</small>
                      <b>{signedFmt(item.points)}</b>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>

      <BottomNav activePath="/rosa" />
    </>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="fc-coach-kpi" style={s.kpi}>
      <small>{label}</small>
      <b>{value}</b>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "negative" }) {
  return (
    <div className="fc-coach-metric" style={s.metric}>
      <span>{label}</span>
      <b className={tone === "negative" ? "is-negative" : undefined}>{value}</b>
    </div>
  );
}

function CoachRecap({
  history,
  openMatchday,
  onToggle,
}: {
  history: CoachHistoryPoint[];
  openMatchday: number | null;
  onToggle: (matchday: number) => void;
}) {
  return (
    <section className="fc-coach-panel fc-coach-recap-panel" style={s.largePanel}>
      <div style={s.sectionHead}>
        <div>
          <h2 style={s.sectionTitle}>Recap giornata</h2>
          <p style={s.sectionSub}>Apri una giornata per vedere rendimento e composizione del punteggio.</p>
        </div>
        <span className="fc-coach-recap-count" style={s.recapCount}>{history.length}</span>
      </div>

      <div style={s.historyList}>
        {history.slice().reverse().map((item) => {
          const open = openMatchday === item.matchday_number;
          return (
            <div key={item.matchday_number}>
              <button
                type="button"
                className={`fc-coach-history-row fc-coach-history-button${open ? " is-open" : ""}`}
                style={{ ...s.historyRow, ...s.historyButton, ...(open ? s.historyRowOpen : {}) }}
                aria-expanded={open}
                onClick={() => onToggle(item.matchday_number)}
              >
                <span style={s.historyMatchday}>
                  <b>G{item.matchday_number}</b>
                  <small>{coachResultLabel(item.result)}</small>
                </span>
                <span style={s.historySummary}>{coachSummary(item)}</span>
                <strong style={s.historyPoints}>{signedFmt(item.points)}</strong>
                <span style={s.historyChevron}>{open ? "↑" : "↓"}</span>
              </button>

              {open && (
                <div className="fc-coach-history-details" style={s.historyDetails}>
                  <CoachRecapStat label="Risultato" value={coachResultLabel(item.result)} />
                  <CoachRecapStat label="Bonus risultato" value={signedValue(item.breakdown?.result)} tone={item.breakdown?.result == null ? undefined : number(item.breakdown.result) < 0 ? "negative" : "positive"} />
                  <CoachRecapStat label="npxG squadra" value={metricValue(item.npxg)} />
                  <CoachRecapStat label="Bonus possesso" value={signedValue(item.breakdown?.possession)} tone={item.breakdown?.possession == null ? undefined : "positive"} />
                  <CoachRecapStat label="Gol fatti" value={item.goals_for == null ? "—" : String(Math.round(number(item.goals_for)))} />
                  <CoachRecapStat label="Gol subiti" value={item.goals_against == null ? "—" : String(Math.round(number(item.goals_against)))} />
                  <CoachRecapStat label="Tiri" value={item.shots_total == null ? "—" : String(Math.round(number(item.shots_total)))} />
                  <CoachRecapStat label="Tiri nello specchio" value={item.shots_on_target == null ? "—" : String(Math.round(number(item.shots_on_target)))} />
                  <CoachRecapStat label="Possesso" value={percentageValue(item.possession)} />
                  <CoachRecapStat label="Punteggio" value={signedFmt(item.points)} tone={number(item.points) < 0 ? "negative" : "positive"} />
                  <div className="fc-coach-breakdown-note" style={s.breakdownNote}>
                    <b>Come nasce il punteggio</b>
                    <span>Risultato {signedValue(item.breakdown?.result)} · npxG {signedValue(item.breakdown?.npxg)} · possesso {signedValue(item.breakdown?.possession)}. Il valore finale è {signedFmt(item.points)}, dopo eventuale moltiplicatore e tetto della lega.</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {history.length === 0 && <div className="fc-stats-empty" style={s.empty}>Nessun recap disponibile.</div>}
      </div>
    </section>
  );
}

function CoachRecapStat({ label, value, tone }: { label: string; value: string; tone?: "positive" | "negative" }) {
  return (
    <div className="fc-coach-recap-stat" style={s.recapStat}>
      <small>{label}</small>
      <b className={tone === "negative" ? "is-negative" : tone === "positive" ? "is-positive" : undefined}>{value}</b>
    </div>
  );
}

function coachResultLabel(result?: string | null) {
  if (result === "win") return "Vittoria";
  if (result === "loss") return "Sconfitta";
  if (result === "draw") return "Pareggio";
  return "Giornata";
}

function coachSummary(item: CoachHistoryPoint) {
  if (item.goals_for != null && item.goals_against != null) {
    return `${Math.round(number(item.goals_for))}-${Math.round(number(item.goals_against))}`;
  }
  return item.clean_sheet ? "Clean sheet" : "Dati squadra";
}

const s: Record<string, React.CSSProperties> = {
  container: { maxWidth: 520, margin: "0 auto", padding: "12px 14px 100px", display: "grid", gap: 10 },
  back: { justifySelf: "start", border: "1px solid #e5e7eb", background: "white", color: "#0f172a", borderRadius: 12, padding: "9px 12px", fontSize: 12.5, fontWeight: 900, fontFamily: "inherit", cursor: "pointer" },
  hero: { background: "white", border: "1px solid #e5e7eb", borderRadius: 20, padding: 14, boxShadow: "0 10px 24px rgba(15,23,42,.06)" },
  heroTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 },
  example: { borderRadius: 999, padding: "6px 9px", color: "#15803d", background: "#ecfdf3", border: "1px solid #86efac", fontSize: 9.5, fontWeight: 1000 },
  identity: { display: "grid", gridTemplateColumns: "78px minmax(0,1fr)", alignItems: "center", gap: 13, marginTop: 16 },
  avatar: { display: "inline-grid", placeItems: "center", borderRadius: "50%", overflow: "hidden", flexShrink: 0, background: "linear-gradient(145deg,#fff1e2,#ffcf9c)", border: "2px solid #e07b1a", boxShadow: "0 0 0 5px rgba(224,123,26,.10), 0 7px 18px rgba(224,123,26,.16)" },
  avatarImage: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  avatarInitials: { color: "#bd5c0a", fontSize: 17, fontWeight: 1000 },
  eyebrow: { color: "#e07b1a", fontSize: 10, fontWeight: 1000, letterSpacing: ".04em" },
  title: { margin: "4px 0 0", color: "#0f172a", fontSize: 25, lineHeight: 1.02, fontWeight: 1000, overflow: "hidden", textOverflow: "ellipsis" },
  subtitle: { margin: "5px 0 0", color: "#64748b", fontSize: 12, fontWeight: 800 },
  kpis: { display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 7, marginTop: 15 },
  kpi: { minWidth: 0, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 13, padding: "10px 7px", display: "grid", gap: 4, textAlign: "center" },
  tabs: { display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 4, background: "white", border: "1px solid #e5e7eb", borderRadius: 14, padding: 4 },
  tab: { border: 0, background: "transparent", borderRadius: 10, padding: "9px 5px", color: "#64748b", fontSize: 12, fontWeight: 950, fontFamily: "inherit", cursor: "pointer" },
  tabActive: { background: "#0f172a", color: "white" },
  grid: { display: "grid", gridTemplateColumns: "minmax(0,1.08fr) minmax(0,.92fr)", gap: 9 },
  panel: { background: "white", border: "1px solid #e5e7eb", borderRadius: 18, padding: 14, boxShadow: "0 8px 20px rgba(15,23,42,.05)" },
  largePanel: { background: "white", border: "1px solid #e5e7eb", borderRadius: 18, padding: 14, boxShadow: "0 8px 20px rgba(15,23,42,.05)" },
  sectionHead: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 10 },
  sectionTitle: { margin: 0, color: "#0f172a", fontSize: 16, lineHeight: 1.1, fontWeight: 1000 },
  sectionSub: { margin: "4px 0 0", color: "#64748b", fontSize: 10.5, lineHeight: 1.25, fontWeight: 800 },
  radar: { width: "100%", height: 190, display: "block", marginTop: 5 },
  metric: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, borderBottom: "1px solid #eef2f7", padding: "10px 0", color: "#64748b", fontSize: 11, fontWeight: 850 },
  readPanel: { background: "transparent", border: 0, boxShadow: "none", padding: "2px 4px" },
  readText: { margin: "8px 0 12px", color: "#475569", fontSize: 12, lineHeight: 1.4, fontWeight: 750 },
  readBadges: { display: "flex", flexWrap: "wrap", gap: 6 },
  readBadge: { borderRadius: 999, padding: "6px 9px", background: "#eef2f3", color: "#64748b", fontSize: 9.5, fontWeight: 1000 },
  tacticRows: { display: "grid", gap: 0, marginTop: 12 },
  trendScore: { color: "#15803d", fontSize: 23, fontWeight: 1000 },
  historyList: { display: "grid", gap: 5, marginTop: 10 },
  empty: { padding: 14, textAlign: "center" },
  historyRow: { display: "grid", gridTemplateColumns: "40px 1fr auto", alignItems: "center", gap: 8, borderTop: "1px solid #eef2f7", padding: "8px 0", color: "#0f172a", fontSize: 12, fontWeight: 1000 },
  recapCount: { minWidth: 28, height: 28, padding: "0 8px", display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 999, background: "#eef8f1", color: "#16834c", fontSize: 11, fontWeight: 1000 },
  historyButton: { width: "100%", gridTemplateColumns: "58px minmax(0,1fr) auto 18px", border: "1px solid #eef2f7", borderRadius: 12, background: "#ffffff", padding: "10px 10px", textAlign: "left", cursor: "pointer", fontFamily: "inherit" },
  historyRowOpen: { borderColor: "#7bc99b", background: "#f4fbf6" },
  historyMatchday: { display: "grid", gap: 2, minWidth: 0 },
  historySummary: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#64748b", fontSize: 11, fontWeight: 850 },
  historyPoints: { color: "#16834c", fontSize: 13, whiteSpace: "nowrap" },
  historyChevron: { color: "#718277", fontSize: 15, textAlign: "center" },
  historyDetails: { display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 6, padding: "8px 4px 2px" },
  recapStat: { minWidth: 0, display: "grid", gap: 3, padding: "8px 7px", borderRadius: 10, background: "#f8fafc", border: "1px solid #eef2f7" },
  breakdownNote: { gridColumn: "1 / -1", display: "grid", gap: 3, padding: "8px 10px", borderRadius: 10, background: "#f8fafc", border: "1px solid #eef2f7", color: "#64748b", fontSize: 10.5, lineHeight: 1.35 },
};
