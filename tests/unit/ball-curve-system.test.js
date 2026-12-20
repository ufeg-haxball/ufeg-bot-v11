const productionConfig = require('../../config/rules/ball-curve.config');
require("../fixtures/reference-physics");
const assert = require("node:assert/strict");
const test = require("node:test");
const defaultConfig = require("../../config/rules/ball-curve.config");
const minimumContactTicks = Math.round(defaultConfig.contact.minSeconds * defaultConfig.ticksPerSecond);
const { getGoalKickTargetSpeed } = require('../../src/football/ball/goal-kick-power');
const goalKickPower = require('../../config/rules/goal-kick.config').chargedKick;

test('production free kicks without a charge or spin keep native kick power', () => {
  const f = createFixture({ deferred: true, config: productionConfig });
  f.ball.damping = 0.99;
  f.ball.speed = { x: 7.05, y: 0 };
  const context = { teamId: 1, spot: { x: -1450, y: 0 },
    field: require('../../config/rules/pitch.config').field, power: goalKickPower };
  const goalSpeed = getGoalKickTargetSpeed(f.ball, 0, 7.05, context);
  f.system.handlePlayerBallKick(7, { isSetPiece: true, freeKick: context });
  assert.equal(f.ball.speed.x, 7.05, 'never change the running native solver');
  f.flush();
  assert.equal(f.ball.speed.x, 7.05);
  assert.ok(f.ball.speed.x < goalSpeed);
});

for (const ticks of [Math.round(productionConfig.contact.minSeconds * productionConfig.ticksPerSecond),
  Math.round(productionConfig.contact.maxSeconds * productionConfig.ticksPerSecond)]) test(`a charged free kick stays between normal and goal-kick power (${ticks} ticks)`, () => {
  const speeds = {};
  for (const kind of ['ordinary', 'freeKick', 'goalKick']) {
    const f = createFixture({ config: productionConfig }); f.ball.damping = 0.99;
    f.chargeWithTurn(ticks);
    f.ball.speed = { x: 7.05, y: 0 };
    const context = { teamId: 1, spot: { x: -1450, y: 0 },
      field: require('../../config/rules/pitch.config').field, power: goalKickPower };
    const result = f.system.handlePlayerBallKick(7, { isSetPiece: true,
      ...(kind === 'ordinary' ? {} : { [kind]: context }) });
    speeds[kind] = result.targetSpeed;
  }
  assert.ok(speeds.freeKick > speeds.ordinary, JSON.stringify(speeds));
  assert.ok(speeds.freeKick < speeds.goalKick, JSON.stringify(speeds));
});

const {
  createBallCurveSystem,
} = require("../../src/football/ball/ball-curve.system");

