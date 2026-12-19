/**
 * Readable description of sports markets: sport + league, full team names and the exact
 * meaning of the bought outcome. Everything is derived from Polymarket data:
 * - league: the event's series id → Gamma /sports (code, name, tags);
 * - sport: the league's sport tag in /sports, or an explicit table for leagues /sports
 *   tags only with their own tag (NBA, NFL, NHL, MLB, UFC, …);
 * - outcome meaning: Gamma `sportsMarketType`, `line`, `groupItemTitle`, the question and
 *   the outcomes list. A team name alone never decides anything: when the structure is not
 *   recognised the raw outcome is shown with `outcomeCertain: false`.
 */
import type { MarketInfo, MarketSportsData, EventStatus, SignalPresentation, SportsLeagueRef, SportsRefCache } from "./types.js";
import type { SportsLeagueRow, TeamRow } from "./polymarket.js";

/* ------------------------------------------------------------------ */
/* Sports and leagues                                                  */
/* ------------------------------------------------------------------ */

export const SPORT_NAMES_RU: Record<string, string> = {
  soccer: "Футбол",
  basketball: "Баскетбол",
  tennis: "Теннис",
  hockey: "Хоккей",
  esports: "Киберспорт",
  baseball: "Бейсбол",
  american_football: "Американский футбол",
  canadian_football: "Канадский футбол",
  aussie_rules: "Австралийский футбол",
  cricket: "Крикет",
  volleyball: "Волейбол",
  table_tennis: "Настольный теннис",
  rugby: "Регби",
  handball: "Гандбол",
  golf: "Гольф",
  motorsport: "Автоспорт",
  mma: "ММА",
  boxing: "Бокс",
  darts: "Дартс",
  lacrosse: "Лакросс",
  pickleball: "Пиклбол",
  chess: "Шахматы",
  cycling: "Велоспорт",
  poker: "Покер",
};

/** Gamma tag ids that name a sport (tag slugs checked live via GET /tags/{id}, Dec 2026). */
export const SPORT_BY_TAG: Record<string, string> = {
  "100350": "soccer",
  "28": "basketball",
  "864": "tennis",
  "100088": "hockey",
  "64": "esports",
  "678": "baseball",
  "517": "cricket",
  "102883": "volleyball",
  "103767": "table_tennis",
  "102193": "rugby",
  "102897": "handball",
  "100219": "golf",
  "434": "motorsport",
  "102166": "motorsport",
  "102393": "lacrosse",
  "101437": "darts",
  "102471": "pickleball",
};

/** Leagues whose /sports entry carries no sport tag (only a league tag). */
export const SPORT_BY_LEAGUE: Record<string, string> = {
  nba: "basketball",
  wnba: "basketball",
  nbasl: "basketball",
  ncaab: "basketball",
  cbb: "basketball",
  euroleague: "basketball",
  nfl: "american_football",
  cfb: "american_football",
  ufl: "american_football",
  cfl: "canadian_football",
  mlb: "baseball",
  wbc: "baseball",
  nhl: "hockey",
  ufc: "mma",
  boxing: "boxing",
  zuffa: "boxing",
  f1: "motorsport",
  formulae: "motorsport",
  indycar: "motorsport",
  moto2: "motorsport",
  moto3: "motorsport",
  wsbk: "motorsport",
  afl: "aussie_rules",
  aflw: "aussie_rules",
  acn: "soccer",
  chess: "chess",
  cycling: "cycling",
  poker: "poker",
};

/** Leagues where Polymarket outcomes use short team names ("Grizzlies") and /teams has the full one. */
export const TEAM_NAME_LEAGUES = new Set(["nba", "wnba", "nfl", "nhl", "mlb"]);

export function sportOfLeague(code: string, tagIds: readonly string[]): string | null {
  return SPORT_BY_LEAGUE[code] ?? tagIds.map((t) => SPORT_BY_TAG[t]).find((s): s is string => s !== undefined) ?? null;
}

/** seriesId → [code, name, sport] from Gamma /sports rows. */
export function buildLeagueTable(rows: readonly SportsLeagueRow[]): Record<string, SportsLeagueRef> {
  const out: Record<string, SportsLeagueRef> = {};
  for (const r of rows) for (const id of r.seriesIds) out[id] = [r.code, r.name, sportOfLeague(r.code, r.tagIds)];
  return out;
}

