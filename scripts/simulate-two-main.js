const fs = require('node:fs');

process.env.V11_SIMULATION_MATCH_COUNT = '2';
process.env.V11_AUDIT_LOG = 'output/v11-two-main-current.tap';
process.argv = [process.argv[0], process.argv[1],
  'tests/integration/v11-five-main-matches.test.js',
  'tests/integration/v11-roster-rules.test.js',
  'tests/integration/v11-rules.test.js',
  'tests/integration/v11-restart-geometry.test.js',
  'tests/integration/v11-full-shootout.test.js',
  'tests/integration/v11-lifecycle-sync.test.js'];
require('./audit-v11');

const log = fs.readFileSync(process.env.V11_AUDIT_LOG, 'utf8');
const count = key => Number(log.match(new RegExp('^# ' + key + ' (\\d+)', 'm'))?.[1] || 0);
const matches = log.split(/\r?\n/).filter(line => line.startsWith('# STRESS MATCH '))
  .map(line => JSON.parse(line.slice('# STRESS MATCH '.length)));
const report = { tests: count('tests'), passed: count('pass'), failed: count('fail'), matches };
fs.writeFileSync('output/v11-two-main-current.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
