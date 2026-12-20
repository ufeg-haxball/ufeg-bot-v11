// Explicit historical reference for numeric regression scenarios.
// Loaded only inside these isolated node:test processes; production settings stay untouched.
for (const name of ['ball-curve', 'slide']) {
  const path = require.resolve('../../config/rules/' + name + '.config');
  require(path);
  require.cache[path].exports = require('./config/' + name + '.config');
}