/** League of a market: by the event's series id, else by the league code that prefixes the event slug. */
export function resolveLeague(sd: MarketSportsData, leagues: Record<string, SportsLeagueRef>): SportsLeagueRef | null {
  if (sd.seriesId && leagues[sd.seriesId]) return leagues[sd.seriesId] as SportsLeagueRef;
  if (sd.slugCode) for (const l of Object.values(leagues)) if (l[0] === sd.slugCode) return l;
  return null;
}

/* ------------------------------------------------------------------ */
/* Team names                                                          */
/* ------------------------------------------------------------------ */

const lc = (s: string) => s.trim().toLowerCase();

/**
 * short/full name (lower case) → full name. Gamma stores the pair as name/alias in either
 * order ("Grizzlies"/"Memphis Grizzlies", "Chicago Bears"/"Bears"); the full name is the
 * longer one that ends with the shorter. Names shared by several teams are dropped.
 */
export function buildTeamNames(rows: readonly TeamRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  const ambiguous = new Set<string>();
  const add = (key: string, full: string) => {
    const k = lc(key);
    if (ambiguous.has(k)) return;
    if (out[k] !== undefined && out[k] !== full) {
      delete out[k];
      ambiguous.add(k);
      return;
    }
    out[k] = full;
  };
  for (const r of rows) {
    const alias = r.alias && lc(r.alias) !== lc(r.name) ? r.alias : null;
    if (!alias) {
      add(r.name, r.name);
      continue;
    }
    const [short, long] = alias.length < r.name.length ? [alias, r.name] : [r.name, alias];
    if (lc(long).endsWith(` ${lc(short)}`)) {
      add(short, long);
      add(long, long);
    } else {
      add(r.name, r.name); // unrelated alias (e.g. "Q. Vandecasteele"): trust neither as a full name
    }
  }
  return out;
}

export type TeamNamer = (name: string) => string;
const identity: TeamNamer = (n) => n;

export function teamNamer(leagueCode: string | null, ref: SportsRefCache): TeamNamer {
  const names = leagueCode ? ref.teams[leagueCode]?.names : undefined;
  return names ? (n) => names[lc(n)] ?? n : identity;
}

/** "Rockets vs. Grizzlies" → "Houston Rockets vs. Memphis Grizzlies" (only when both sides are known teams). */
export function fullEventTitle(title: string | null, namer: TeamNamer): string | null {
  if (!title) return null;
  const m = /^(.+?)\s+(vs\.?|@)\s+(.+)$/.exec(title);
  if (!m) return title;
  const [, a, sep, b] = m as unknown as [string, string, string, string];
  const fa = namer(a);
  const fb = namer(b);
  return fa !== a && fb !== b ? `${fa} ${sep} ${fb}` : title;
}

/* ------------------------------------------------------------------ */
/* Outcome meaning                                                     */
/* ------------------------------------------------------------------ */

/** 1.5 → "1,5"; signed: −1,5 / +3,5 (Unicode minus). */
function fmtNum(v: number, signed = false): string {
  const body = String(Math.abs(v)).replace(".", ",");
  if (!signed) return v < 0 ? `−${body}` : body;
  return v < 0 ? `−${body}` : v > 0 ? `+${body}` : body;
}

const NUM = String.raw`[+-]?\d+(?:\.\d+)?`;

interface Period {
  /** Suffix appended to the outcome: " в 1-м тайме". */
  suffix: string;
}

function periodOf(prefix: string | undefined, sport: string | null): Period | null {
  if (!prefix) return { suffix: "" };
  if (prefix === "first_half") return { suffix: sport === "soccer" ? " в 1-м тайме" : " в 1-й половине" };
  if (prefix === "second_half") return { suffix: sport === "soccer" ? " во 2-м тайме" : " во 2-й половине" };
  const q = /^q([1-4])$/.exec(prefix);
  if (q) return { suffix: ` в ${q[1]}-й четверти` };
  return null;
}

export interface OutcomeDescription {
  label: string;
  certain: boolean;
}

const UNKNOWN = (raw: string | null): OutcomeDescription => ({ label: raw ?? "?", certain: false });

/**
 * Exact meaning of `outcome` in `market`. Non-sports markets: Yes/No → Да/Нет, other
 * outcomes as served. Sports markets: by market type; unrecognised → raw + certain=false.
 */
