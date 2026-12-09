const assert = require('node:assert/strict');
const test = require('node:test');
const { applyMatchRatings, calculatePlayerRating } = require('../../src/football/match/match-rating');
const { announceMatchRatings } = require('../../src/football/match/match-rating-announcement');
const { createAnnouncementFontSystem } = require('../../src/room/players/player-font');
const { alignStatColumns } = require('../../src/football/match/stat-column-layout');
const { textWidth } = require('../../src/commands/rank-card-layout');

test('switching away from keeper does not erase the rating cost of previously conceded goals', () => {
  const p = player(2, 1, { goalsConceded: 2 });
  p.time.goalkeeperTicks = 1200;
  const before = calculatePlayerRating(p, { score: { red: 0, blue: 2 } });
  p.isGoalkeeper = false; p.primaryPosition = 'forward';
  assert.equal(calculatePlayerRating(p, { score: { red: 0, blue: 2 } }), before);
});

test('a late defensive switch does not award a clean sheet for a match mostly played up front', () => {
  const p = player(1, 1);
  p.primaryPosition = 'defender'; p.extra = { positionTicks: { forward: 12000, defender: 1 } };
  applyMatchRatings({ players: [p], score: { red: 1, blue: 0 }, winningTeamId: 1 });
  assert.equal(p.stats.cleanSheets ?? 0, 0);
});

test('column emoji starts align by font width even when equal-length labels have very different widths', () => {
  const summary = [
    ['📈 III: 1', '⚽ WWW: 123', '📈 III: 12', '⚽ WWW: 9', '📈 III: 1', '⚽ END'],
    ['📈 WWW: 9', '⚽ III: 1', '📈 WWW: 99', '⚽ III: 123', '📈 WWW: 9', '⚽ END'],
  ].map(row => row.join('   ')).join('\n');
  const lines = alignStatColumns(summary).split('\n');
  const starts = lines.map(line => [...line.matchAll(/📈|⚽/gu)]
    .map(match => textWidth(line.slice(0, match.index))));
  for (let column = 0; column < 6; column++) {
    assert.ok(Math.abs(starts[0][column] - starts[1][column]) <= 1.17,
      `column ${column}: emoji starts must differ by at most one thin padding space`);
  }
});

for (const language of ['tr', 'en']) for (const keeper of [false, true]) {
  test(`two-line ${language} summary uses only the correct shot/save metric (keeper=${keeper})`, () => {
    const p = player(keeper ? 2 : 1, 1, { goals: 2, assists: 1, saves: 4, shots: 5, shotsOnTarget: 3 });
    p.rating = 7.2;
    const calls = [];
    announceMatchRatings({ room: { players: [{ id: p.playerId }], sendAnnouncement: (...args) => calls.push(args) },
      match: { players: [p] }, getSession: () => ({ language }) });
    const lines = calls[0][0].split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /RATING: 7.2.*(?:GOL|GOALS): 2.*(?:ASİST|ASSISTS): 1/u);
    assert.ok(!lines[0].includes('PAS'));
    assert.match(lines[1], keeper ? /(?:KURTARIŞ|SAVES): 4/u : /(?:ŞUT|SHOTS): 3\/5/u);
    assert.doesNotMatch(lines[1], keeper ? /(?:ŞUT|SHOTS):/u : /(?:KURTARIŞ|SAVES):/u);
    assert.doesNotMatch(lines[1], /FAUL|FOULS/u);
    assert.equal(calls[0][3], 'rating-bold');
  });
}

for (const language of ['tr', 'en']) for (const keeper of [false, true]) {
  test(`aligned ${language} statistics preserve six columns with large counters (keeper=${keeper})`, () => {
    const p = player(keeper ? 2 : 1, 1, { goals: 12, assists: 10, saves: 125,
      shots: 123, shotsOnTarget: 101, passes: 234, completedPasses: 123,
      tackles: 77, interceptions: 33, ballLosses: 101, expectedGoals: 12.34, expectedAssists: 10.25 });
    p.rating = 10;
    const calls = [];
    announceMatchRatings({ room: { players: [{ id: p.playerId }], sendAnnouncement: (...args) => calls.push(args) },
      match: { players: [p] }, getSession: () => ({ language }) });
    const lines = calls[0][0].split('\n');
    const rows = lines.map(line => line.split(/[\u00a0\u200a]+/u));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.length), [6, 6]);
    assert.match(rows[0][0], /^📈 RATING: 10\.0/u);
    assert.match(rows[1][0], keeper ? /(?:KURTARIŞ|SAVES): 125/u : /(?:ŞUT|SHOTS): 101\/123/u);
    assert.match(rows[1][1], /123\/234/u);
    assert.match(rows[1][2], /110/u);
    assert.match(rows[1][3], /101/u);
    assert.match(rows[1][4], /12\.34/u);
    assert.match(rows[1][5], /10\.25/u);
    for (const row of rows) {
      assert.equal(row.at(-1), row.at(-1).trimEnd(), 'no trailing padding after the final statistic');
    }
    assert.ok(lines.every(line => !line.includes('\t')), 'native tab stops must not shift the columns');
    assert.equal(calls[0][1], p.playerId, 'aligned summary remains private');
    assert.equal(calls[0][2], 0x00ff80);
    assert.equal(calls[0][3], 'rating-bold');
  });
}

