const { COLOR, announce, requireTarget, translate } = require('./helpers');
const { closeHelpMenu } = require('./help-menu');
const { getPlayerDisplayName } = require('../room/players/player-display-name');
const { setPremiumAuth } = require('../services/shared-premium');
const { isOwnerAuth } = require('../../config/room/owner.config');

const CHOICE_TIMEOUT_MS = 60_000;
function createPremiumGrantFlow() {
  // Only the owner's live session holds a choice. No timers, player-ID cache or
  // database writes are created while waiting for an answer.
  let flows = new WeakMap(), disposed = false;
  const pending = new Set();
  const ownerCurrent = context => !disposed && context.isCurrent() && isOwnerAuth(context.player.auth);
  const reply = (context, key, params = {}, color = COLOR.ERROR) => {
    if (ownerCurrent(context)) announce(context.room, translate(context, key, params), context.player.id, { color });
  };
  const targetCurrent = flow => flow.context.isCurrentRoom()
    && flow.context.room.getPlayer(flow.target.id) === flow.target
    && flow.context.sessions.get(flow.target.id) === flow.targetSession
    && flow.targetSession.login && flow.targetSession.uid === flow.uid
    && flow.targetSession.auth === flow.auth && flow.target.auth === flow.auth;
  function clear(flow) {
    if (flows.get(flow.context.session) === flow) flows.delete(flow.context.session);
  }
  async function save(flow, replace) {
    const { context, auth, uid, days, name, targetSession } = flow;
    if (!ownerCurrent(context) || !targetCurrent(flow)) {
      reply(context, 'admin.vipTargetChanged'); clear(flow); return;
    }
    if (pending.has(uid)) { reply(context, 'admin.vipBusy'); clear(flow); return; }
    pending.add(uid); flow.stage = 'writing';
    try {
      const expiry = await context.premiumService[replace ? 'set' : 'extend'](auth, days);
      if (!Number.isSafeInteger(expiry) || expiry <= Date.now()) throw new Error('invalid_premium_response');
      if (!disposed && targetCurrent(flow)) {
        targetSession.premiumUntil = expiry; targetSession.vip = 1;
        setPremiumAuth(auth, uid, expiry);
      }
      reply(context, replace ? 'admin.vipSet' : 'admin.vipGranted',
        { name, days, expires: new Date(expiry).toISOString() }, COLOR.SUCCESS);
    } catch {
      reply(context, 'admin.vipFailed');
    } finally { pending.delete(uid); clear(flow); }
  }
  async function execute(context) {
    if (!ownerCurrent(context)) return;
    const previous = flows.get(context.session);
    if (previous && previous.stage !== 'choosing') { reply(context, 'admin.vipBusy'); return; }
    const days = Number(context.args[1]);
    if (context.args.length !== 2 || !/^\d+$/u.test(context.args[1])
      || !Number.isSafeInteger(days) || days < 1 || days > 3650) {
      reply(context, 'gameCommand.usage', { usage: context.session.language === 'en'
        ? '!grantpremium [id] [days: 1-3650]' : '!premiumver [id] [gün: 1-3650]' });
      return;
    }
    const target = requireTarget(context, context.args[0], context.command.usage);
    if (!target) return;
    const targetSession = context.sessions.get(target.id);
    if (!targetSession?.login || !targetSession.uid || !target.auth || targetSession.auth !== target.auth) {
      reply(context, 'admin.vipTargetLogin'); return;
    }
    if (['get','extend','set'].some(method => typeof context.premiumService?.[method] !== 'function')) {
      reply(context, 'admin.vipUnavailable'); return;
    }
    const flow = { context, target, targetSession, auth: target.auth, uid: targetSession.uid,
      name: getPlayerDisplayName(target, targetSession), days, stage: 'reading' };
    if (pending.has(flow.uid)) { reply(context, 'admin.vipBusy'); return; }
    flows.set(context.session, flow); pending.add(flow.uid);
    let expiry;
    try {
      // Read persisted membership, never the potentially stale login snapshot.
      expiry = await context.premiumService.get(flow.auth, flow.uid);
      if (!Number.isSafeInteger(expiry) || expiry < 0) throw new Error('invalid_premium_response');
    } catch {
      reply(context, 'admin.vipFailed'); clear(flow); return;
    } finally { pending.delete(flow.uid); }
    if (!ownerCurrent(context)) { clear(flow); return; }
    if (!targetCurrent(flow)) { reply(context, 'admin.vipTargetChanged'); clear(flow); return; }
    if (expiry <= Date.now()) { await save(flow, false); return; }
    flow.stage = 'choosing'; flow.expiresAt = Date.now() + CHOICE_TIMEOUT_MS;
    closeHelpMenu(context.session);
    const minutes = Math.ceil((expiry - Date.now()) / 60_000);
    const remaining = translate(context, 'admin.vipRemaining', { days: Math.floor(minutes / 1440),
      hours: Math.floor(minutes % 1440 / 60), minutes: minutes % 60 });
    reply(context, 'admin.vipChoice', { name: flow.name, days, remaining }, COLOR.INFO);
  }
  function handleSelection(context, message) {
    const flow = flows.get(context.session);
    if (!flow || !/^\d+$/u.test(message)) return false;
    // Recheck native owner auth and session identity when the answer arrives.
    if (!ownerCurrent(context) || !ownerCurrent(flow.context)) { clear(flow); return true; }
    if (flow.stage !== 'choosing') { reply(context, 'admin.vipBusy'); return true; }
    if (Date.now() >= flow.expiresAt) { reply(context, 'admin.vipChoiceExpired'); clear(flow); return true; }
    if (!targetCurrent(flow)) { reply(context, 'admin.vipTargetChanged'); clear(flow); return true; }
    if (message !== '1' && message !== '2') { reply(context, 'admin.vipChoiceInvalid'); return true; }
    // save() sets writing synchronously, so two answers cannot grant twice.
    void save(flow, message === '2');
    return true;
  }
  return { execute, handleSelection, finalize() { disposed = true; flows = new WeakMap(); } };
}
module.exports = { createPremiumGrantFlow };