export function describeOutcome(market: Pick<MarketInfo, "question" | "outcomes" | "sports">, outcome: string | null, sport: string | null, namer: TeamNamer = identity): OutcomeDescription {
  const raw = outcome?.trim() ?? null;
  const sd = market.sports;
  const yesNo = market.outcomes.length === 2 && lc(market.outcomes[0] ?? "") === "yes" && lc(market.outcomes[1] ?? "") === "no";
  const o = raw === null ? null : lc(raw);
  if (!sd) {
    if (o === "yes") return { label: "Да", certain: true };
    if (o === "no") return { label: "Нет", certain: true };
    return { label: raw ?? "?", certain: raw !== null };
  }
  if (raw === null || !market.outcomes.some((x) => lc(x) === o)) return UNKNOWN(raw);
  const type = sd.marketType ?? "";
  const q = market.question.trim();
  const other = market.outcomes.find((x) => lc(x) !== o) ?? null;
  const git = sd.groupItemTitle?.trim() ?? "";

  // Winner markets (team / player outcomes or Yes/No per team / draw).
  const ml = /^(?:(first_half|second_half|q[1-4])_)?moneyline$/.exec(type);
  if (ml) {
    const period = periodOf(ml[1], sport);
    if (!period) return UNKNOWN(raw);
    if (yesNo) {
      const win = /^Will (.+?) win(?: on \d{4}-\d{2}-\d{2})?\?$/i.exec(q);
      if (win && !period.suffix) {
        const team = namer(win[1] as string);
        return o === "yes" ? { label: `Победа ${team}`, certain: true } : { label: `${team} не побеждает (ничья или поражение)`, certain: true };
      }
      if (/end in a draw\?$/i.test(q) && !period.suffix) {
        return o === "yes" ? { label: "Ничья", certain: true } : { label: "Не ничья (победит одна из сторон)", certain: true };
      }
      return UNKNOWN(raw);
    }
    if (o === "draw") return { label: `Ничья${period.suffix}`, certain: true };
    return { label: `Победа ${namer(raw)}${period.suffix}`, certain: true };
  }
  if (type === "child_moneyline" && !yesNo) {
    const m = /^(Game|Map) (\d+) Winner$/i.exec(git);
    if (!m) return UNKNOWN(raw);
    return { label: `Победа ${namer(raw)} ${lc(m[1] as string) === "map" ? "на карте" : "в игре"} ${m[2]}`, certain: true };
  }
  if (type === "soccer_team_to_advance" && !yesNo) return { label: `${namer(raw)} проходит дальше`, certain: true };

  // Handicaps.
  const sp = /^(?:(first_half|second_half|q[1-4])_)?spreads$/.exec(type);
  if (sp && !yesNo) {
    const period = periodOf(sp[1], sport);
    const m = new RegExp(`Spread:\\s*(.+?)\\s*\\((${NUM})\\)\\s*$`, "i").exec(q);
    if (!period || !m || other === null) return UNKNOWN(raw);
    const team = m[1] as string;
    const line = Number(m[2]);
    if (sd.line !== null && Math.abs(sd.line - line) > 1e-9) return UNKNOWN(raw);
    if (lc(team) === o) return { label: `${namer(raw)} с форой ${fmtNum(line, true)}${period.suffix}`, certain: true };
    if (lc(team) === lc(other)) return { label: `${namer(raw)} с форой ${fmtNum(-line, true)}${period.suffix}`, certain: true };
    return UNKNOWN(raw);
  }
  if (type === "map_handicap" && !yesNo) {
    const m = new RegExp(`^Map Handicap:\\s*(.+?)\\s*\\((${NUM})\\)\\s*vs\\s*(.+?)\\s*\\((${NUM})\\)\\s*$`, "i").exec(q);
    if (!m) return UNKNOWN(raw);
    const side = lc(m[1] as string) === o ? Number(m[2]) : lc(m[3] as string) === o ? Number(m[4]) : null;
    if (side === null) return UNKNOWN(raw);
    return { label: `${namer(raw)} с форой ${fmtNum(side, true)} по картам`, certain: true };
  }

  // Totals.
  const tt = /^(?:(first_half|second_half|q[1-4])_)?totals$/.exec(type);
  const overUnder = o === "over" || o === "under";
  if (tt && overUnder) {
    const period = periodOf(tt[1], sport);
    const m = new RegExp(`O/U\\s*(${NUM})\\s*$`, "i").exec(q);
    const line = sd.line ?? (m ? Number(m[1]) : null);
    if (!period || line === null || (m && Math.abs(Number(m[1]) - line) > 1e-9)) return UNKNOWN(raw);
    return { label: `Тотал ${o === "over" ? "больше" : "меньше"} ${fmtNum(line)}${period.suffix}`, certain: true };
  }
  if ((type === "soccer_team_totals" || type === "team_totals") && overUnder) {
    const m = new RegExp(`^(.+?)\\s+O/U\\s*(${NUM})$`, "i").exec(git);
    if (!m || (sd.line !== null && Math.abs(sd.line - Number(m[2])) > 1e-9)) return UNKNOWN(raw);
    return { label: `Индивидуальный тотал ${namer(m[1] as string)} ${o === "over" ? "больше" : "меньше"} ${fmtNum(Number(m[2]))}`, certain: true };
  }

  // Yes/No props.
  if (type === "both_teams_to_score" && yesNo) {
    return o === "yes" ? { label: "Обе команды забьют", certain: true } : { label: "Хотя бы одна команда не забьёт", certain: true };
  }
  if (type === "soccer_exact_score" && yesNo && git) {
    if (/^any other score$/i.test(git)) {
      return o === "yes" ? { label: "Другой счёт (не из перечисленных)", certain: true } : { label: "Один из перечисленных счетов", certain: true };
    }
    return o === "yes" ? { label: `Точный счёт: ${git}`, certain: true } : { label: `Счёт будет другим (не ${git})`, certain: true };
  }
  return UNKNOWN(raw);
}

