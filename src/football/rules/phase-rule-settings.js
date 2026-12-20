function merge(base, overrides) {
  const result = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(base?.[key], value) : value;
  }
  return result;
}

// Keep the system's settings reference stable; restore its original values
// automatically when moving back to the full-size match.
function installLittleMatchSettings(settings, overrides, getPhase) {
  if (!settings) return;
  const little = merge(settings, overrides);
  for (const key of Object.keys(overrides)) {
    const original = settings[key];
    Object.defineProperty(settings, key, { enumerable: true, configurable: true,
      get: () => getPhase() === 'little_match' ? little[key] : original });
  }
}

module.exports = { installLittleMatchSettings };