function createFixture({ rotation = 0, deferred = false, config = defaultConfig } = {}) {
  const updates = [];
  const announcements = [];
  const pending = [];
  const ball = {
    pos: { x: 0, y: 0 },
    radius: 10,
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
  };
  const player = {
    id: 7,
    team: { id: 1 },
    input: 8,
    disc: {
      pos: { x: Math.cos(rotation) * 25, y: Math.sin(rotation) * 25 },
      radius: 15,
      speed: { x: Math.cos(rotation), y: Math.sin(rotation) },
    },
  };
  const room = {
    players: [player],
    getBall: () => ball,
    getPlayer: (playerId) => (playerId === player.id ? player : null),
    sendAnnouncement(message, targetId, color, style, sound) {
      announcements.push({ message, targetId, color, style, sound });
    },
    setDiscProperties(discId, properties) {
      updates.push({ discId, ...properties });
      if (properties.xspeed !== undefined) ball.speed.x = properties.xspeed;
      if (properties.yspeed !== undefined) ball.speed.y = properties.yspeed;
      if (properties.xgravity !== undefined) {
        ball.gravity.x = properties.xgravity;
      }
      if (properties.ygravity !== undefined) {
        ball.gravity.y = properties.ygravity;
      }
    },
  };
  const system = createBallCurveSystem({
    getRoom: () => room,
    config,
    runAfterGameTick: deferred ? (callback) => pending.push(callback) : (callback) => callback(),
  });

  function flush() {
    for (const callback of pending.splice(0)) callback();
  }

  function tick(count = 1) {
    for (let index = 0; index < count; index += 1) {
      // HaxBall xgravity/ygravity değerlerini her fizik karesinde uygular.
      ball.speed.x += ball.gravity.x;
      ball.speed.y += ball.gravity.y;
      system.handleGameTick();
    }
  }

  function turnTo(angle) {
    player.disc.speed.x = Math.cos(angle);
    player.disc.speed.y = Math.sin(angle);
  }

  function orbitTo(angle, speed = 1) {
    angle += rotation;
    player.disc.pos.x = ball.pos.x + Math.cos(angle) * 25;
    player.disc.pos.y = ball.pos.y + Math.sin(angle) * 25;
    player.disc.speed.x = -Math.sin(angle) * speed;
    player.disc.speed.y = Math.cos(angle) * speed;
  }

  function kick(speed = 6, angle = rotation) {
    ball.speed.x = Math.cos(angle) * speed;
    ball.speed.y = Math.sin(angle) * speed;
    return system.handlePlayerBallKick(player.id);
  }

  function chargeWithTurn(contactTicks = minimumContactTicks, turnAngle = 0.7) {
    tick(contactTicks - 1);
    orbitTo(turnAngle);
    tick();
  }

  return {
    announcements,
    ball,
    chargeWithTurn,
    flush,
    kick,
    orbitTo,
    player,
    room,
    system,
    tick,
    turnTo,
    updates,
  };
}

for (const kind of ['ordinary', 'goalKick', 'freeKick', 'corner']) {
  for (const turned of [false, true]) {
    test(`production charged ${kind}: deferred power with ${turned ? 'turn' : 'no turn'} and released set-piece direction`, () => {
      const f = createFixture({ config: productionConfig, deferred: true });
      const ticks = Math.round(productionConfig.contact.maxSeconds * productionConfig.ticksPerSecond);
      if (turned) f.chargeWithTurn(ticks, 0.7);
      else f.tick(ticks);
      const context = { teamId: 1, spot: { x: -1450, y: 0 },
        field: require('../../config/rules/pitch.config').field, power: goalKickPower };
      const setPiece = kind !== 'ordinary';
      f.player.input = setPiece ? 16 : 24;
      f.ball.speed = { x: 7.05, y: 0 };
      f.ball.damping = 0.99;
      const result = f.system.handlePlayerBallKick(7, { isSetPiece: setPiece,
        ...(kind === 'corner' ? { corner: true } : setPiece ? { [kind]: context } : {}) });
      assert.equal(result.activated, true);
      assert.equal(Boolean(result.spin), turned);
      assert.equal(f.ball.speed.x, 7.05, 'never mutate the running collision solver');
      f.flush();
      assert.ok(Math.hypot(f.ball.speed.x, f.ball.speed.y) > 7.05);
      assert.ok(Math.abs(Math.hypot(f.ball.speed.x, f.ball.speed.y) - result.targetSpeed) < 1e-9);
      if (!turned) assert.deepEqual(f.ball.gravity, { x: 0, y: 0 });
    });
  }
}

test('production open play retains a native shot when directions are released with a full bar', () => {
  const f = createFixture({ config: productionConfig, deferred: true });
  f.chargeWithTurn(Math.round(productionConfig.contact.maxSeconds * productionConfig.ticksPerSecond));
  f.player.input = 16;
  f.ball.speed = { x: 7.05, y: 0 };
  assert.deepEqual(f.system.handlePlayerBallKick(7), { activated: false, reason: 'direction_released' });
  f.flush();
  assert.deepEqual(f.ball.speed, { x: 7.05, y: 0 });
  assert.equal(f.system.getState().activeSpin, null);
});

