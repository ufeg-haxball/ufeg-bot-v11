const { createHash } = require('node:crypto');

// Native conn is the room's IP identity. Persist its digest, never the raw
// connection string, and never copy this private field into public reports.
function hashBanConnection(conn) {
  return typeof conn === 'string' && conn.length > 0
    ? createHash('sha256').update('room-ban-connection\0').update(conn).digest('hex')
    : undefined;
}

const validConnectionHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

module.exports = { hashBanConnection, validConnectionHash };
