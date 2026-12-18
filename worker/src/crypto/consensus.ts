import type { CryptoConfig } from "./config.js";
import type { ConsensusEntry, ConsensusParticipant, ConsensusSide, ExcludedParticipant, WalletRecord } from "./types.js";

/**
 * Consensus of independent traders on one coin.
 *
 * - One entity = one vote. Addresses with the same `group` in the watchlist are
 *   one entity; their positions on a coin are netted first.
 * - Hedged exposure (an entity's net/gross on a coin below the hedge ratio) and
 *   cross-asset hedges (long one major, short another of similar notional) are
 *   not votes.
 * - Tiny positions (notional / account value below the minimum share) are not
 *   votes: the account is not really betting on that direction.
 * - Size never multiplies a vote; it only feeds the conviction part of the score.
 */

const CORRELATED = new Set(["BTC", "ETH", "SOL"]);

interface EntityPos {
  entity: string;
  wallets: string[];
  label: string | null;
  score: number;
  net: number; // signed coins
  gross: number;
  notional: number; // |net| × price
  openedAt: number | null;
  px: number;
}

export function computeConsensus(wallets: readonly WalletRecord[], nowMs: number, cfg: CryptoConfig, firstSeen: Readonly<Record<string, number>> = {}): ConsensusEntry[] {
  const eligible = wallets.filter((w) => w.account && (w.qualification.status === "SMART_MONEY" || (cfg.CONSENSUS_INCLUDE_UNQUALIFIED && w.qualification.status !== "NO_DATA")));

  // entity → coin → aggregated position
  const byEntity = new Map<string, Map<string, EntityPos>>();
  for (const w of eligible) {
    const entity = (w.group ?? w.address).toLowerCase();
    const coins = byEntity.get(entity) ?? new Map<string, EntityPos>();
    for (const p of w.account?.positions ?? []) {
      const px = p.size !== 0 ? p.positionValue / Math.abs(p.size) : 0;
      const e = coins.get(p.coin) ?? { entity, wallets: [], label: w.label, score: 0, net: 0, gross: 0, notional: 0, openedAt: null, px };
      e.wallets.push(w.address);
      e.score = Math.max(e.score, w.qualification.score);
      e.net += p.size;
      e.gross += Math.abs(p.size);
      if (px > 0) e.px = px;
      e.notional = Math.abs(e.net) * e.px;
      const opened = w.openedAt[p.coin] ?? null;
      if (opened !== null && Math.sign(p.size) === Math.sign(e.net)) e.openedAt = Math.max(e.openedAt ?? 0, opened);
      coins.set(p.coin, e);
    }
    byEntity.set(entity, coins);
  }

  // Entity-level account value counted once per entity (not once per position).
  const entityAccount = new Map<string, number>();
  for (const w of eligible) {
    const entity = (w.group ?? w.address).toLowerCase();
    entityAccount.set(entity, (entityAccount.get(entity) ?? 0) + (w.account?.accountValue ?? 0));
  }

  const perCoin = new Map<string, { longs: ConsensusParticipant[]; shorts: ConsensusParticipant[]; excluded: ExcludedParticipant[] }>();
  const bucket = (coin: string) => {
    let b = perCoin.get(coin);
    if (!b) perCoin.set(coin, (b = { longs: [], shorts: [], excluded: [] }));
    return b;
  };

  for (const [entity, coins] of byEntity) {
    const acct = entityAccount.get(entity) ?? 0;
    // Cross-asset hedge: opposite directions on correlated majors with similar notional.
    const majorCoins = [...coins.entries()].filter(([c, e]) => CORRELATED.has(c) && e.net !== 0);
    const longN = majorCoins.filter(([, e]) => e.net > 0).reduce((s, [, e]) => s + e.notional, 0);
    const shortN = majorCoins.filter(([, e]) => e.net < 0).reduce((s, [, e]) => s + e.notional, 0);
    const crossHedge = majorCoins.length >= 2 && longN > 0 && shortN > 0 && Math.min(longN, shortN) / Math.max(longN, shortN) >= 0.5;

    for (const [coin, e] of coins) {
      const b = bucket(coin);
      if (e.gross > 0 && Math.abs(e.net) / e.gross < cfg.CONSENSUS_HEDGE_NET_RATIO) {
        b.excluded.push({ entity, label: e.label, reason: "hedged" });
        continue;
      }
      if (crossHedge && CORRELATED.has(coin)) {
        b.excluded.push({ entity, label: e.label, reason: "cross_hedge" });
        continue;
      }
      const conviction = acct > 0 ? e.notional / acct : null;
      if (conviction === null || conviction < cfg.CONSENSUS_MIN_POSITION_SHARE) {
        b.excluded.push({ entity, label: e.label, reason: "small_position" });
        continue;
      }
      const part: ConsensusParticipant = {
        entity,
        wallets: [...new Set(e.wallets)],
        label: e.label,
        side: e.net > 0 ? "LONG" : "SHORT",
        notionalUsd: Math.round(e.notional),
        conviction: Math.round(conviction * 1000) / 1000,
        openedAt: e.openedAt,
        score: e.score,
      };
      (e.net > 0 ? b.longs : b.shorts).push(part);
    }
  }

  const freshSince = nowMs - cfg.CONSENSUS_FRESH_HOURS * 3_600_000;
  const out: ConsensusEntry[] = [];
  for (const [coin, b] of perCoin) {
    const votes = b.longs.length + b.shorts.length;
    if (votes === 0) continue;
    const side: ConsensusSide = b.longs.length >= b.shorts.length ? "LONG" : "SHORT";
    const majority = side === "LONG" ? b.longs : b.shorts;
    const opposing = side === "LONG" ? b.shorts : b.longs;
    const agreement = majority.length / votes;
    const fresh = majority.filter((p) => p.openedAt !== null && p.openedAt >= freshSince).length;
    const isConsensus = majority.length >= cfg.CONSENSUS_MIN_PARTICIPANTS && agreement >= cfg.CONSENSUS_MIN_AGREEMENT && b.longs.length !== b.shorts.length;
    const medianConv = median(majority.map((p) => p.conviction ?? 0));
    const score = Math.round(
      40 * Math.min(1, majority.length / 5) + 30 * agreement + 15 * (majority.length ? fresh / majority.length : 0) + 15 * Math.min(1, medianConv / 0.5),
    );
    const key = `${coin}:${side}`;
    out.push({
      coin,
      side,
      status: isConsensus ? "CONSENSUS" : "MIXED",
      participants: majority.sort((a, b2) => b2.notionalUsd - a.notionalUsd),
      opposing: opposing.sort((a, b2) => b2.notionalUsd - a.notionalUsd),
      excluded: b.excluded,
      agreement: Math.round(agreement * 1000) / 1000,
      freshParticipants: fresh,
      combinedNotionalUsd: majority.reduce((s, p) => s + p.notionalUsd, 0),
      score: isConsensus ? score : Math.min(score, 49),
      firstDetectedAt: isConsensus ? (firstSeen[key] ?? nowMs) : null,
    });
  }
  return out.sort((a, b) => (a.status === b.status ? b.score - a.score : a.status === "CONSENSUS" ? -1 : 1));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

/** Keeps first-detection times of live consensus entries; drops ended ones. */
export function updateConsensusSeen(prev: Readonly<Record<string, number>>, entries: readonly ConsensusEntry[], nowMs: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) if (e.status === "CONSENSUS") out[`${e.coin}:${e.side}`] = prev[`${e.coin}:${e.side}`] ?? nowMs;
  return out;
}