test('goal-kick-only range boost retains the existing spin profile and kick direction', () => {
  const goalConfig = require('../../config/rules/goal-kick.config');
  const ordinary = createFixture();
  const goal = createFixture();
  for (const f of [ordinary, goal]) {
    f.chargeWithTurn(Math.round(defaultConfig.contact.maxSeconds * defaultConfig.ticksPerSecond));
    f.ball.speed = { x: 6, y: 2 };
    f.ball.damping = 0.99;
  }
  const normal = ordinary.system.handlePlayerBallKick(7, { isSetPiece: true });
  const boosted = goal.system.handlePlayerBallKick(7, { isSetPiece: true,
    goalKick: { teamId: 1, spot: goalConfig.spots.leftTop, field: goalConfig.field, power: goalConfig.chargedKick } });
  assert.equal(boosted.activated, true);
  assert.ok(boosted.targetSpeed > normal.targetSpeed);
  assert.equal(boosted.spin.totalCurveAngle, normal.spin.totalCurveAngle);
  assert.equal(boosted.spin.totalTicks, normal.spin.totalTicks);
  assert.ok(Math.abs(goal.ball.speed.x / goal.ball.speed.y - 3) < 1e-9);
});

test("bar açılmadan önce vuruş normal hızda ve falsosuz kalır", () => {
  const fixture = createFixture();
  fixture.tick(minimumContactTicks - 1);

  const result = fixture.kick();

  assert.deepEqual(result, { activated: false, reason: "charge_not_ready" });
  assert.equal(fixture.ball.speed.x, 6);
  assert.equal(fixture.updates.length, 0);
  assert.equal(fixture.system.getState().activeSpin, null);
});

test("bar açılmadan anlamlı dönüş olsa da falso ve hız artışı uygulanmaz", () => {
  const fixture = createFixture();
  fixture.tick(19);
  fixture.orbitTo(0.4);
  fixture.tick();

  const result = fixture.kick();

  assert.deepEqual(result, { activated: false, reason: "charge_not_ready" });
  assert.deepEqual(fixture.ball.speed, { x: 6, y: 0 });
  assert.deepEqual(fixture.ball.gravity, { x: 0, y: 0 });
  assert.equal(fixture.updates.length, 0);
  assert.equal(fixture.system.getState().players.get(7).contactTicks, 0);
});

test("bar açıkken yön tuşları bırakılırsa vuruş normal hızda ve falsosuz kalır", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn(240, 70 * Math.PI / 180);
  fixture.player.input = 16;

  const result = fixture.kick();

  assert.deepEqual(result, { activated: false, reason: "direction_released" });
  assert.deepEqual(fixture.ball.speed, { x: 6, y: 0 });
  assert.deepEqual(fixture.ball.gravity, { x: 0, y: 0 });
  assert.equal(fixture.system.getState().activeSpin, null);
  assert.equal(fixture.updates.length, 0);
});

test("bar açıkken yön ve kick birlikte basılıysa mevcut şarjlı falso çalışır", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn(240, 70 * Math.PI / 180);
  fixture.player.input = 16 | 8;

  const result = fixture.kick();

  assert.equal(result.activated, true);
  assert.ok(result.targetSpeed > 6);
  assert.ok(result.spin);
});

test("başka oyuncunun açık barı şarjlı veya falsolu vuruş hakkı vermez", () => {
  const fixture = createFixture();
  const other = { id: 8, team: { id: 2 }, disc: {
    pos: { x: -26.5, y: 0 }, radius: 15, speed: { x: 1, y: 0 },
  } };
  fixture.room.players.push(other);
  fixture.room.getPlayer = (id) => id === 8 ? other : fixture.player;
  fixture.tick(59);
  other.disc.pos = { x: Math.cos(Math.PI + 0.4) * 26.5,
    y: Math.sin(Math.PI + 0.4) * 26.5 };
  fixture.tick();
  assert.equal(fixture.system.getState().players.get(8).contactTicks, 60);
  fixture.ball.speed = { x: 6, y: 0 };
  const result = fixture.system.handlePlayerBallKick(8);
  assert.deepEqual(result, { activated: false, reason: "charge_not_ready" });
  assert.deepEqual(fixture.ball.speed, { x: 6, y: 0 });
  assert.equal(fixture.system.getState().activeSpin, null);
});

