"use client";

import { motion } from "framer-motion";
import type { GameState } from "@/types/game";
import { useTranslations } from "next-intl";

interface VotingProgressProps {
  gameState: GameState;
  onAbstain?: () => void;
}

export function VotingProgress({ gameState, onAbstain }: VotingProgressProps) {
  const t = useTranslations();
  const alivePlayers = gameState.players.filter(p => p.alive);
  const isBadgeElection = gameState.phase === "DAY_BADGE_ELECTION";
  const votes = isBadgeElection ? gameState.badge.votes : gameState.votes;
  
  // 已翻牌白痴不参与投票
  const revealedIdiotId = gameState.roleAbilities.idiotRevealed
    ? gameState.players.find(p => p.role === "Idiot" && p.alive)?.playerId
    : undefined;

  // 警长投票阶段，候选人不参与投票
  const candidates = gameState.badge.candidates || [];
  const pkTargets = gameState.pkSource === "vote" ? (gameState.pkTargets ?? []) : [];
  const eligibleVoters = isBadgeElection
    ? alivePlayers.filter(p => !candidates.includes(p.seat))
    : alivePlayers.filter(p => p.playerId !== revealedIdiotId && !pkTargets.includes(p.seat));
  const totalVoters = eligibleVoters.length;
  const canAbstain = gameState.phase === "DAY_VOTE" &&
    eligibleVoters.some((player) => player.isHuman && votes[player.playerId] === undefined);
  const votedCount = eligibleVoters.reduce((count, voter) => {
    return votes[voter.playerId] !== undefined ? count + 1 : count;
  }, 0);
  
  return (
    <div className="wc-voting-progress space-y-3">
      {/* 进度条 */}
      <div className="flex items-center gap-3">
        <div className="flex-1 h-2 bg-[var(--bg-secondary)] rounded-full overflow-hidden">
          <motion.div
            className="h-full bg-[var(--color-accent)]"
            initial={{ width: 0 }}
            animate={{ width: `${totalVoters > 0 ? (votedCount / totalVoters) * 100 : 0}%` }}
            transition={{ duration: 0.3 }}
          />
        </div>
        <span className="text-xs text-[var(--text-muted)] whitespace-nowrap">
          {t("votingProgress.votedCount", { voted: votedCount, total: totalVoters })}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--text-muted)]">
          {t("votingProgress.detailsAfterRound")}
        </p>
        {canAbstain && onAbstain && (
          <button
            type="button"
            className="rounded border border-[var(--border-color)] px-3 py-1.5 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            onClick={onAbstain}
          >
            {t("votingProgress.abstain")}
          </button>
        )}
      </div>

      {/* 未投票玩家 */}
      {votedCount < totalVoters && votedCount > 0 && (
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span>{t("votingProgress.waitingLabel")}</span>
          <div className="flex gap-1 flex-wrap">
            {eligibleVoters
              .filter(p => votes[p.playerId] === undefined)
              .map(p => (
                <span 
                  key={p.playerId} 
                  className={`px-1.5 py-0.5 rounded ${
                    p.isHuman 
                      ? "bg-[var(--color-accent-bg)] text-[var(--color-accent)] font-bold" 
                      : "bg-[var(--bg-hover)]"
                  }`}
                >
                  {t("voteResult.seatLabel", { seat: p.seat + 1 })}{p.isHuman ? t("votingProgress.youSuffix") : ""}
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