/* ------------------------------------------------------------------ */
/* Presentation                                                        */
/* ------------------------------------------------------------------ */

export function eventStatus(market: Pick<MarketInfo, "closed">, sd: MarketSportsData, nowSec: number): EventStatus | null {
  if (sd.ended || market.closed) return "ended";
  if (sd.live) return "live";
  const start = sd.startTime ? Date.parse(sd.startTime) / 1000 : Number.NaN;
  if (!Number.isFinite(start)) return null;
  return start > nowSec ? "upcoming" : "started";
}

/**
 * Presentation of a signal's market and outcome. Returns null when the market (with its
 * sports structure) is not known yet, so an existing presentation is kept as is.
 */
export function buildPresentation(
  signal: { outcome: string | null; market: { question: string } },
  market: MarketInfo | undefined,
  ref: SportsRefCache,
  nowSec: number,
): SignalPresentation | null {
  if (!market || market.sports === undefined) return null;
  const sd = market.sports;
  if (!sd) {
    const d = describeOutcome(market, signal.outcome, null);
    return { sport: null, league: null, eventTitle: null, outcomeLabel: d.label, outcomeCertain: d.certain, outcomeRaw: signal.outcome, startTime: null, status: null, score: null, builtAt: nowSec };
  }
  const league = resolveLeague(sd, ref.leagues);
  const sportKey = league?.[2] ?? null;
  const namer = teamNamer(league?.[0] ?? null, ref);
  const d = describeOutcome(market, signal.outcome, sportKey, namer);
  return {
    sport: sportKey ? (SPORT_NAMES_RU[sportKey] ?? null) : null,
    league: league?.[1] ?? null,
    eventTitle: fullEventTitle(sd.eventTitle, namer) ?? signal.market.question,
    outcomeLabel: d.label,
    outcomeCertain: d.certain,
    outcomeRaw: signal.outcome,
    startTime: sd.startTime,
    status: eventStatus(market, sd, nowSec),
    // Plain scores only ("131-104", "4-6, 4-6"); provider-specific formats are not shown.
    score: sd.score && /^\d+-\d+(?:,\s*\d+-\d+)*$/.test(sd.score.trim()) ? sd.score.trim() : null,
    builtAt: nowSec,
  };
}

/** "Баскетбол · NBA", "Футбол", "Спорт · Rodeo"; null when nothing is known. */
export function sportLine(p: Pick<SignalPresentation, "sport" | "league">): string | null {
  if (!p.sport && !p.league) return null;
  return [p.sport ?? "Спорт", p.league].filter(Boolean).join(" · ");
}
