import { describe, expect, it } from "vitest";
import { normalizeMarket, type SportsLeagueRow } from "../src/polymarket.js";
import { buildLeagueTable, buildPresentation, buildTeamNames, describeOutcome, eventStatus, fullEventTitle, resolveLeague, sportLine, sportOfLeague } from "../src/sports.js";
import { formatSignalMessage, outcomeText } from "../src/telegram.js";
import type { MarketInfo, Signal, SportsRefCache } from "../src/types.js";
import fixture from "./fixtures/gamma-sports.json" with { type: "json" };

/* Real Gamma rows captured from /markets, /sports and /teams (see fixture capturedAt). */
const NOW = Date.parse("2026-12-19T09:30:00Z") / 1000;

const sportsRows: SportsLeagueRow[] = fixture.sports.map((s) => ({
  code: s.sport,
  name: s.name,
  seriesIds: String(s.series).split(",").filter(Boolean),
  tagIds: String(s.tags).split(",").filter(Boolean),
}));

function ref(): SportsRefCache {
  return {
    leagues: buildLeagueTable(sportsRows),
    leaguesFetchedAt: NOW,
    teams: Object.fromEntries(Object.entries(fixture.teams).map(([code, rows]) => [code, { fetchedAt: NOW, names: buildTeamNames(rows) }])),
  };
}

function market(question: string | RegExp): MarketInfo {
  const raw = fixture.markets.find((m) => (typeof question === "string" ? m.question === question : question.test(m.question)));
  if (!raw) throw new Error(`fixture market not found: ${question}`);
  return normalizeMarket(raw, NOW * 1000) as MarketInfo;
}

/** A market shaped like Gamma's for types not active when the fixture was captured. */
function synthetic(p: { question: string; outcomes: string[]; type: string; line?: number; git?: string; series?: string; slug?: string; title?: string }): MarketInfo {
  return normalizeMarket(
    {
      id: "1",
      conditionId: "0xsyn",
      question: p.question,
      outcomes: JSON.stringify(p.outcomes),
      sportsMarketType: p.type,
      line: p.line,
      groupItemTitle: p.git,
      gameStartTime: "2026-12-20 01:00:00+00",
      events: [{ id: "9", slug: p.slug ?? "xxx-a-b-2026-12-20", title: p.title ?? "A vs. B", series: p.series ? [{ id: p.series }] : [] }],
    },
    NOW * 1000,
  ) as MarketInfo;
}

const present = (m: MarketInfo, outcome: string | null) => buildPresentation({ outcome, market: { question: m.question } }, m, ref(), NOW);

describe("Gamma sports fields", () => {
  it("parses sports structure, event, series and start time", () => {
    const m = market("Rockets vs. Grizzlies");
    expect(m.sports).toMatchObject({
      marketType: "moneyline",
      eventTitle: "Rockets vs. Grizzlies",
      seriesId: "10345",
      slugCode: "nba",
      startTime: "2026-12-19T01:00:00.000Z",
      ended: true,
      score: "131-104",
    });
    expect(market(/SK Beveren/).sports).toMatchObject({ marketType: "totals", line: 2.5, eventTitle: "SK Beveren vs. Yellow-Red KV Mechelen" }); // "- More Markets" dropped
    expect(market(/Bitcoin/).sports).toBeNull();
  });
});

