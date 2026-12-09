const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const files=[
 'tests/unit/v11-player-career.test.js','tests/unit/v11-career-sql.test.js',
 'tests/integration/v11-dynamic-career.test.js','tests/integration/v11-database-contract.test.js',
 'tests/integration/rank-chat.test.js','tests/integration/admin-roles-chat.test.js','tests/integration/discord-chat.test.js',
 'tests/unit/career-progression.test.js','tests/unit/rank-points.test.js','tests/unit/rank-card.test.js',
 'tests/unit/match-rating.test.js','tests/unit/match-result-writer.test.js','tests/unit/supabase-career-regression.test.js',
 'tests/unit/auth-accounts.test.js','tests/unit/supabase-player-account.test.js',
 'tests/unit/native-database.test.js','tests/unit/standalone-database.test.js','tests/unit/postgres-document-store.test.js',
 'tests/unit/help-menu.test.js','tests/unit/announcement-redesign.test.js','tests/unit/distribution-package.test.js',
];
function run(){
 const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...files],{encoding:'utf8',maxBuffer:10*1024*1024});
 if(result.error)throw result.error;
 const stdout=result.stdout||'';
 const count=label=>Number(stdout.match(new RegExp(`^# ${label} (\\d+)`,'m'))?.[1]||0);
 const report={files,tests:count('tests'),passed:count('pass'),failed:count('fail'),skipped:count('skipped'),
  exitCode:result.status,failures:stdout.split('\n').filter(line=>line.startsWith('not ok')),
  durationMs:Number(stdout.match(/^# duration_ms ([\d.]+)/m)?.[1]||0)};
 fs.mkdirSync('output',{recursive:true});
 fs.writeFileSync('output/v11-career-targeted-tests.json',JSON.stringify(report,null,2)+'\n');
 if(result.status)fs.writeFileSync('output/v11-career-targeted-failures.tap',stdout+result.stderr);
 console.log(JSON.stringify(report,null,2));
 process.exitCode=result.status??1;
 return report;
}
if(require.main===module)run();
module.exports={run};
