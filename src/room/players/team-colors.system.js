const settings = require('../../../config/team-colors.json');

function readableTextColor(colors, preferred = 0xffffff) {
  if (!colors.length) return preferred;
  const luminance = color => {
    const channels = [16, 8, 0].map(shift => {
      const value = ((color >>> shift) & 255) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const backgrounds = colors.map(luminance);
  const contrast = (text, background) => (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  const minimum = text => Math.min(...backgrounds.map(background => contrast(text, background)));
  // Retain a kit's own lettering when it is readable on every stripe.
  if (minimum(luminance(preferred)) >= 4.5) return preferred;
  const black = minimum(0), white = minimum(1);
  if (black !== white) return black > white ? 0x000000 : 0xffffff;
  // Mixed black/white stripes cannot all contrast with a single text colour.
  // In a tie favour the stripe under the centre of the number.
  return backgrounds[Math.floor(backgrounds.length / 2)] > 0.179 ? 0x000000 : 0xffffff;
}

function normalizeKitName(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/ı/gu, 'i').replace(/[^a-z0-9]/gu, '');
}

function createTeamColorCatalog(config = settings) {
  const aliases = new Map();
  const groups = new Set(['original', 'solid', 'clubs', 'countries', 'superlig']);
  const invalid = id => { throw new Error(`invalid_team_colors_configuration: ${id}`); };
  const color = (value, id) => {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/iu.test(value)) invalid(id);
    return parseInt(value.slice(1), 16);
  };
  if (!Array.isArray(config?.presets)) invalid('presets');
  const presets = config.presets.map(entry => {
    if (!entry || typeof entry.id !== 'string' || !/^[a-z0-9-]+$/u.test(entry.id) || !groups.has(entry.group)
      || !['tr', 'en'].every(language => typeof entry.name?.[language] === 'string' && entry.name[language].trim())
      || !Array.isArray(entry.aliases) || !entry.aliases.every(alias => typeof alias === 'string' && normalizeKitName(alias))
      || !Number.isInteger(entry.angle) || entry.angle < -180 || entry.angle > 180
      || !Array.isArray(entry.colors) || entry.colors.length < 1 || entry.colors.length > 3) invalid(entry?.id ?? 'preset');
    const colors = entry.colors.map(value => color(value, entry.id));
    const preset = Object.freeze({ id: entry.id, group: entry.group,
      name: Object.freeze({ ...entry.name }), angle: entry.angle,
      textColor: readableTextColor(colors, color(entry.textColor, entry.id)),
      colors: Object.freeze(colors) });
    for (const alias of new Set([entry.id, entry.name.tr, entry.name.en, ...entry.aliases].map(normalizeKitName))) {
      if (!alias || aliases.has(alias)) invalid(entry.id);
      aliases.set(alias, preset);
    }
    return preset;
  });
  if (!['red-default', 'blue-default'].every(id => presets.some(preset => preset.id === id && preset.group === 'original'))) invalid('original');
  return Object.freeze({ presets: Object.freeze(presets),
    find: value => aliases.get(normalizeKitName(value)) ?? null });
}

const catalog = createTeamColorCatalog();
// The native API stores 256 rotation steps; angleDeg rounds that value up.
// Compare the rendered angle, including negative/quantized custom angles.
const renderedAngle = preset => preset.nativeAngle ?? Math.ceil(Math.trunc(preset.angle * 256 / 360) * 360 / 256);
const sameColors = (first, second) => first && second && renderedAngle(first) === renderedAngle(second)
  && first.textColor === second.textColor && first.colors.length === second.colors.length
  && first.colors.every((color, index) => color === second.colors[index]);

function createTeamColorSystem({ getRoom, presets = catalog, runAfterGameTick = queueMicrotask } = {}) {
  const selected = new Map();
  const corrections = new Map();
  let currentRoom = null;
  function bindRoom() {
    const room = getRoom();
    if (room !== currentRoom) { currentRoom = room; selected.clear(); corrections.clear(); }
    return room;
  }
  function original(teamId) { return presets.find(teamId === 1 ? 'red-default' : 'blue-default'); }
  function get(teamId) { bindRoom(); return selected.get(teamId) ?? original(teamId); }
  function apply(teamId, preset) {
    if (![1, 2].includes(teamId) || !presets.presets.includes(preset)) throw new Error('invalid_team_colors_selection');
    const room = bindRoom();
    if (typeof room?.setTeamColors !== 'function') throw new Error('team_colors_unavailable');
    const previous = selected.get(teamId);
    const correcting = corrections.delete(teamId);
    if (!correcting && sameColors(previous, preset)) { selected.set(teamId, preset); return false; }
    selected.set(teamId, preset);
    try { room.setTeamColors(teamId, preset.angle, preset.textColor, ...preset.colors); }
    catch (error) {
      if (previous) selected.set(teamId, previous); else selected.delete(teamId);
      throw error;
    }
    return true;
  }
  function handleTeamColorsChange(teamId, value) {
    if (![1, 2].includes(teamId) || !value || !Array.isArray(value.inner)
      || !Number.isFinite(value.angleDeg)) return;
    const room = bindRoom();
    corrections.delete(teamId);
    const textColor = readableTextColor(value.inner, value.text);
    const colors = { angle: value.angleDeg, nativeAngle: value.angleDeg,
      textColor, colors: Object.freeze([...value.inner]) };
    if (!sameColors(selected.get(teamId), colors)) {
      selected.set(teamId, presets.presets.find(preset => sameColors(preset, colors))
        ?? Object.freeze({ ...colors, id: 'custom', name: null }));
    }
    if (textColor !== value.text) {
      // Keep the native rotation steps when correcting manual colour changes.
      // Complete the triggering native event before sending its correction;
      // nested writes can otherwise arrive in the opposite order on clients.
      const angle = Number.isFinite(value.angle) ? value.angle * 360 / 256 : value.angleDeg;
      const pending = {};
      corrections.set(teamId, pending);
      runAfterGameTick(() => {
        if (getRoom() !== room || corrections.get(teamId) !== pending) return;
        corrections.delete(teamId);
        room?.setTeamColors?.(teamId, angle, textColor, ...colors.colors);
      });
    }
  }
  return { catalog: presets, get, apply, original, handleTeamColorsChange,
    initialize() {
      if (typeof getRoom()?.setTeamColors !== 'function') return;
      selected.clear();
      apply(1, original(1)); apply(2, original(2));
    },
    reset() { const red = apply(1, original(1)), blue = apply(2, original(2)); return red || blue; },
    finalize() { selected.clear(); corrections.clear(); currentRoom = null; },
  };
}

module.exports = { normalizeKitName, readableTextColor, createTeamColorCatalog, createTeamColorSystem, catalog };