describe("sport and league", () => {
  const cases: Array<[string | RegExp, string]> = [
    ["Rockets vs. Grizzlies", "Баскетбол · NBA"],
    ["Hurricanes vs. Avalanche", "Хоккей · NHL"],
    ["Spread: Bears (-3.5)", "Американский футбол · NFL"],
    [/AC Milan win/, "Футбол · Serie A"],
    [/Spread: Southampton/, "Футбол · EFL Championship"],
    [/Any Other Score/, "Футбол · Premier League"],
    [/Team to Advance/, "Футбол · MLS"],
    [/Nonthaburi/, "Теннис · ATP Tour"],
    [/Map 2 Winner/, "Киберспорт · CS2"],
    [/Dota 2/, "Киберспорт · Dota 2"],
    [/India vs Sri Lanka/, "Крикет · International"],
  ];
  for (const [q, line] of cases) {
    it(`${String(q)} → ${line}`, () => {
      expect(sportLine(present(market(q), null)!)).toBe(line);
    });
  }

  it("derives the sport from the league's /sports tags, or the explicit table for leagues without one", () => {
    expect(sportOfLeague("epl", ["1", "82", "306", "100639", "100350"])).toBe("soccer");
    expect(sportOfLeague("wta", ["1", "864", "100639", "102123"])).toBe("tennis");
    expect(sportOfLeague("euroleague", ["1", "100639", "102669"])).toBe("basketball");
    expect(sportOfLeague("rodeo", ["1", "104814"])).toBeNull();
    const l = buildLeagueTable(sportsRows);
    expect(Object.values(l).find((x) => x[0] === "lal")).toEqual(["lal", "LaLiga", "soccer"]);
    expect(Object.values(l).find((x) => x[0] === "mlb")).toEqual(["mlb", "MLB", "baseball"]);
  });

  it("unknown league: no sport and no league are invented", () => {
    const m = synthetic({ question: "A vs. B", outcomes: ["A", "B"], type: "moneyline", series: "999999", slug: "zzz-a-b" });
    const p = present(m, "A")!;
    expect(p.sport).toBeNull();
    expect(p.league).toBeNull();
    expect(sportLine(p)).toBeNull();
    expect(p.outcomeLabel).toBe("Победа A"); // the market structure is still known
  });

  it("league known but its sport is not: league only, sport not guessed", () => {
    const m = synthetic({ question: "A vs. B", outcomes: ["A", "B"], type: "moneyline", slug: "rodeo-a-b" });
    const p = present(m, "A")!;
    expect(p.sport).toBeNull();
    expect(p.league).toBe("Rodeo");
    expect(sportLine(p)).toBe("Спорт · Rodeo");
  });

  it("falls back to the league code in the event slug when the series is missing", () => {
    const m = synthetic({ question: "A vs. B", outcomes: ["A", "B"], type: "moneyline", slug: "epl-a-b-2026-12-20" });
    expect(resolveLeague(m.sports!, ref().leagues)?.[1]).toBe("Premier League");
  });
});

