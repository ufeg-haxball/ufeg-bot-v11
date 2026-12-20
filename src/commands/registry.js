const { CommandRegistry } = require("./command-registry");
const createGeneralCommands = require("./handlers/general.commands");
const createAccountCommands = require("./handlers/account.commands");
const createModerationCommands = require("./handlers/moderation.commands");
const createStatsCommands = require("./handlers/stats.commands");
const trCommand = require("./handlers/tr.commands");
const enCommand = require("./handlers/en.commands");
const fontCommand = require("./handlers/font.commands");
const createGameCommands = require("./handlers/game.commands");
const voteCommand = require("./handlers/vote.commands");
const createBanCommands = require('./handlers/ban.commands');
const createTeamColorCommands = require('./handlers/team-colors.commands');
const createCenterBallCommands = require('./handlers/center-ball.commands');
const createPremiumCommands = require('./handlers/premium.commands');
const createBotManagementCommands = require('./handlers/bot-management.commands');

function createDefaultCommandRegistry() {
  return new CommandRegistry([
    ...createGeneralCommands(),
    ...createTeamColorCommands(),
    ...createCenterBallCommands(),
    ...createAccountCommands(),
    trCommand,
    enCommand,
    fontCommand,
    ...createGameCommands(),
    voteCommand,
    ...createStatsCommands(),
    ...createModerationCommands(),
    ...createBotManagementCommands(),
    ...createPremiumCommands(),
    ...createBanCommands(),
  ]);
}

module.exports = {
  createDefaultCommandRegistry,
};
