require('../config/server.config');
async function main() {
  const [action, auth, days] = process.argv.slice(2);
  if (!['get','grant','revoke'].includes(action) || !auth || (action === 'grant' ? !days : days !== undefined)) {
    console.log('Usage: npm run premium -- get AUTH | grant AUTH DAYS | revoke AUTH');
    process.exitCode = 1; return;
  }
  const database = require('../src/services/database').getDatabaseRuntime();
  try {
    await database.check();
    const premium = database.premium;
    const expiry = action === 'get' ? await premium.get(auth) : action === 'grant'
      ? await premium.extend(auth, Number(days)) : await premium.revoke(auth);
    console.log(expiry > Date.now() ? `Premium active until ${new Date(expiry).toISOString()}` : 'Premium inactive');
    if (action !== 'get') console.log('The membership update applies on the next account login.');
  } finally { await database.close(); }
}
if (require.main === module) main().catch(error => {
  console.error('Premium operation failed: ' + (/^[a-zA-Z0-9_]+$/u.test(error.code || '') ? error.code : 'operation_failed'));
  process.exitCode = 1;
});
module.exports = { main };