describe("outcome meaning", () => {
  const cases: Array<[string | RegExp, string, string]> = [
    ["Rockets vs. Grizzlies", "Grizzlies", "Победа Memphis Grizzlies"],
    ["Rockets vs. Grizzlies", "Rockets", "Победа Houston Rockets"],
    ["Hurricanes vs. Avalanche", "Avalanche", "Победа Colorado Avalanche"],
    ["Spread: Rockets (-5.5)", "Rockets", "Houston Rockets с форой −5,5"],
    ["Spread: Rockets (-5.5)", "Grizzlies", "Memphis Grizzlies с форой +5,5"],
    ["Spread: Bears (-3.5)", "Bills", "Buffalo Bills с форой +3,5"],
    [/Spread: Southampton/, "Southampton FC", "Southampton FC с форой −1,5"],
    [/Spread: Southampton/, "Blackburn Rovers FC", "Blackburn Rovers FC с форой +1,5"],
    [/AC Milan win/, "Yes", "Победа AC Milan"],
    [/AC Milan win/, "No", "AC Milan не побеждает (ничья или поражение)"],
    [/end in a draw/, "Yes", "Ничья"],
    [/end in a draw/, "No", "Не ничья (победит одна из сторон)"],
    [/SK Beveren/, "Over", "Тотал больше 2,5"],
    [/SK Beveren/, "Under", "Тотал меньше 2,5"],
    [/Both Teams to Score/, "Yes", "Обе команды забьют"],
    [/Both Teams to Score/, "No", "Хотя бы одна команда не забьёт"],
    [/Any Other Score/, "Yes", "Другой счёт (не из перечисленных)"],
    [/Team to Advance/, "Vancouver Whitecaps FC", "Vancouver Whitecaps FC проходит дальше"],
    [/Map 2 Winner/, "magic", "Победа magic на карте 2"],
    [/Nonthaburi/, "Ognjen Milic", "Победа Ognjen Milic"],
    [/Dota 2/, "Belarus", "Победа Belarus"],
    [/India vs Sri Lanka/, "Sri Lanka", "Победа Sri Lanka"],
    [/Bitcoin/, "No", "Нет"],
    [/Bitcoin/, "Yes", "Да"],
  ];
  for (const [q, outcome, label] of cases) {
    it(`${String(q)} / ${outcome} → ${label}`, () => {
      const p = present(market(q), outcome)!;
      expect(p.outcomeLabel).toBe(label);
      expect(p.outcomeCertain).toBe(true);
      expect(p.outcomeRaw).toBe(outcome);
    });
  }

  it("market types seen in the live API: halves, quarters, map handicap, team totals, exact score", () => {
    const d = (m: MarketInfo, o: string, sport: string | null = null) => describeOutcome(m, o, sport).label;
    expect(d(synthetic({ question: "Melbourne City FC vs. Melbourne Victory FC: 1st Half O/U 2.5", outcomes: ["Over", "Under"], type: "first_half_totals", line: 2.5 }), "Under", "soccer")).toBe("Тотал меньше 2,5 в 1-м тайме");
    expect(d(synthetic({ question: "2Q Spread: Titans (-9.5)", outcomes: ["Titans", "Colts"], type: "q2_spreads", line: -9.5 }), "Colts")).toBe("Colts с форой +9,5 в 2-й четверти");
    expect(d(synthetic({ question: "Texans vs. Eagles: 2Q O/U 13.5", outcomes: ["Over", "Under"], type: "q2_totals", line: 13.5 }), "Over")).toBe("Тотал больше 13,5 в 2-й четверти");
    expect(d(synthetic({ question: "Iowa vs. Tennessee: 2H Moneyline", outcomes: ["Iowa", "Tennessee"], type: "second_half_moneyline" }), "Iowa", "american_football")).toBe("Победа Iowa во 2-й половине");
    expect(d(synthetic({ question: "Map Handicap: HOTU (-1.5) vs B8 (+1.5)", outcomes: ["HOTU", "B8"], type: "map_handicap", line: -1.5 }), "B8")).toBe("B8 с форой +1,5 по картам");
    expect(d(synthetic({ question: "Derby County FC vs. Lincoln City FC: Lincoln City FC O/U 4.5", outcomes: ["Over", "Under"], type: "soccer_team_totals", line: 4.5, git: "Lincoln City FC O/U 4.5" }), "Under")).toBe("Индивидуальный тотал Lincoln City FC меньше 4,5");
    const exact = synthetic({ question: "Exact Score: SC Braga 5 - 3 Académico de Viseu FC?", outcomes: ["Yes", "No"], type: "soccer_exact_score", git: "SC Braga 5 - 3 Académico de Viseu FC" });
    expect(d(exact, "Yes")).toBe("Точный счёт: SC Braga 5 - 3 Académico de Viseu FC");
    expect(d(exact, "No")).toBe("Счёт будет другим (не SC Braga 5 - 3 Académico de Viseu FC)");
    expect(d(synthetic({ question: "A vs. B", outcomes: ["A", "Draw", "B"], type: "moneyline" }), "Draw")).toBe("Ничья");
  });

  it("does not guess when the structure is not recognised", () => {
    const unknownType = synthetic({ question: "A vs. B: Player Props", outcomes: ["A", "B"], type: "player_props" });
    expect(describeOutcome(unknownType, "A", null)).toEqual({ label: "A", certain: false });
    // Outcome not in the market's outcomes.
    expect(describeOutcome(market("Rockets vs. Grizzlies"), "Lakers", "basketball").certain).toBe(false);
    // Spread line in the question disagrees with Gamma's line.
    const mismatch = synthetic({ question: "Spread: A (-2.5)", outcomes: ["A", "B"], type: "spreads", line: -3.5 });
    expect(describeOutcome(mismatch, "A", null).certain).toBe(false);
    // Spread question that names neither outcome.
    expect(describeOutcome(synthetic({ question: "Spread: C (-2.5)", outcomes: ["A", "B"], type: "spreads", line: -2.5 }), "A", null).certain).toBe(false);
    // Yes/No moneyline with an unknown question shape.
    expect(describeOutcome(synthetic({ question: "Will A score first?", outcomes: ["Yes", "No"], type: "moneyline" }), "Yes", null).certain).toBe(false);
    // Unknown child market title.
    expect(describeOutcome(synthetic({ question: "A vs B - Round 3", outcomes: ["A", "B"], type: "child_moneyline", git: "Round 3" }), "A", null).certain).toBe(false);
    expect(describeOutcome(market("Rockets vs. Grizzlies"), null, "basketball")).toEqual({ label: "?", certain: false });
  });
});