test("şarjlı vuruş gücü 0,75 ile üç saniye arasında artar", () => {
  const minimum = createFixture();
  minimum.tick(minimumContactTicks);
  const minimumResult = minimum.kick();

  const maximum = createFixture();
  maximum.tick(Math.round(defaultConfig.contact.maxSeconds * defaultConfig.ticksPerSecond));
  const maximumResult = maximum.kick();

  assert.equal(minimumResult.chargeRatio, 0);
  assert.ok(Math.abs(minimumResult.targetSpeed - 9.45) < 1e-9);
  assert.ok(Math.abs(minimum.ball.speed.x - 9.45) < 1e-9);
  assert.equal(maximumResult.chargeRatio, 1);
  assert.ok(Math.abs(maximumResult.targetSpeed - 12.6) < 1e-9);
  assert.ok(Math.abs(maximum.ball.speed.x - 12.6) < 1e-9);
  minimum.tick(30);
  maximum.tick(30);
  assert.ok(Math.abs(minimum.ball.speed.x - 9.45) < 1e-9);
  assert.ok(Math.abs(maximum.ball.speed.x - 12.6) < 1e-9);
});

test("çıkış hızı son azaltma öncesindeki seviyeye döner; toplam kavis korunur", () => {
  const previousConfig = {
    ...defaultConfig,
    chargedKick: { minSpeedMultiplier: 0.7875, maxSpeedMultiplier: 1.05, maxBallSpeed: 9 },
  };
  for (const contactTicks of [60, 150, 240, 360]) {
    for (const speed of [0, 6, 7.05, 11, 20]) {
      for (const angle of [0, Math.PI / 4, Math.PI / 2]) {
        for (const turn of [0, -Math.PI / 2, Math.PI / 2]) {
          const previous = createFixture({ rotation: angle, config: previousConfig });
          const current = createFixture({ rotation: angle });
          previous.chargeWithTurn(contactTicks, turn);
          current.chargeWithTurn(contactTicks, turn);
          const before = previous.kick(speed);
          const after = current.kick(speed);
          assert.ok(Math.abs(after.targetSpeed - before.targetSpeed * 2) < 1e-9);
          assert.ok(Math.abs(Math.hypot(current.ball.speed.x, current.ball.speed.y) -
            after.targetSpeed) < 1e-9);
          if (before.spin) {
            assert.equal(after.spin.totalCurveAngle, before.spin.totalCurveAngle);
            assert.equal(after.spin.totalTicks, before.spin.totalTicks);
            assert.equal(after.spin.direction, before.spin.direction);
          } else assert.equal(after.spin, null);
        }
      }
    }
  }
});

test("çıkış hızı vuruşta belirlenir ve uçuş sırasında ek itiş uygulanmaz", () => {
  const fixture = createFixture();
  fixture.tick(240);
  fixture.kick();
  const launchSpeed = fixture.ball.speed.x;
  assert.ok(launchSpeed > 6);

  fixture.tick(30);
  const acceleratedSpeed = fixture.ball.speed.x;
  assert.equal(acceleratedSpeed, launchSpeed);
  fixture.tick(60);

  assert.equal(fixture.ball.speed.x, acceleratedSpeed);
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
});

test("top çevresinde önce negatif sonra pozitif dönüşte son dönüş kullanılır", () => {
  const fixture = createFixture();
  fixture.tick(58);
  fixture.orbitTo(-0.6);
  fixture.tick();
  fixture.orbitTo(0.4);
  fixture.tick();

  const result = fixture.kick();

  assert.equal(result.spin.direction, 1);
  fixture.tick();
  assert.ok(fixture.ball.gravity.y > 0);
});

