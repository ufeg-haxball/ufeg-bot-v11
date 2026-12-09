const { pm2AppName } = require('./config/server.config').loadServerSettings();
module.exports = {
  apps: [{
    name: pm2AppName,
    cwd: __dirname,
    script: 'index.js',
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    restart_delay: 5000,
    kill_timeout: 10000,
    time: true,
    env: { NODE_ENV: 'production' },
  }],
};
