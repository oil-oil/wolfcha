import assert from "node:assert/strict";
import test from "node:test";
import { NextIntlClientProvider } from "next-intl";
import { createStore, Provider } from "jotai";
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

test("only an eligible human can abstain in an elimination vote", () => {
  const gameState = createSinglePlayerContextAuditState();
  gameState.phase = "DAY_VOTE";
  gameState.players = gameState.players.slice(0, 4).map((player, index) => ({
    ...player, alive: true, isHuman: index === 0, role: "Villager",
  }));
  const [human, firstCandidate, secondCandidate] = gameState.players;
  const render = () => renderToStaticMarkup(
    <NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">
      <VotingProgress gameState={gameState} onAbstain={() => {}} />
    </NextIntlClientProvider>,
  );

  assert.match(render(), /<button[^>]*>弃票<\/button>/);
  gameState.pkSource = "vote";
  gameState.pkTargets = [firstCandidate.seat, secondCandidate.seat];
  assert.match(render(), /<button[^>]*>弃票<\/button>/);
  gameState.pkTargets = [human.seat, firstCandidate.seat];
  assert.doesNotMatch(render(), />弃票<\/button>/);
  gameState.pkTargets = undefined;
  gameState.pkSource = undefined;
  gameState.votes[human.playerId] = -1;
  assert.doesNotMatch(render(), />弃票<\/button>/);
  assert.match(render(), /1\/4 已投票/);
  gameState.votes = {};
  human.role = "Idiot";
  gameState.roleAbilities.idiotRevealed = true;
  assert.doesNotMatch(render(), />弃票<\/button>/);
  human.role = "Villager";
  human.alive = false;
  assert.doesNotMatch(render(), />弃票<\/button>/);
  human.alive = true;
  gameState.phase = "DAY_BADGE_ELECTION";
  assert.doesNotMatch(render(), />弃票<\/button>/);
});

test("human abstention gets stored without adding a vote to the tally", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ||= "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||= "vote-test";
  const { gameStateAtom } = await import("@/store/game-machine");
  const { useGameLogic } = await import("@/hooks/useGameLogic");
  const { AI_VOTE_ABSTAIN, tallyVotes } = await import("@/lib/game-master");
  const gameState = createSinglePlayerContextAuditState();
  gameState.phase = "DAY_VOTE";
  gameState.players = gameState.players.map((player, index) => ({
    ...player, alive: true, isHuman: index === 0,
  }));
  const [human, voter, target] = gameState.players;
  gameState.badge.holderSeat = human.seat;
  gameState.votes = { [voter.playerId]: target.seat };

  const store = createStore();
  store.set(gameStateAtom, gameState);
  type VoteHandler = ReturnType<typeof useGameLogic>["handleHumanVote"];
  const handler: { vote?: VoteHandler } = {};
  function GameFixture({ capture }: { capture: (vote: VoteHandler) => void }) {
    capture(useGameLogic().handleHumanVote);
    return null;
  }
  renderToStaticMarkup(
    <Provider store={store}>
      <NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">
        <GameFixture capture={(vote) => { handler.vote = vote; }} />
      </NextIntlClientProvider>
    </Provider>,
  );
  assert.ok(handler.vote);
  await handler.vote(null);

  const next = store.get(gameStateAtom);
  assert.equal(next.votes[human.playerId], AI_VOTE_ABSTAIN);
  assert.deepEqual(tallyVotes(next), { seat: target.seat, count: 1 });
});
