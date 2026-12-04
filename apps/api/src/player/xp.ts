export function xpForNextLevel(level: number): number {
  if (!Number.isInteger(level) || level < 1) {
    throw new Error('Level must be a positive integer');
  }
  return 200 * level + 200;
}

export function applyAchievementXp(level: number, xp: number, awarded: number) {
  if (!Number.isInteger(level) || level < 1) {
    throw new Error('Level must be a positive integer');
  }
  if (!Number.isInteger(xp) || xp < 0) {
    throw new Error('XP must be a non-negative integer');
  }
  if (!Number.isInteger(awarded) || awarded < 0) {
    throw new Error('Awarded XP must be a non-negative integer');
  }
  let nextLevel = level;
  let nextXp = xp + awarded;
  while (nextXp >= xpForNextLevel(nextLevel)) {
    nextXp -= xpForNextLevel(nextLevel);
    nextLevel += 1;
  }
  return {
    level: nextLevel,
    xp: nextXp,
    nextLevelXp: xpForNextLevel(nextLevel),
  };
}
