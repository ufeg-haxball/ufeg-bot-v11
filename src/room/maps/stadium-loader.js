const fs = require("node:fs");
const path = require("node:path");
const { configureChargeBarStadium } = require("../../football/ball/charge-bar.system");
const { configurePenaltyChargeBarStadium } = require('../../football/ball/penalty-curve.system');
const { configureSlideTrailStadium } = require("../../football/players/slide-trail.system");
const { configureOffsideLineStadium } = require("../../football/rules/offside-line.system");
const {
  configureThrowInBarrierStadium,
} = require("../../football/rules/throw-in.system");
const {
  configureCornerStadium,
} = require("../../football/rules/corner.system");
const {
  configureGoalKickBarrierStadium,
} = require("../../football/rules/goal-kick.system");
const {
  configureFreeKickStadium,
} = require("../../football/rules/free-kick.system");
const barConfig = require("../../../config/rules/ball-curve.config").chargeBar;
const trailConfig = require("../../../config/rules/slide.config").trail;
const littleMatch = require('../../../config/rules/little-match.config');
const { mapNamePrefix } = require('../../../config/server.config').loadServerSettings();
const { configurePenaltyStadium } = require('../../football/rules/penalty.system');
const { configureSubstitutionStadium } = require('../../football/players/substitution.system');

const WARMUP_MAP_PATH = path.resolve(
  __dirname,
  "../../../assets/maps/warmup/ufeg-real-soccer-warmup.hbs",
);
const LITTLE_MATCH_MAP_PATH = path.resolve(
  __dirname,
  "../../../assets/maps/little_match/ufeg-real-soccer-4v4.hbs",
);
const FORMATION_MAP_PATH = path.resolve(
  __dirname,
  "../../../assets/maps/formation/ufeg-dizilis.hbs",
);
const MATCH_MAP_PATH = path.resolve(
  __dirname,
  "../../../assets/maps/match/ufeg-real-soccer.hbs",
);

function normalizeStadiumText(stadiumText) {
  // HaxPuck editor exports may put a real line break inside the map name.
  // JSON5 (and node-haxball) rejects that, so only the name is repaired here.
  return stadiumText.replace(
    /("name"\s*:\s*"[^"\r\n]*)\r?\n([^"\r\n]*")/,
    "$1 $2",
  );
}

function loadStadiumFromFile(Utils, filePath) {
  if (!Utils || typeof Utils.parseStadium !== "function") {
    throw new TypeError("Harita yuklemek icin API.Utils.parseStadium gereklidir.");
  }

  const stadiumText = normalizeStadiumText(fs.readFileSync(filePath, "utf8"));
  const stadium = Utils.parseStadium(stadiumText);

  if (!stadium) {
    throw new Error(`Harita okunamadi: ${filePath}`);
  }

  const barLayers = Math.max(1, Math.min(5, Math.floor(Number(barConfig.layerCount) || 1)));
  return configureChargeBarStadium(configureSlideTrailStadium(stadium, {
    ...trailConfig,
    reservedPlayerCount: trailConfig.reservedPlayerCount + (barConfig.enabled ? (barLayers - 1) * 3 : 0),
  }));
}

function loadWarmupStadium(Utils, filePath = WARMUP_MAP_PATH) {
  const stadium = loadStadiumFromFile(Utils, filePath);
  stadium.name = `${mapNamePrefix} | Isınma`;
  return stadium;
}

function loadLittleMatchStadium(Utils, filePath = LITTLE_MATCH_MAP_PATH) {
  const stadium = configurePenaltyStadium(configureFreeKickStadium(configureGoalKickBarrierStadium(
    configureCornerStadium(configureThrowInBarrierStadium(
      loadStadiumFromFile(Utils, filePath),
    )), { areas: littleMatch.goalKick.areas },
  )), littleMatch.penalty);
  stadium.name = `${mapNamePrefix} | Küçük Maç`;
  return stadium;
}

function loadFormationStadium(Utils, filePath = FORMATION_MAP_PATH) {
  const stadium = loadStadiumFromFile(Utils, filePath);
  stadium.name = `${mapNamePrefix} | Diziliş`;
  return stadium;
}

function loadPenaltyStadium(Utils, side = 'red') {
  if (!['red', 'blue'].includes(side)) throw new Error('Invalid penalty map side.');
  const stadium = configurePenaltyChargeBarStadium(loadStadiumFromFile(Utils,
    path.resolve(__dirname, `../../../assets/maps/penalty/${side}.hbs`)));
  stadium.name = `${mapNamePrefix} | Penaltı`;
  return stadium;
}

function loadMatchStadium(Utils, filePath = MATCH_MAP_PATH) {
  const stadium = configureSubstitutionStadium(configurePenaltyStadium(configureFreeKickStadium(
    configureGoalKickBarrierStadium(
      configureCornerStadium(
        configureThrowInBarrierStadium(
          configureOffsideLineStadium(loadStadiumFromFile(Utils, filePath)),
        ),
      ),
    ),
  )));
  stadium.name = `${mapNamePrefix} | V11 Football`;
  return stadium;
}

module.exports = {
  FORMATION_MAP_PATH,
  LITTLE_MATCH_MAP_PATH,
  MATCH_MAP_PATH,
  WARMUP_MAP_PATH,
  loadFormationStadium,
  loadPenaltyStadium,
  loadLittleMatchStadium,
  loadMatchStadium,
  normalizeStadiumText,
  loadStadiumFromFile,
  loadWarmupStadium,
};
