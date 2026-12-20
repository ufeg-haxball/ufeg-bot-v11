const assert = require("node:assert/strict");
const test = require("node:test");

const {
  validatePlayerName,
} = require("../../src/room/players/player-name.validator");

test("Türkçe ve İngilizce güvenli nickleri kabul eder", () => {
  assert.deepEqual(validatePlayerName("Örnek_1907"), {
    valid: true,
    displayName: "Örnek_1907",
    nameKey: "örnek_1907",
  });
});

test("farklı alfabelerde yazılmış güvenli nickleri kabul eder", () => {
  assert.equal(validatePlayerName("Сокол").valid, true);
  assert.equal(validatePlayerName("Αλέξανδρος").valid, true);
  assert.equal(validatePlayerName("محمد").valid, true);
  assert.equal(validatePlayerName("日本選手").valid, true);
});

test("özel boşluk ve görünmez karakterleri reddeder", () => {
  assert.equal(validatePlayerName("De\u200Bmo").valid, false);
  assert.equal(validatePlayerName("Demo\u00A0TR").valid, false); // Alt+0160
});

for (const name of ['Demo⚽', '⚽️🙂', 'Demo👨‍👩‍👧‍👦', 'Demo👍🏽', 'Demo🇹🇷', 'Demo1️⃣',
  '[Demo]', 'Demo-TR', '★Demo★', 'Demo™', 'Demo./#[]$%', '..', 'oo', 'Ｄemo', '𝔻emo', 'Dеmo', 'Ρlayer', 'De\u0301mo', 'हिन्दी']) {
  test(`emoji and special-character nickname is accepted: ${name}`, () => {
    const result = validatePlayerName(name);
    assert.equal(result.valid, true);
    assert.equal(result.displayName, name.normalize('NFKC'));
  });
}

for (const name of ['', 'o', '⚽', '👍🏽', '🇹🇷', '👨‍👩‍👧‍👦', ' o ', 'o  ', '   ', 'o\u0301']) {
  test(`nickname length limits cannot be bypassed: ${JSON.stringify(name)}`, () => {
    assert.deepEqual(validatePlayerName(name), { valid: false, reason: 'length' });
  });
}

test('account validation leaves the maximum nickname length to HaxBall', () => {
  assert.equal(validatePlayerName('a'.repeat(21)).valid, true);
  assert.equal(validatePlayerName('a'.repeat(100)).valid, true);
});

for (const name of ['De\u200Dmo', 'De\uFE0Fmo', 'De\u202Emo', 'De\u0000mo',
  'Demo\u115F', 'Demo\u3164', 'Demo\u2800', 'Demo\uE000', 'Demo\uD800', 'Demo\u00A0TR',
  'Demo\u1680TR', '\u0301ab', 'Demo\uFFA0', 'Demo\u2060', ' \u0301ab']) {
  test(`invisible or deceptive nickname remains rejected: ${JSON.stringify(name)}`, () => {
    assert.equal(validatePlayerName(name).valid, false);
  });
}

test("normal boşlukları düzenler ve hesap anahtarını aynı tutar", () => {
  assert.deepEqual(validatePlayerName(' Demo  TR '), {
    valid: true,
    displayName: 'Demo TR',
    nameKey: 'demo tr',
  });
});