describe("team names", () => {
  it("handles name/alias in either order and drops ambiguous names", () => {
    const names = buildTeamNames([
      { name: "Grizzlies", alias: "Memphis Grizzlies" },
      { name: "Chicago Bears", alias: "Bears" },
      { name: "Q. Vandecasteele", alias: "Quinn Vandecasteele" },
      { name: "Kings", alias: "Sacramento Kings" },
      { name: "Kings", alias: "Los Angeles Kings" },
    ]);
    expect(names.grizzlies).toBe("Memphis Grizzlies");
    expect(names.bears).toBe("Chicago Bears");
    expect(names["chicago bears"]).toBe("Chicago Bears");
    expect(names["q. vandecasteele"]).toBe("Q. Vandecasteele"); // unrelated alias is not used as a full name
    expect(names.kings).toBeUndefined();
  });

  it("expands the match title only when both sides are known teams", () => {
    const r = ref();
    const namer = (n: string) => r.teams.nba!.names[n.toLowerCase()] ?? n;
    expect(fullEventTitle("Rockets vs. Grizzlies", namer)).toBe("Houston Rockets vs. Memphis Grizzlies");
    expect(fullEventTitle("Rockets vs. Unknown FC", namer)).toBe("Rockets vs. Unknown FC");
    expect(present(market("Spread: Bears (-3.5)"), "Bears")!.eventTitle).toBe("Chicago Bears vs. Buffalo Bills");
  });
});

describe("event status", () => {
  it("upcoming, started, live, ended", () => {
    const m = synthetic({ question: "A vs. B", outcomes: ["A", "B"], type: "moneyline" });
    const start = Date.parse("2026-12-20T01:00:00Z") / 1000;
    expect(eventStatus(m, m.sports!, start - 60)).toBe("upcoming");
    expect(eventStatus(m, m.sports!, start + 60)).toBe("started");
    expect(eventStatus(m, { ...m.sports!, live: true }, start + 60)).toBe("live");
    expect(eventStatus(m, { ...m.sports!, ended: true }, start + 60)).toBe("ended");
    expect(eventStatus({ closed: true }, m.sports!, start - 60)).toBe("ended");
    const p = present(market("Rockets vs. Grizzlies"), "Grizzlies")!;
    expect(p).toMatchObject({ status: "ended", score: "131-104", startTime: "2026-12-19T01:00:00.000Z" });
    expect(present(market(/Dota 2/), "Belarus")!.score).toBeNull(); // provider-specific score format hidden
  });

  it("returns null (keep the stored presentation) when the market or its sports data is unknown", () => {
    expect(buildPresentation({ outcome: "A", market: { question: "q" } }, undefined, ref(), NOW)).toBeNull();
    const legacy = { ...market("Rockets vs. Grizzlies") };
    delete legacy.sports;
    expect(buildPresentation({ outcome: "Grizzlies", market: { question: "q" } }, legacy, ref(), NOW)).toBeNull();
  });
});

