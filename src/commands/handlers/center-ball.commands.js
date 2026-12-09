const { COLOR, announce, announceLocalizedToAll, translate } = require('../helpers');

module.exports = function createCenterBallCommands() {
  return [{ name: 'santra', aliases: ['centerball'], category: 'admin', adminOnly: true,
    usage: '!santra', usageEn: '!centerball',
    description: 'Beş saniye sonra duran topu iptal edip yalnızca topu merkeze koyar.',
    execute(context) {
      if (context.args.length) {
        announce(context.room, translate(context, 'gameCommand.usage', { usage: context.command.usage }),
          context.player.id, { color: COLOR.ERROR });
        return;
      }
      const status = context.centerBall?.request() ?? 'unavailable';
      if (status === 'scheduled') {
        announceLocalizedToAll(context, 'admin.centerBallScheduled', {}, { color: COLOR.WHITE, style: 'center-ball-bold' });
      } else {
        announce(context.room, translate(context, status === 'pending' ? 'admin.centerBallPending' : 'admin.centerBallUnavailable'),
          context.player.id, { color: COLOR.WARNING });
      }
    },
  }];
};
