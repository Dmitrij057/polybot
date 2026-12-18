import type { MarketCategory } from "../types.js";

const TAG_RULES: Array<{ category: MarketCategory; tags: string[] }> = [
  { category: "Politics", tags: ["politics", "elections", "election", "us-politics", "geopolitics", "world", "trump", "congress", "government", "global-elections"] },
  { category: "Crypto", tags: ["crypto", "bitcoin", "ethereum", "solana", "crypto-prices", "defi", "memecoins", "xrp", "airdrops"] },
  { category: "Sports", tags: ["sports", "nba", "nfl", "mlb", "nhl", "soccer", "football", "tennis", "ufc", "mma", "f1", "golf", "cricket", "esports", "boxing", "ncaa", "epl", "champions-league"] },
  { category: "Macro / Finance", tags: ["economy", "finance", "fed", "interest-rates", "inflation", "stocks", "business", "macro", "economics", "tech", "earnings", "ipos", "commodities", "recession", "gdp"] },
  { category: "Culture", tags: ["culture", "pop-culture", "movies", "music", "awards", "oscars", "celebrities", "entertainment", "tv", "gaming", "science", "ai", "weather", "mentions", "tweet-markets"] },
];

const KEYWORD_RULES: Array<{ category: MarketCategory; re: RegExp }> = [
  { category: "Crypto", re: /\b(bitcoin|btc|ethereum|eth|solana|sol|xrp|doge|crypto|token|memecoin|binance|coinbase|stablecoin)\b/i },
  { category: "Macro / Finance", re: /\b(fed|fomc|interest rate|rates?|cpi|inflation|gdp|recession|s&p|nasdaq|dow|stock|treasury|unemployment|tariff|earnings|ipo|oil|gold)\b/i },
  { category: "Politics", re: /\b(election|elected|president|presidential|senate|house|congress|governor|mayor|prime minister|parliament|trump|biden|democrat|republican|vote|nominee|minister|ceasefire|war|nato|putin|zelensky)\b/i },
  { category: "Sports", re: /\b(nba|nfl|mlb|nhl|ufc|fifa|uefa|premier league|champions league|world cup|super bowl|grand slam|wimbledon|f1|grand prix|vs\.?|match|game \d|playoffs?|finals?|championship)\b/i },
  { category: "Culture", re: /\b(oscar|grammy|emmy|movie|film|album|song|box office|celebrity|taylor swift|youtube|tiktok|netflix|spotify|tweet|elon musk tweets?)\b/i },
];

/** Deterministic category classification from Gamma tags with a keyword fallback. */
const TAG_PATTERNS: Array<{ category: MarketCategory; re: RegExp }> = [
  { category: "Sports", re: /sport|league|nba|nfl|nhl|mlb|soccer|tennis|esport|cricket|ufc|f1|racing/ },
  { category: "Crypto", re: /crypto|bitcoin|ethereum|solana|token/ },
  { category: "Politics", re: /election|primar|politic|congress|senate|president|geopolit|parliament/ },
  { category: "Macro / Finance", re: /econom|financ|fed|rates|inflation|stock|earning|ipo|commodit/ },
  { category: "Culture", re: /culture|movie|music|award|celebr|entertain|oscar|grammy|tv|gaming/ },
];

export function classifyMarket(tags: readonly string[], text: string): MarketCategory {
  const normalized = tags.map((t) => t.toLowerCase().trim().replace(/\s+/g, "-"));
  for (const rule of TAG_RULES) {
    if (normalized.some((t) => rule.tags.includes(t))) return rule.category;
  }
  for (const rule of TAG_PATTERNS) {
    if (normalized.some((t) => rule.re.test(t))) return rule.category;
  }
  for (const rule of KEYWORD_RULES) {
    if (rule.re.test(text)) return rule.category;
  }
  return "Other";
}
