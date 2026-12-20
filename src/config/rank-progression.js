const theme = require('../../config/message-theme.json');
const rankColor = key => parseInt(theme.labels[theme.rankLabels[key]].color.slice(1), 16);
module.exports = Object.freeze({
  // Reference rank card: 16 slanted filled/outlined blocks.
  barLength: 16,
  ranks: Object.freeze([
    Object.freeze({ key: "unranked", minPoints: 0, color: rankColor("unranked") }),
    Object.freeze({ key: "bronze", minPoints: 1, color: rankColor("bronze") }),
    Object.freeze({ key: "silver", minPoints: 1500, color: 0xc1b9b9 }),
    Object.freeze({ key: "gold", minPoints: 3000, color: rankColor("gold") }),
    Object.freeze({ key: "elite", minPoints: 4500, color: rankColor("elite") }),
    Object.freeze({ key: "legend", minPoints: 6000, color: rankColor("legend") }),
    Object.freeze({ key: "unreachable", minPoints: 7500, color: rankColor("unreachable") }),
  ]),
});