for (const [rating, color] of [[7, 0x00ff80], [7.2, 0x00ff80], [6.9, 0xffcc00],
  [5, 0xffcc00], [4.9, 0xff3333], [null, 0xd7d7d7]]) {
  test(`rating ${rating} selects the correct summary color`, () => {
    const p = player(1, 1); p.rating = rating;
    const calls = [];
    announceMatchRatings({ room: { players: [{ id: 1 }], sendAnnouncement: (...args) => calls.push(args) },
      match: { players: [p] } });
    assert.equal(calls[0][2], color);
  });
}

test('POTM reaches the native announcement as white and bold', () => {
  const p = player(1, 1, { playerOfTheMatch: 1 }); p.rating = 7.2;
  const calls = [], room = { players: [{ id: 1 }], sendAnnouncement: (...args) => calls.push(args) };
  createAnnouncementFontSystem().attach(room);
  announceMatchRatings({ room, match: { players: [p] } });
  assert.equal(calls.at(-1)[2], 0xffffff);
  assert.equal(calls.at(-1)[3], 'bold');
});

test('summary minutes use live time, matching the two-minute rating threshold', () => {
  const p = player(1, 1);
  p.time.inPlayTicks = 90 * 60; p.time.onFieldTicks = 180 * 60;
  const match = { winningTeamId: 1, score: { red: 0, blue: 0 }, players: [p] };
  applyMatchRatings(match);
  const messages = [];
  announceMatchRatings({ room: { players: [{ id: 1 }], sendAnnouncement: m => messages.push(m) },
    getSession: () => ({ language: 'en' }), match });
  assert.equal(p.rating, null);
  assert.match(messages[0], /RATING: \?\?/u);
  assert.match(messages[0], /MINUTES: 1\.5/u);
});

function player(id, teamId, stats = {}) {
  return {
    playerId: id,
    uid: `uid-${id}`,
    name: `P${id}`,
    teamId,
    primaryPosition: id === 2 ? 'goalkeeper' : 'forward',
    isGoalkeeper: id === 2,
    stats: {
      touches: 0, goals: 0, assists: 0, ownGoals: 0, shots: 0, shotsOnTarget: 0,
      passes: 0, completedPasses: 0, tackles: 0, interceptions: 0, ballLosses: 0,
      saves: 0, goalsConceded: 0, foulsCommitted: 0, foulsSuffered: 0,
      offsides: 0, cleanSheets: 0, slides: 0, slidePlayerContacts: 0,
      playerOfTheMatch: 0, ...stats,
    },
    cards: { yellow: 0, red: 0 },
    time: { onFieldTicks: 7 * 60 * 60 },
    extra: { positioning: { averageScore: 90 } },
    rating: null,
  };
}

test('football actions affect rating and the best player becomes player of the match', () => {
  const scorer = player(1, 1, { goals: 1, shots: 2, shotsOnTarget: 1,
    passes: 12, completedPasses: 10, tackles: 1 });
  const keeper = player(2, 2, { saves: 2, goalsConceded: 1, passes: 5, completedPasses: 4 });
  const match = { winningTeamId: 1, score: { red: 1, blue: 0 }, players: [scorer, keeper] };
  const best = applyMatchRatings(match);
  assert.equal(best.playerId, 1);
  assert.equal(scorer.stats.playerOfTheMatch, 1);
  assert.equal(keeper.stats.playerOfTheMatch, 0);
  assert.ok(scorer.rating > keeper.rating);
  assert.equal(calculatePlayerRating({ ...scorer, cards: { yellow: 0, red: 1 } }, match)
    < calculatePlayerRating({ ...scorer, cards: { yellow: 0, red: 0 } }, match), true);
});

test('xA rewards chance creation while wasting higher xG modestly lowers rating', () => {
  const creator = player(1, 1, { expectedAssists: 0.8 });
  const lowChance = player(2, 1, { expectedGoals: 0.1 });
  const highChance = player(3, 1, { expectedGoals: 0.9 });
  const match = { winningTeamId: null, score: { red: 0, blue: 0 } };
  assert.ok(calculatePlayerRating(creator, match) > calculatePlayerRating(lowChance, match));
  assert.ok(calculatePlayerRating(lowChance, match) > calculatePlayerRating(highChance, match));
});

