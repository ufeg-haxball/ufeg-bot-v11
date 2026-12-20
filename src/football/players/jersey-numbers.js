// Logical position numbers never depend on the currently displayed avatar.
const JERSEY_NUMBERS = Object.freeze({ gk: '1', dl: '2', dr: '3', dcl: '4', dcr: '5',
  dml: '6', dmr: '8', ml: '7', mc: '10', mr: '11', st: '9' });
const getJerseyNumber = slotKey => JERSEY_NUMBERS[slotKey] ?? null;
const reservedNumbers = new Set(Object.values(JERSEY_NUMBERS));
function canUseAvatar(value, originalNumber) {
  if (value === null || value === '') return true; // Restore the logical jersey.
  if (typeof value !== 'string' || value.length > 2 || /[\p{Cc}\p{Cf}]/u.test(value)) return false;
  const normalized = value.normalize('NFKC').trim();
  const number = /^\d+$/u.test(normalized) ? String(Number(normalized)) : normalized;
  return !reservedNumbers.has(number) || number === originalNumber;
}
module.exports = { JERSEY_NUMBERS, getJerseyNumber, canUseAvatar };
