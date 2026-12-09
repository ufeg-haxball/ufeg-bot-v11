// Personal room settings are read from the project root .env file.
module.exports = require('../server.config').loadServerSettings().room;
