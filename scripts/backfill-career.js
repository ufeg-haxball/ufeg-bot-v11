require('../config/server.config');
async function main() {
  const database=require('../src/services/database').getDatabaseRuntime();
  try {
    await database.check();
    const result=await database.repository.backfillCareer({dryRun:!process.argv.includes('--apply')});
    console.log(JSON.stringify(result));
  } finally {await database.close();}
}
if(require.main===module)main().catch(error=>{console.error('[CAREER BACKFILL]',error.code||'database_error');process.exitCode=1;});
module.exports={main};
