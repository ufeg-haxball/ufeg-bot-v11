const defaultConfig = require("../../../config/rules/rule-control.config");

function createRuleControlSystem({ config = {}, onChange } = {}) {
  const configuredFeatures = {
    ...defaultConfig.features,
    ...config.features,
  };
  const features = new Map(
    Object.entries(configuredFeatures).map(([name, enabled]) => [name, {
      name,
      enabled: Boolean(enabled),
      available: false,
      onDisable: null,
      onEnable: null,
    }]),
  );
  let enabled = config.enabled === undefined
    ? Boolean(defaultConfig.enabled)
    : Boolean(config.enabled);
  let revision = 0;

  function ensureFeature(name) {
    if (!features.has(name)) {
      features.set(name, {
        name,
        enabled: true,
        available: false,
        onDisable: null,
        onEnable: null,
      });
    }
    return features.get(name);
  }

  function effective(feature) {
    return Boolean(enabled && feature?.enabled && feature?.available);
  }

  function invokeTransition(feature, wasEffective) {
    const isEffective = effective(feature);
    if (wasEffective === isEffective) return;
    if (isEffective) feature.onEnable?.();
    else feature.onDisable?.();
  }

  function getState() {
    return {
      enabled,
      revision,
      features: Object.fromEntries(
        [...features].map(([name, feature]) => [name, {
          enabled: feature.enabled,
          available: feature.available,
          active: effective(feature),
        }]),
      ),
    };
  }

  function emit(change) {
    revision += 1;
    const event = { ...change, revision, state: getState() };
    onChange?.(event);
    return event;
  }

  function registerFeature(name, {
    available = true,
    onDisable: disableHandler,
    onEnable: enableHandler,
  } = {}) {
    const feature = ensureFeature(name);
    const wasAvailable = feature.available;
    const wasEffective = effective(feature);
    feature.available = Boolean(available);
    feature.onDisable = typeof disableHandler === "function" ? disableHandler : null;
    feature.onEnable = typeof enableHandler === "function" ? enableHandler : null;
    if (wasAvailable) invokeTransition(feature, wasEffective);
    return feature;
  }

  function isFeatureEnabled(name) {
    return effective(features.get(name));
  }

  function setEnabled(value, metadata = {}) {
    const next = Boolean(value);
    if (enabled === next) {
      return { changed: false, reason: "unchanged", state: getState() };
    }
    const previous = new Map(
      [...features].map(([name, feature]) => [name, effective(feature)]),
    );
    enabled = next;
    for (const [name, feature] of features) {
      invokeTransition(feature, previous.get(name));
    }
    return {
      changed: true,
      ...emit({ type: "master", enabled, metadata }),
    };
  }

  function setFeatureEnabled(name, value, metadata = {}) {
    const feature = features.get(name);
    if (!feature) {
      return { changed: false, reason: "unknown", state: getState() };
    }
    if (!feature.available) {
      return { changed: false, reason: "unavailable", state: getState() };
    }
    const next = Boolean(value);
    if (feature.enabled === next) {
      return { changed: false, reason: "unchanged", state: getState() };
    }
    const wasEffective = effective(feature);
    feature.enabled = next;
    invokeTransition(feature, wasEffective);
    return {
      changed: true,
      ...emit({ type: "feature", feature: name, enabled: next, metadata }),
    };
  }

  return {
    getState,
    isEnabled: () => enabled,
    isFeatureEnabled,
    registerFeature,
    setEnabled,
    setFeatureEnabled,
  };
}

module.exports = { createRuleControlSystem };