test("top çevresinde önce pozitif sonra negatif dönüşte son dönüş kullanılır", () => {
  const fixture = createFixture();
  fixture.tick(58);
  fixture.orbitTo(0.6);
  fixture.tick();
  fixture.orbitTo(-0.4);
  fixture.tick();

  const result = fixture.kick();

  assert.equal(result.spin.direction, -1);
  fixture.tick();
  assert.ok(fixture.ball.gravity.y < 0);
});

test("anlamlı bir dönüş yoksa top düz gider", () => {
  const fixture = createFixture();
  fixture.tick(60);

  const result = fixture.kick();

  assert.equal(result.spin, null);
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
});

test("oyuncu yönünü düzeltip kısa süre düz kalırsa eski dönüş silinir", () => {
  const fixture = createFixture();
  fixture.tick(58);
  fixture.orbitTo(-0.7);
  fixture.tick();
  fixture.orbitTo(0);
  fixture.tick();
  fixture.tick(24);

  const result = fixture.kick();

  assert.equal(result.spin, null);
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
});

test("aynı yöndeki son dönüş açıları birikerek falso derecesini belirler", () => {
  const fixture = createFixture();
  fixture.tick(57);
  fixture.orbitTo(0.1);
  fixture.tick();
  fixture.orbitTo(0.2);
  fixture.tick();
  fixture.orbitTo(0.3);
  fixture.tick();

  const result = fixture.kick();

  assert.ok(Math.abs(result.spin.turnAmount - 0.3) < 1e-9);
});

test("klavye inputu değil oyuncunun top çevresindeki gerçek temas açısı ölçülür", () => {
  const fixture = createFixture();
  fixture.player.input = 2;
  fixture.tick(58);
  fixture.orbitTo(0.2);
  fixture.tick();
  fixture.orbitTo(0.4);
  fixture.tick();

  const result = fixture.kick();

  assert.ok(Math.abs(result.spin.turnAmount - 0.4) < 1e-9);
});

test("oyuncunun hız yönü değişse bile temas açısı değişmiyorsa falso oluşmaz", () => {
  const fixture = createFixture();
  fixture.tick(58);
  fixture.turnTo(0.8);
  fixture.tick();
  fixture.turnTo(-0.8);
  fixture.tick();

  const result = fixture.kick();

  assert.equal(result.spin, null);
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
});

test("ölçülen gerçek dönüş açısı 31,5 derecede kesilmez", () => {
  const fixture = createFixture();
  fixture.tick(59);
  fixture.orbitTo(1.2);
  fixture.tick();

  const result = fixture.kick();

  assert.ok(Math.abs(result.spin.turnAmount - 1.2) < 1e-9);
  assert.match(fixture.announcements[0].message, /68\.8°/);
});

test("son dönüş zaman aşımına uğrarsa şarjlı vuruş falsosuz devam eder", () => {
  const fixture = createFixture();
  fixture.tick(60);
  fixture.orbitTo(0.7);
  fixture.tick();
  fixture.tick(24);

  const result = fixture.kick();

  assert.equal(result.activated, true);
  assert.equal(result.spin, null);
  assert.ok(result.targetSpeed > 6 * defaultConfig.chargedKick.minSpeedMultiplier);
});

test("yatay vuruşta falso ağırlıklı ygravity üzerinden uygulanır", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn();

  fixture.kick(6, 0);
  fixture.tick();
  const result = { spin: fixture.system.getState().activeSpin };

  assert.ok(Math.abs(result.spin.curveGravity.x) < Math.abs(result.spin.curveGravity.y) * 0.0001);
  assert.notEqual(result.spin.curveGravity.y, 0);
});

