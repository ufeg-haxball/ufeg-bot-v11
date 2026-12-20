const fs = require('node:fs/promises');
const path = require('node:path');

function candidateNumber(operationId) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(operationId ?? '')) {
    throw new Error('invalid_ban_report_id');
  }
  return String(10_000_000n + BigInt(`0x${operationId.replaceAll('-', '')}`) % 90_000_000n);
}

async function reserveBanReportNumber(directory, operationId) {
  const index = path.join(directory, 'numbers');
  await fs.mkdir(index, { recursive: true });
  const first = Number(candidateNumber(operationId));
  // A short display number can collide. Reserve it in one transaction on disk rather
  // than assuming a random eight-digit value is globally unique. Reservations
  // stay after expiry so an older report is never confused with a newer ban.
  for (let offset = 0; offset < 1000; offset++) {
    const number = String(10_000_000 + (first - 10_000_000 + offset) % 90_000_000);
    const file = path.join(index, `${number}.id`);
    try {
      await fs.writeFile(file, `${operationId}\n`, { flag: 'wx', mode: 0o600 });
      return number;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = (await fs.readFile(file, 'utf8')).trim();
      if (owner === operationId) return number;
      // A concurrent reservation may still be finishing its tiny write. Retry
      // through the writer instead of assigning a second number to that ban.
      if (!/^[a-f0-9-]{36}$/iu.test(owner)) throw new Error('invalid_ban_number_reservation');
    }
  }
  throw new Error('ban_number_reservation_exhausted');
}

module.exports = { candidateNumber, reserveBanReportNumber };
