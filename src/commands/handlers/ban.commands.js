const { COLOR, announce, translate } = require('../helpers');
const { createMessagePanel } = require('../help-menu');
const { t } = require('../../i18n');

const current = context => context.sessions.get(context.player.id) === context.session && context.session.login;
const reply = (context, key, params = {}, color = COLOR.INFO) => {
  if (current(context)) announce(context.room, translate(context, key, params), context.player.id, { color });
};
module.exports = function createBanCommands() {
  return [
    {
      name: 'banlist', aliases: ['banlistesi'], category: 'admin', adminOnly: true,
      usage: '!banlistesi [sayfa]', usageEn: '!banlist [page]',
      async execute(context) {
        if (context.args.length > 1 || (context.args.length && !/^[1-9]\d*$/u.test(context.args[0]))) {
          reply(context, 'admin.banList.usage'); return;
        }
        if (!context.timedBans?.listActiveBans) throw new Error('ban_service_unavailable');
        const { entries } = await context.timedBans.listActiveBans();
        if (!current(context)) return;
        const page = Number(context.args[0] || 1), pages = Math.max(1, Math.ceil(entries.length / 5));
        if (!Number.isSafeInteger(page) || page > pages) { reply(context, 'admin.banList.page', { pages }); return; }
        if (!entries.length) { delete context.session.banSelection; reply(context, 'admin.banList.empty'); return; }
        context.session.banSelection = { expiresAt: Date.now() + 5 * 60_000,
          entries: entries.map(record => ({ auth: record.auth, banTime: record.banTime,
            operationId: record.operationId, name: record.name })) };
        const lines = [translate(context, 'admin.banList.title', { page, pages })];
        for (let i = (page - 1) * 5; i < Math.min(page * 5, entries.length); i++) {
          const record = entries[i], seconds = Math.max(1, Math.ceil((record.banTime - Date.now()) / 1000));
          let reason = record.explainBan || '-';
          if (record.explainBanKey) {
            try { reason = t(context.session.language, record.explainBanKey); } catch { /* Keep stored text for legacy keys. */ }
          }
          lines.push(translate(context, 'admin.banList.entry', { number: i + 1, name: record.name || '-',
            duration: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`, reason }));
        }
        lines.push(translate(context, 'admin.banList.hint'));
        announce(context.room, createMessagePanel(lines.join('\n')), context.player.id, { color: COLOR.INFO });
      },
    },
    {
      name: 'unban', aliases: ['bankaldir', 'bankaldır'], category: 'admin', adminOnly: true,
      permission: 'unban',
      usage: '!bankaldır [numara]', usageEn: '!unban [number]',
      async execute(context) {
        if (context.args.length !== 1 || !/^[1-9]\d*$/u.test(context.args[0]) || !Number.isSafeInteger(Number(context.args[0]))) {
          reply(context, 'admin.unban.usage'); return;
        }
        const selection = context.session.banSelection;
        if (!selection || selection.expiresAt <= Date.now()) {
          delete context.session.banSelection; reply(context, 'admin.unban.listFirst'); return;
        }
        const item = selection.entries[Number(context.args[0]) - 1];
        if (!item) { reply(context, 'admin.unban.number'); return; }
        if (!context.timedBans?.unbanUser) throw new Error('ban_service_unavailable');
        const result = await context.timedBans.unbanUser(item.auth, item.banTime, item.operationId);
        if (!current(context)) return;
        delete context.session.banSelection;
        if (!result.success) { reply(context, 'admin.unban.stale', {}, COLOR.WARNING); return; }
        reply(context, result.persisted === false ? 'admin.unban.pending' : 'admin.unban.success', { name: item.name || '-' },
          result.persisted === false ? COLOR.WARNING : COLOR.SUCCESS);
      },
    },
  ];
};
