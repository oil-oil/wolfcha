import assert from "node:assert/strict";
import test from "node:test";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { createSinglePlayerContextAuditState } from "../../../scripts/single-player-context-audit";
import messages from "@/i18n/messages/zh.json";
import { VoteResultCard } from "./VoteResultCard";
import { VotingProgress } from "./VotingProgress";

for (const phase of ["DAY_VOTE", "DAY_BADGE_ELECTION"] as const) {
  test(`${phase} 未结算时只展示进度，不展示投票去向`, () => {
    const gameState = createSinglePlayerContextAuditState();
    gameState.phase = phase;
    gameState.players = gameState.players.slice(0, phase === "DAY_BADGE_ELECTION" ? 4 : 3).map((player) => ({ ...player, alive: true }));
    const [voter, other, target] = gameState.players;
    target.displayName = "未公布的得票者";
    gameState.votes = { [voter.playerId]: target.seat, [other.playerId]: -1 };
    gameState.badge.candidates = [target.seat];
    gameState.badge.votes = { ...gameState.votes };

    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">
        <VotingProgress gameState={gameState} />
      </NextIntlClientProvider>,
    );

    assert.match(html, /2\/3 已投票/);
    assert.doesNotMatch(html, /未公布的得票者|总票数|wc-voting-progress-row/);
  });
}

test("放逐平票加赛进度不等待候选人投票", () => {
  const gameState = createSinglePlayerContextAuditState();
  gameState.phase = "DAY_VOTE";
  gameState.players = gameState.players.slice(0, 4).map((player) => ({ ...player, alive: true }));
  const [voter, target, otherTarget] = gameState.players;
  gameState.pkSource = "vote";
  gameState.pkTargets = [target.seat, otherTarget.seat];
  gameState.votes = { [voter.playerId]: target.seat };

  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">
      <VotingProgress gameState={gameState} />
    </NextIntlClientProvider>,
  );

  assert.match(html, /1\/2 已投票/);
  assert.doesNotMatch(html, /wc-voting-progress-row/);
});

test("结算后的票型卡片仍显示得票者和票数", () => {
  const { players } = createSinglePlayerContextAuditState();
  const [voter, target] = players;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">
      <VoteResultCard
        players={players}
        title="本轮投票结果"
        results={[{ targetSeat: target.seat, targetName: "已公布的得票者", voterSeats: [voter.seat], voteCount: 1.5 }]}
      />
    </NextIntlClientProvider>,
  );
  assert.match(html, /本轮投票结果/);
  assert.match(html, /已公布的得票者/);
  assert.match(html, /1\.5/);
});