test('ratings stay private and the winning streak follows the player-of-the-match announcement for everyone', () => {
  const announcements = [];
  const room = {
    players: [{ id: 1 }, { id: 2 }],
    sendAnnouncement(message, targetId) { announcements.push({ message, targetId }); },
  };
  const first = player(1, 1, { goals: 1, passes: 3, completedPasses: 2 });
  const second = player(2, 2, { saves: 1 });
  const match = { winningTeamId: 1, score: { red: 1, blue: 0 }, players: [first, second] };
  applyMatchRatings(match);
  announceMatchRatings({ room, match, winStreak: { teamId: 1, count: 7 },
    getSession: id => ({ language: id === 1 ? 'tr' : 'en' }) });
  assert.match(announcements.find(entry => entry.targetId === 1).message, /RATING:/u);
  assert.ok(announcements.some(entry => /MAÇIN ADAMI/u.test(entry.message)));
  assert.ok(announcements.some(entry => /PLAYER OF THE MATCH/u.test(entry.message)));
  assert.deepEqual(announcements.slice(-2), [
    { message: 'Kırmızı takım 7 maçtır kazanıyor.', targetId: 1 },
    { message: 'Red team has won 7 matches in a row.', targetId: 2 },
  ]);
  for (const id of [1, 2]) {
    const messages = announcements.filter(entry => entry.targetId === id).map(entry => entry.message);
    assert.equal(messages.length, 3);
    assert.match(messages[1], /MAÇIN ADAMI|PLAYER OF THE MATCH/u);
  }
});

test('late entrants require two minutes of in-play time, including the exact threshold', () => {
  const substitute = player(1, 1, { goals: 5, assists: 3 });
  substitute.time.inPlayTicks = 120 * 60 - 1;
  const regular = player(2, 2);
  regular.time.inPlayTicks = 120 * 60;
  const match = { winningTeamId: 1, score: { red: 5, blue: 0 }, players: [substitute, regular] };
  assert.equal(calculatePlayerRating(substitute, match), null);
  assert.equal(applyMatchRatings(match).playerId, 2);
  assert.equal(substitute.rating, null);
  assert.equal(substitute.stats.goals, 5);
  assert.equal(substitute.stats.playerOfTheMatch, 0);
  assert.ok(Number.isFinite(regular.rating));
});

test('a starter receives a rating and can win POTM in a short decisive match', () => {
  const starter = player(1, 1, { goals: 2, shots: 5, shotsOnTarget: 5 });
  starter.extra.startedMatch = true;
  starter.time.inPlayTicks = 114 * 60;
  starter.time.onFieldTicks = 140 * 60;
  const late = player(3, 1, { goals: 1 });
  late.time.inPlayTicks = 30 * 60;
  const match = { winningTeamId: 1, score: { red: 3, blue: 0 }, players: [starter, late] };
  assert.equal(applyMatchRatings(match), starter);
  assert.ok(Number.isFinite(starter.rating));
  assert.equal(late.rating, null);
  assert.equal(starter.stats.playerOfTheMatch, 1);
  const messages = [];
  announceMatchRatings({ room: { players: [{ id: 1 }, { id: 3 }],
    sendAnnouncement: (message, id) => messages.push({ message, id }) }, match,
    getSession: () => ({ language: 'tr' }) });
  assert.match(messages.find(m => m.id === 1).message, /RATING: \d+\.\d.*DAKİKA: 1\.9/u);
  assert.match(messages.find(m => m.id === 3).message, /RATING: \?\?/u);
});

test('a starter with no active playing time remains unrated', () => {
  const p = player(1, 1);
  p.extra.startedMatch = true;
  p.time.inPlayTicks = 0;
  assert.equal(calculatePlayerRating(p, { winningTeamId: 1 }), null);
});

test('unrated participants still receive all their statistics and no one wins POTM if all are unrated', () => {
  const short = player(1, 1, { goals: 1, passes: 4, completedPasses: 3 });
  short.time.inPlayTicks = 90 * 60;
  const match = { winningTeamId: 1, score: { red: 1, blue: 0 }, players: [short] };
  assert.equal(applyMatchRatings(match), null);
  assert.equal(match.playerOfTheMatch, null);
  const messages = [];
  announceMatchRatings({ room: { players: [{ id: 1 }],
    sendAnnouncement: message => messages.push(message) }, match,
    getSession: () => ({ language: 'tr' }) });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /RATING: \?\?/u);
  assert.match(messages[0], /GOL: 1/u);
  assert.match(messages[0], /PAS: 3\/4/u);
});
