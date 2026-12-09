const { validateNickname, validatePassword } = require('./shared-account.service');

// Identity authority is hb_identity only. This adapter stores P2 football data.
function createFootballAccountAdapter({ shared, read, compareApply, view, emptyStats, ErrorType,
  prepareProfile = profile => profile }) {
  const current = request => {
    if (request.isCurrent && !request.isCurrent()) throw new ErrorType('stale_session');
  };
  const context = request => ({ auth: request.playerAuth, conn: request.playerConn,
    nick: request.nick ?? request.displayName ?? request.nameKey,
    flag: request.flag ?? (request.language === 'tr' ? 'tr' : 'gb'),
    uid: request.uid, isCurrent: request.isCurrent });
  async function load(identity, request) {
    current(request);
    if (identity.status !== 'authenticated' || !identity.uid || !['tr', 'en'].includes(identity.language)) {
      throw new ErrorType('identity_mismatch');
    }
    const name = validateNickname(context(request).nick), path = `users/${identity.uid}/profile`;
    let profile = await read(path); current(request);
    if (!profile) {
      const initial = { displayName: name.displayName, normalizedName: name.nameKey,
        language: identity.language, font: 'normal', primaryPosition: '', stats: emptyStats(),
        xp: 0, statsRevision: 0, positionHistory: { matches: 0, byRole: {} }, createdAt: Date.now() };
      await compareApply({ [path]: null }, { [path]: prepareProfile(initial) }); current(request);
      profile = await read(path); current(request);
      if (!profile) throw new ErrorType('database_error');
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const prepared = prepareProfile(profile);
      if (prepared === profile) break;
      if (await compareApply({ [path]: profile }, { [path]: prepared })) { profile = prepared; break; }
      profile = await read(path); current(request);
      if (attempt === 4) throw new ErrorType('database_conflict');
    }
    const account = { ...view(identity.uid, profile), sharedIdentity: true,
      displayName: name.displayName, normalizedName: name.nameKey, language: identity.language,
      created: Boolean(identity.newAccount) };
    // Game-only, non-authoritative list for rankings. No auth/password/nick claim.
    await compareApply({ [path]: profile }, { [`accountIndex/${identity.uid}`]: {
      ...view(identity.uid, profile), displayName: name.displayName, normalizedName: name.nameKey,
    } });
    current(request);
    return account;
  }
  async function tryAutoLogin(request) {
    const identity = request.autoRegister === false
      ? await shared.lookup(context(request)) : await shared.join(context(request));
    current(request);
    if (identity.status !== 'authenticated') return { ...identity, account: undefined };
    // lookup-only mode still obtains authoritative language, never profile.language.
    return { status: 'authenticated', account: await load(identity, request) };
  }
  async function protectAccount(request) {
    validatePassword(request.password);
    const ctx = context(request);
    let newAccount = false;
    if (!ctx.uid) {
      const joined = await shared.join(ctx); current(request);
      if (joined.status !== 'authenticated') throw new ErrorType('login_required');
      ctx.uid = joined.uid;
      newAccount = Boolean(joined.newAccount);
    }
    await shared.registerPassword({ ...ctx, password: request.password }); current(request);
    const identity = await shared.lookup(ctx); current(request);
    return { ...await load({ ...identity, newAccount }, request), passwordProtected: true };
  }
  async function authenticateOrRegister(request) {
    if (request.mode === 'register') return protectAccount(request);
    validatePassword(request.password);
    const ctx = context(request), identity = await shared.loginPassword({ ...ctx, password: request.password });
    current(request);
    const lookup = await shared.lookup(ctx); current(request);
    if (lookup.status !== 'authenticated' || lookup.uid !== identity.uid) throw new ErrorType('identity_mismatch');
    return { ...await load(lookup, request), passwordProtected: true };
  }
  async function assertOwner(request) {
    const ctx = context(request);
    if (shared.verifyBinding) { await shared.verifyBinding(ctx); current(request); return; }
    const identity = await shared.lookup(ctx); current(request);
    if (identity.status !== 'authenticated' || identity.uid !== request.uid) throw new ErrorType('identity_mismatch');
  }
  return { sharedAccountService: shared, assertOwner, tryAutoLogin, loadFootballAccount: load,
    createAutomaticAccount: async request => {
      const result = await tryAutoLogin(request);
      if (result.status !== 'authenticated') throw new ErrorType('login_required');
      return result.account;
    }, protectAccount, authenticateOrRegister,
    accountExists: async (nameKey, request = {}) => {
      const result = await shared.lookup(context({ ...request, nameKey })); current(request);
      return ['password_required', 'pending'].includes(result.status);
    },
    getSavedPassword: async request => {
      await shared.consumeManualAttempt(context(request)); current(request);
      const password = await shared.getSavedPassword(context(request)); current(request); return password;
    },
    changePassword: async (request, password) => {
      validatePassword(password);
      await shared.consumeManualAttempt(context(request)); current(request);
      await shared.changePassword({ ...context(request), newPassword: password }); current(request);
      return { success: true };
    },
    setLanguagePreference: async request => {
      const ctx = context(request);
      if (!request.uid) { const found = await shared.lookup(ctx); current(request); ctx.uid = found.uid; }
      await shared.setLanguage({ ...ctx, language: request.language }); current(request);
      // Shared language is the sole truth. Do not mirror stale writes into P2.
      return { success: true, language: request.language };
    },
    setFontPreference: async request => {
      if (!['normal', 'small'].includes(request.font)) return { success: false, reason: 'invalid_request' };
      await assertOwner(request);
      const path = `users/${request.uid}/profile`;
      for (let i = 0; i < 5; i++) {
        const profile = await read(path); current(request);
        if (!profile) throw new ErrorType('database_error');
        if (await compareApply({ [path]: profile }, { [path]: { ...profile, font: request.font },
          [`accountIndex/${request.uid}`]: { ...view(request.uid, profile), font: request.font },
        })) { current(request); return { success: true, font: request.font }; }
        current(request);
      }
      throw new ErrorType('database_conflict');
    },
  };
}
module.exports = { createFootballAccountAdapter };
