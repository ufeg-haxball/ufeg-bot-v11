// Registration and password changes use the same local password limits.
function isValidPassword(password) {
  if (typeof password !== "string" || /\s/u.test(password)) return false;
  const length = Array.from(password).length;
  return length >= 8 && length <= 64;
}

module.exports = { isValidPassword };
