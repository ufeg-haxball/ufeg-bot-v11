const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createRuleControlSystem,
} = require("../../src/football/rules/rule-control.system");

test("ana anahtar tum kayitli futbol ozelliklerini birlikte acar ve kapatir", () => {
  const disabled = [];
  const enabled = [];
  const system = createRuleControlSystem();
  system.registerFeature("offside", {
    onDisable: () => disabled.push("offside"),
    onEnable: () => enabled.push("offside"),
  });
  system.registerFeature("slide", {
    onDisable: () => disabled.push("slide"),
    onEnable: () => enabled.push("slide"),
  });

  assert.equal(system.isFeatureEnabled("offside"), true);
  assert.equal(system.setEnabled(false).changed, true);
  assert.deepEqual(disabled, ["offside", "slide"]);
  assert.equal(system.isFeatureEnabled("offside"), false);
  assert.equal(system.setEnabled(true).changed, true);
  assert.deepEqual(enabled, ["offside", "slide"]);
  assert.equal(system.isFeatureEnabled("slide"), true);
});

test("tekil ayar ana bot kapanip acilsa da tercihini korur", () => {
  let cleanupCount = 0;
  const system = createRuleControlSystem();
  system.registerFeature("foul", { onDisable: () => { cleanupCount += 1; } });

  system.setFeatureEnabled("foul", false);
  assert.equal(cleanupCount, 1);
  system.setEnabled(false);
  system.setEnabled(true);
  assert.equal(system.isFeatureEnabled("foul"), false);
  assert.equal(cleanupCount, 1);
});

test("gelecek kurallar listelenir fakat baglanmadan aktif edilemez", () => {
  const system = createRuleControlSystem();
  const state = system.getState();

  assert.equal(state.features.throwIn.available, false);
  assert.equal(state.features.corner.available, false);
  assert.equal(system.isFeatureEnabled("corner"), false);
  assert.equal(system.setFeatureEnabled("corner", false).reason, "unavailable");
});

test("baslangic ayari ana botu ve tekil ozellikleri pasif baslatabilir", () => {
  const system = createRuleControlSystem({
    config: { enabled: false, features: { offside: false } },
  });
  system.registerFeature("offside");
  system.registerFeature("ballCurve");

  assert.equal(system.isEnabled(), false);
  assert.equal(system.isFeatureEnabled("offside"), false);
  assert.equal(system.isFeatureEnabled("ballCurve"), false);
  system.setEnabled(true);
  assert.equal(system.isFeatureEnabled("offside"), false);
  assert.equal(system.isFeatureEnabled("ballCurve"), true);
});
