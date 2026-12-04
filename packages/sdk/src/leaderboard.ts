import { boardId as boardIdSchema, message, type LeaderboardEntry } from '@gp/protocol';
import type { createRpc } from './rpc.js';

function validateBoardId(boardId: string) {
  const parsed = boardIdSchema.safeParse(boardId);
  if (!parsed.success) throw new Error('Invalid leaderboard ID');
  return parsed.data;
}

export function createLeaderboardModule({
  assertEnabled,
  connection,
  report,
}: {
  assertEnabled: () => void;
  connection: () => ReturnType<typeof createRpc> | undefined;
  report?: (event: string) => void;
}) {
  const localBoards = new Map<string, Map<string, number>>();

  function localEntries(boardId: string): LeaderboardEntry[] {
    const scores = localBoards.get(boardId);
    if (!scores) return [];
    return Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([userId, score], index) => ({
        rank: index + 1,
        userId,
        username: userId,
        score,
      }));
  }

  return {
    async submitScore(boardId: string, score: number): Promise<LeaderboardEntry> {
      assertEnabled();
      const validBoard = validateBoardId(boardId);
      if (!Number.isFinite(score)) throw new Error('Invalid leaderboard score');

      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('leaderboard.submit', { boardId: validBoard, score }), 'leaderboard.submitted');
        if (reply.error === 'unauthenticated') throw new Error('Sign in required to submit score');
        if (reply.error === 'notFound') throw new Error('Leaderboard not found');
        if (reply.error === 'outOfRange') throw new Error('Score is out of allowed range');
        if (reply.error || !reply.entry) throw new Error('Failed to submit score');
        return reply.entry;
      }

      report?.(`leaderboard.submitScore (${validBoard}: ${score})`);
      let board = localBoards.get(validBoard);
      if (!board) {
        board = new Map();
        localBoards.set(validBoard, board);
      }
      const prev = board.get('local-player');
      const next = prev === undefined ? score : Math.max(prev, score);
      board.set('local-player', next);
      return localEntries(validBoard).find((entry) => entry.userId === 'local-player')!;
    },

    async getTop(boardId: string, options: { limit?: number } = {}): Promise<LeaderboardEntry[]> {
      assertEnabled();
      const validBoard = validateBoardId(boardId);
      const limit = options.limit ?? 10;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error('Leaderboard limit must be an integer between 1 and 100');
      }

      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('leaderboard.top', { boardId: validBoard, limit }), 'leaderboard.entries');
        if (reply.error === 'notFound') throw new Error('Leaderboard not found');
        if (reply.error) throw new Error('Failed to load leaderboard');
        return reply.entries;
      }

      report?.(`leaderboard.getTop (${validBoard})`);
      return localEntries(validBoard).slice(0, limit);
    },

    async getAround(boardId: string): Promise<LeaderboardEntry[]> {
      assertEnabled();
      const validBoard = validateBoardId(boardId);

      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('leaderboard.around', { boardId: validBoard }), 'leaderboard.entries');
        if (reply.error === 'unauthenticated') throw new Error('Sign in required to view rank');
        if (reply.error === 'notFound') throw new Error('Leaderboard not found');
        if (reply.error) throw new Error('Failed to load leaderboard');
        return reply.entries;
      }

      report?.(`leaderboard.getAround (${validBoard})`);
      const entries = localEntries(validBoard);
      const idx = entries.findIndex((entry) => entry.userId === 'local-player');
      if (idx < 0) return [];
      return entries.slice(Math.max(0, idx - 2), idx + 3);
    },
  };
}