describe("Telegram message", () => {
  const base = (m: MarketInfo, outcome: string): Signal =>
    ({
      id: "sig_1",
      kind: "TRADE",
      createdAt: NOW,
      tradeKey: "k",
      txHash: null,
      wallet: "0x0000000000000000000000000000000000000001",
      walletName: null,
      walletCategory: "ELITE",
      walletScore: 80,
      walletStats: { realizedPnl: 1000, winRate: 0.6, closedMarkets: 50, roi: 0.1, leaderboardPnl: null },
      market: { conditionId: m.conditionId, marketId: null, question: m.question, slug: null, eventSlug: null, category: m.category, endDate: null, url: "https://polymarket.com" },
      outcome,
      outcomeIndex: 1,
      tokenId: "t",
      side: "BUY",
      entryPrice: 0.34,
      sizeShares: 150000,
      usd: 51000,
      tradeTimestamp: NOW,
      context: { midpoint: 0.11, bestBid: 0.1, bestAsk: 0.12, spread: 0.01, liquidityUsd: null },
      score: 70,
      tier: "STRONG",
      components: {},
      consensus: null,
      relatedTradeKeys: [],
      notified: false,
    }) as Signal;

  it("sports signal: match, sport · league, start + status, readable outcome; price/volume/spread kept", () => {
    const m = market("Rockets vs. Grizzlies");
    const s = base(m, "Grizzlies");
    s.presentation = present(m, "Grizzlies")!;
    const text = formatSignalMessage(s);
    expect(text).toContain("<b>Рынок:</b> Houston Rockets vs. Memphis Grizzlies");
    expect(text).toContain("<b>Спорт:</b> Баскетбол · NBA");
    expect(text).toContain("<b>Начало:</b> 19.12.2026 01:00 UTC · завершён (131-104)");
    expect(text).toContain("<b>Исход:</b> Победа Memphis Grizzlies");
    expect(text).toContain("<b>Цена входа:</b> 0,34");
    expect(text).toContain("<b>Объём сделки:</b> $51");
    expect(text).toContain("<b>Сейчас:</b> 0,11 · спред 1,0¢");
    expect(text).not.toContain("GRIZZLIES");
    expect(text).not.toContain("Категория:</b> Спорт");
  });

  it("uncertain outcome: raw name plus a note", () => {
    const m = synthetic({ question: "A vs. B: Player Props", outcomes: ["A", "B"], type: "player_props", slug: "nba-a-b" });
    const s = base(m, "A");
    s.presentation = present(m, "A")!;
    expect(outcomeText(s)).toBe("A (точное значение исхода не определено)");
    expect(formatSignalMessage(s)).toContain("<b>Исход:</b> A (точное значение исхода не определено)");
  });

  it("non-sports signal keeps question + category, Yes/No in Russian", () => {
    const m = market(/Bitcoin/);
    const s = base(m, "No");
    s.presentation = present(m, "No")!;
    const text = formatSignalMessage(s);
    expect(text).toContain(`<b>Рынок:</b> ${m.question}`);
    expect(text).toContain("<b>Категория:</b> Криптовалюты");
    expect(text).toContain("<b>Исход:</b> Нет");
  });

  it("legacy signal without a presentation keeps the old format", () => {
    const m = market("Rockets vs. Grizzlies");
    const text = formatSignalMessage(base(m, "Grizzlies"));
    expect(text).toContain("<b>Рынок:</b> Rockets vs. Grizzlies");
    expect(text).toContain("<b>Категория:</b> Спорт");
    expect(text).toContain("<b>Исход:</b> GRIZZLIES");
  });
});