test("dikey vuruşta falso ağırlıklı xgravity üzerinden uygulanır", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn();

  fixture.kick(6, Math.PI / 2);
  fixture.tick();
  const result = { spin: fixture.system.getState().activeSpin };

  assert.notEqual(result.spin.curveGravity.x, 0);
  assert.ok(Math.abs(result.spin.curveGravity.y) < Math.abs(result.spin.curveGravity.x) * 0.0001);
});

test("çapraz vuruşta xgravity ve ygravity birlikte çalışır", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn();

  fixture.kick(6, Math.PI / 4);
  fixture.tick();
  const result = { spin: fixture.system.getState().activeSpin };

  assert.notEqual(result.spin.curveGravity.x, 0);
  assert.notEqual(result.spin.curveGravity.y, 0);
});

test("topla oyuncu arasındaki küçük boşluk teması bozmaz", () => {
  const fixture = createFixture();
  fixture.ball.pos.x = -6;
  fixture.tick(60);

  assert.equal(fixture.kick().activated, true);
});

test("falso kararı test için yalnız vuruş yapan oyuncuya anons edilir", () => {
  const active = createFixture();
  active.chargeWithTurn();
  active.kick();

  assert.equal(active.announcements.length, 1);
  assert.match(active.announcements[0].message, /FALSO AKTİF/);
  assert.equal(active.announcements[0].targetId, active.player.id);

  const inactive = createFixture();
  inactive.tick(60);
  inactive.kick();

  assert.equal(inactive.announcements.length, 1);
  assert.match(inactive.announcements[0].message, /FALSO YOK/);
  assert.equal(inactive.announcements[0].targetId, inactive.player.id);
});

test("çok kısa temas kopmasında şarj sıfırlanmaz", () => {
  const fixture = createFixture();
  fixture.tick(30);
  fixture.ball.pos.x = -7;
  fixture.tick(6);
  fixture.ball.pos.x = 0;
  fixture.tick(30);

  assert.equal(fixture.kick().activated, true);
});

test("vuruş anında sert yavaşlayan oyuncunun şarjı ve falsosu iptal edilir", () => {
  const fixture = createFixture();
  fixture.player.disc.speed.x = 1.5;
  fixture.tick(59);
  fixture.turnTo(0.7);
  fixture.player.disc.speed.x *= 1.5;
  fixture.player.disc.speed.y *= 1.5;
  fixture.tick();
  fixture.player.disc.speed.x = 0.3;
  fixture.player.disc.speed.y = 0;

  const result = fixture.kick();

  assert.deepEqual(result, { activated: false, reason: "player_slowing" });
  assert.deepEqual(fixture.updates, []);
  assert.equal(fixture.system.getState().activeSpin, null);
});

test("yeni normal vuruş aktif falsoyu ve top gravity değerlerini temizler", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn();
  fixture.kick();
  fixture.tick();
  assert.notEqual(fixture.ball.gravity.y, 0);
  fixture.player.disc.pos.x = 1000;
  fixture.tick(7);

  const secondKick = fixture.kick();

  assert.deepEqual(secondKick, { activated: false, reason: "no_contact" });
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
  assert.equal(fixture.system.getState().activeSpin, null);
});

test("falso süresi bitince topun gravity değerleri normale döner", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn();
  const { spin } = fixture.kick();

  fixture.tick(spin.totalTicks);

  assert.equal(fixture.system.getState().activeSpin, null);
  assert.equal(fixture.ball.gravity.x, 0);
  assert.equal(fixture.ball.gravity.y, 0);
});

test("durmuş top ve sıfır hızlı vuruş NaN gravity üretmez", () => {
  const stationary = createFixture();
  stationary.chargeWithTurn();
  assert.equal(stationary.kick(0).spin, null);
  assert.ok(stationary.updates.every((update) =>
    Object.values(update).every(Number.isFinite)));

  const fixture = createFixture();
  fixture.chargeWithTurn();
  fixture.kick();
  fixture.ball.speed.x = 0;
  fixture.ball.speed.y = 0;
  fixture.ball.gravity.x = 0;
  fixture.ball.gravity.y = 0;
  fixture.tick();
  assert.equal(fixture.system.getState().activeSpin, null);
});

