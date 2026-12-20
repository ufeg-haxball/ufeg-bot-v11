const { COLOR, announce, announceLocalizedToAll, translate } = require('../helpers');
const { hasAdminPermission } = require('../../../config/room/admins.config');

function validArguments(context) {
  if (!context.args.length) return true;
  announce(context.room, translate(context, 'gameCommand.usage', { usage: context.command.usage }),
    context.player.id, { color: COLOR.ERROR });
  return false;
}

function announceState(context, key) {
  announceLocalizedToAll(context, key, {}, { color: COLOR.WHITE, style: 'admin-control-bold', sound: 0 });
}

module.exports = function createBotManagementCommands() {
  return [
    {
      name: 'otobot', aliases: [], category: 'admin', adminOnly: true, permission: 'reservedSlots',
      usage: '!otobot', description: 'Premium/admin kontenjan korumasını açar veya kapatır.',
      execute(context) {
        if (!validArguments(context)) return;
        if (!context.roomCapacity?.toggleReservedSlots) throw new Error('room_capacity_unavailable');
        const enabled = context.roomCapacity.toggleReservedSlots();
        announceState(context, enabled ? 'admin.autoBotOpened' : 'admin.autoBotClosed');
      },
    },
    ...[['closebot', false], ['openbot', true]].map(([name, enabled]) => ({
      name, aliases: [], category: 'admin', adminOnly: true, permission: 'botControl',
      usage: `!${name}`,
      description: enabled ? 'Oyuncu sayısına göre otomatik oyun yönetimini başlatır.' : 'Oyunu durdurur ve otomatik oyun yönetimini kapatır.',
      async execute(context) {
        if (!validArguments(context)) return;
        if (typeof context.botControl?.setEnabled !== 'function') throw new Error('bot_control_unavailable');
        const result = await context.botControl.setEnabled(enabled, () => context.isCurrent?.() !== false
          && hasAdminPermission(context.room.getPlayer(context.player.id), 'botControl'));
        if (context.isCurrent?.() === false) return;
        if (result === false) throw new Error('bot_control_unavailable');
        announceState(context, enabled ? 'admin.botOpened' : 'admin.botClosed');
      },
    })),
  ];
};
