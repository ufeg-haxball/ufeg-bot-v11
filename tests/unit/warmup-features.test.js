const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');
const { loadWarmupStadium } = require('../../src/room/maps/stadium-loader');
test('production warmup never charges, spins or slides despite contact and held kick', () => {
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false });
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 1, y: 0 }, radius: 7.8, gravity: { x: 0, y: 0 } };
  const player = { id: 1, team: { id: 1 }, input: 24, isKicking: true,
    disc: { pos: { x: -23, y: 0 }, speed: { x: 1, y: 0 }, radius: 15, gravity: { x: 0, y: 0 }, damping: 0.96 } };
  const writes = [];
  config.currentMapType = 'warmup';
  config.room = { players: [player], gameState: { state: 1 }, stadium: loadWarmupStadium(API.Utils),
    getBall: () => ball, getPlayer: () => player, getPlayerDisc: () => player.disc,
    setDiscProperties: (...args) => writes.push(args), setPlayerDiscProperties: (...args) => writes.push(args) };
  try {
    for (let i = 0; i < 240; i++) config.onGameTick();
    config.onPlayerBallKick(1);
    assert.equal(config.ballCurveSystem.getState().players.size, 0);
    assert.equal(config.ballCurveSystem.getState().activeSpin, null);
    assert.equal(config.slideSystem.getState().players.size, 0);
    assert.equal(writes.length, 0);
  } finally { config.finalize(); }
});