test("180 derece sınırını geçen temas açısı küçük gerçek dönüş olarak ölçülür", () => {
  const fixture = createFixture({ rotation: 179 * Math.PI / 180 });
  fixture.tick(59);
  fixture.orbitTo(5 * Math.PI / 180);
  fixture.tick();
  const { spin } = fixture.kick();
  assert.equal(spin.direction, 1);
  assert.ok(Math.abs(spin.turnAmount - 5 * Math.PI / 180) < 1e-12);
});

test("haritanın başlangıç gravity'si falso sonunda geri yüklenir", () => {
  const fixture = createFixture();
  fixture.ball.gravity = { x: 0.002, y: -0.003 };
  fixture.chargeWithTurn();
  fixture.kick();
  fixture.system.resetAll();
  assert.deepEqual(fixture.ball.gravity, { x: 0.002, y: -0.003 });
});

test("gecikmiş falso yazıları yeni normal vuruşa veya sıfırlamaya taşınmaz", () => {
  for (const stop of ['kick', 'reset']) {
    const fixture = createFixture({ deferred: true });
    fixture.chargeWithTurn();
    fixture.kick();
    if (stop === 'kick') fixture.kick(4, Math.PI / 2);
    else fixture.system.resetAll();
    fixture.flush();
    assert.deepEqual(fixture.ball.gravity, { x: 0, y: 0 });
    assert.ok(Math.abs(fixture.ball.speed.x) < 1e-12 || stop === 'reset');
  }
});

test("aynı karede tekrarlanan sıfırlamalar gravity geri yüklemesini kaybetmez", () => {
  const fixture = createFixture({ deferred: true });
  fixture.chargeWithTurn();
  fixture.kick();
  fixture.flush();
  fixture.tick();
  fixture.flush();
  assert.notEqual(fixture.ball.gravity.y, 0);
  fixture.system.resetAll();
  fixture.system.resetAll();
  fixture.flush();
  assert.deepEqual(fixture.ball.gravity, { x: 0, y: 0 });
});

test("harita değişince eski top için bekleyen yazılar yeni topun gravity'sini bozmaz", () => {
  const fixture = createFixture({ deferred: true });
  fixture.chargeWithTurn();
  fixture.kick();
  const newBall = { ...fixture.ball, gravity: { x: 0.01, y: 0.02 } };
  fixture.room.getBall = () => newBall;
  fixture.system.resetAll();
  fixture.flush();
  assert.equal(fixture.updates.length, 0);
  assert.deepEqual(newBall.gravity, { x: 0.01, y: 0.02 });
});

test("düz ve falsolu vuruşlarda çıkış hızı yalnız bir kez yazılır", () => {
  for (const turn of [0, 0.7]) {
    const fixture = createFixture();
    fixture.chargeWithTurn(240, turn);
    fixture.kick();
    fixture.tick(120);
    assert.equal(fixture.updates.filter((update) => update.xspeed !== undefined).length, 1);
  }
});

test("sıfırlama eski vuruşun bekleyen çıkış hızı yazısını iptal eder", () => {
  const fixture = createFixture({ deferred: true });
  fixture.tick(240);
  fixture.kick();
  fixture.system.resetAll();
  fixture.flush();
  assert.equal(fixture.ball.speed.x, 6);
  assert.equal(fixture.updates.length, 0);
  assert.equal(fixture.system.getState().flight, null);
  assert.deepEqual(fixture.ball.gravity, { x: 0, y: 0 });
});

test("vuran oyuncu ayrılınca uçuş aniden kesilmez", () => {
  const fixture = createFixture();
  fixture.chargeWithTurn(240);
  fixture.kick();
  fixture.tick(10);
  fixture.system.handlePlayerLeave(fixture.player.id);
  assert.ok(fixture.system.getState().activeSpin);
  fixture.tick();
  assert.ok(fixture.system.getState().activeSpin);
});
