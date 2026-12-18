import type { Config } from "./config.js";
import type { ConsensusLevel, ConsensusParticipant, ConsensusResult, NormalizedTrade, WalletCategory } from "./types.js";
import { clamp, linearScale, logScale, round } from "./utils/math.js";

export interface WalletQuality {
  score: number;
  category: WalletCategory;
  name: string | null;
}

/** Same threshold as the per-trade hedge filter (wallet-tracker isHedged). */
export const HEDGE_SHARE = 0.25;

type ConsensusCfg = Pick<Config, "MIN_CONSENSUS_WALLETS" | "CONSENSUS_WINDOW_HOURS" | "CONSENSUS_MIN_WALLET_SCORE">;

/** Identifier of a market direction: condition id + outcome (index if known, else token id). */
export function outcomeKey(t: Pick<NormalizedTrade, "outcomeIndex" | "asset">): string {
  return t.outcomeIndex !== null ? `i${t.outcomeIndex}` : `a${t.asset}`;
}

export function groupKeyOf(t: Pick<NormalizedTrade, "conditionId" | "outcomeIndex" | "asset">): string {
  return `${t.conditionId}:${outcomeKey(t)}`;
}

function isQualified(q: WalletQuality | undefined, cfg: ConsensusCfg): q is WalletQuality {
  return q !== undefined && q.category !== "UNVERIFIED" && q.score >= cfg.CONSENSUS_MIN_WALLET_SCORE;
}

/**
 * Smart Money Consensus for one market direction.
 *
 * - Votes are counted per unique wallet (repeat buys merge into one vote).
 * - Supporting trades: BUY of this outcome.
 * - Opposing trades: BUY of another outcome of the same market, or SELL of this outcome.
 * - A wallet active on both sides counts only on the side with more USD.
 * - Large volume alone cannot raise the level: levels require minimum wallet counts.
 */
export function computeConsensus(
  target: Pick<NormalizedTrade, "conditionId" | "outcomeIndex" | "asset" | "outcome">,
  trades: readonly NormalizedTrade[],
  wallets: ReadonlyMap<string, WalletQuality>,
  cfg: ConsensusCfg,
  nowSec: number,
): ConsensusResult {
  const key = outcomeKey(target);
  const windowStart = nowSec - cfg.CONSENSUS_WINDOW_HOURS * 3600;
  const support = new Map<string, ConsensusParticipant>();
  const oppose = new Map<string, { usd: number; quality: number }>();

  for (const t of trades) {
    if (t.conditionId !== target.conditionId || t.timestamp < windowStart) continue;
    const q = wallets.get(t.wallet);
    if (!isQualified(q, cfg)) continue;
    const sameOutcome = outcomeKey(t) === key;
    const supports = sameOutcome && t.side === "BUY";
    const opposes = (!sameOutcome && t.side === "BUY") || (sameOutcome && t.side === "SELL");
    if (supports) {
      const p = support.get(t.wallet);
      if (p) {
        const usd = p.usd + t.usd;
        p.avgPrice = (p.avgPrice * p.usd + t.price * t.usd) / usd;
        p.usd = usd;
        p.trades++;
        p.firstTs = Math.min(p.firstTs, t.timestamp);
        p.lastTs = Math.max(p.lastTs, t.timestamp);
      } else {
        support.set(t.wallet, {
          wallet: t.wallet,
          name: q.name ?? t.walletName,
          category: q.category,
          walletScore: q.score,
          usd: t.usd,
          trades: 1,
          avgPrice: t.price,
          firstTs: t.timestamp,
          lastTs: t.timestamp,
        });
      }
    } else if (opposes) {
      const o = oppose.get(t.wallet) ?? { usd: 0, quality: q.score / 100 };
      o.usd += t.usd;
      oppose.set(t.wallet, o);
    }
  }

  // Wallets on both sides: a meaningful position on each side (the smaller one at least
  // HEDGE_SHARE of the larger) is a hedge, not a vote either way; otherwise the wallet
  // counts only on its dominant side.
  for (const [wallet, o] of oppose) {
    const s = support.get(wallet);
    if (!s) continue;
    if (Math.min(s.usd, o.usd) >= HEDGE_SHARE * Math.max(s.usd, o.usd)) {
      support.delete(wallet);
      oppose.delete(wallet);
    } else if (s.usd >= o.usd) oppose.delete(wallet);
    else support.delete(wallet);
  }

  const participants = [...support.values()].sort((a, b) => b.usd - a.usd);
  const n = participants.length;
  const combinedUsd = participants.reduce((s, p) => s + p.usd, 0);
  const qualitySum = participants.reduce((s, p) => s + p.walletScore / 100, 0);
  const avgWalletScore = n > 0 ? (qualitySum / n) * 100 : 0;
  const spanSec = n > 0 ? Math.max(...participants.map((p) => p.lastTs)) - Math.min(...participants.map((p) => p.firstTs)) : 0;
  const oppQuality = [...oppose.values()].reduce((s, o) => s + o.quality, 0);
  const oppUsd = [...oppose.values()].reduce((s, o) => s + o.usd, 0);

  const countScore = n <= 1 ? 0 : clamp((n - 1) / 3);
  const qualityScore = clamp(avgWalletScore / 100);
  const volumeScore = logScale(combinedUsd, 5000, 250_000);
  const timeScore = n <= 1 ? 0 : 1 - 0.7 * linearScale(spanSec, 3600, cfg.CONSENSUS_WINDOW_HOURS * 3600);
  const oppositionShare = qualitySum + oppQuality > 0 ? oppQuality / (qualitySum + oppQuality) : 0;
  const penalty = Math.min(0.9, oppositionShare * 1.2);
  const raw = 0.45 * countScore + 0.25 * qualityScore + 0.15 * volumeScore + 0.15 * timeScore;
  const score = n >= cfg.MIN_CONSENSUS_WALLETS ? round(100 * raw * (1 - penalty), 1) : 0;

  let level: ConsensusLevel = "NONE";
  if (n >= cfg.MIN_CONSENSUS_WALLETS) {
    if (n >= 4 && score >= 75 && oppositionShare < 0.2) level = "VERY_STRONG";
    else if (n >= 3 && score >= 60 && oppositionShare < 0.35) level = "STRONG";
    else if (score >= 40) level = "EMERGING";
  }

  return {
    groupKey: `${target.conditionId}:${key}`,
    conditionId: target.conditionId,
    outcomeIndex: target.outcomeIndex,
    outcome: target.outcome,
    participants,
    uniqueWallets: n,
    combinedUsd: round(combinedUsd, 2),
    avgWalletScore: round(avgWalletScore, 1),
    spanSec,
    opposing: { uniqueWallets: oppose.size, combinedUsd: round(oppUsd, 2), qualitySum: round(oppQuality, 3) },
    score,
    level,
    components: {
      count: round(countScore, 3),
      quality: round(qualityScore, 3),
      volume: round(volumeScore, 3),
      timing: round(timeScore, 3),
      oppositionShare: round(oppositionShare, 3),
    },
  };
}

const LEVEL_RANK: Record<ConsensusLevel, number> = { NONE: 0, EMERGING: 1, STRONG: 2, VERY_STRONG: 3 };
export function levelRank(level: ConsensusLevel): number {
  return LEVEL_RANK[level];
}
