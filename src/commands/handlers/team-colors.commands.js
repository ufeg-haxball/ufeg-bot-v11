const { COLOR, announce, translate } = require('../helpers');
const { normalizeKitName } = require('../../room/players/team-colors.system');

const GROUPS = new Map([
  ['all', 'all'], ['hepsi', 'all'], ['original', 'original'], ['orijinal', 'original'],
  ['solid', 'solid'], ['colors', 'solid'], ['colours', 'solid'], ['duz', 'solid'], ['renk', 'solid'], ['renkler', 'solid'],
  ['clubs', 'clubs'], ['club', 'clubs'], ['kulup', 'clubs'], ['kulupler', 'clubs'],
  ['countries', 'countries'], ['country', 'countries'], ['ulke', 'countries'], ['ulkeler', 'countries'],
  ['superlig', 'superlig'], ['superleague', 'superlig'],
]);
const TEAM = new Map([['red', 1], ['kirmizi', 1], ['1', 1], ['blue', 2], ['mavi', 2], ['2', 2]]);
const PAGE_SIZE = 10;
function reply(context, key, params = {}, color = COLOR.INFO) {
  announce(context.room, translate(context, key, params), context.player.id, { color, style: 'normal', sound: 0 });
}
const kitName = (context, preset) => preset.name?.[context.session.language === 'en' ? 'en' : 'tr']
  ?? translate(context, 'kit.custom');

module.exports = function createTeamColorCommands() {
  return [{
    name: 'kit', aliases: ['forma', 'teamcolors'], category: 'admin', adminOnly: true,
    usage: '!forma kirmizi|mavi TAKIM|RENK · !forma liste [grup] [sayfa] · !forma sifirla',
    usageEn: '!kit red|blue TEAM|COLOUR · !kit list [group] [page] · !kit reset',
    description: 'Hazır takım formalarını ve düz renkleri listeler, uygular ve orijinal renklere döndürür.',
    execute(context) {
      const args = context.args, action = normalizeKitName(args[0]);
      const system = context.teamColors;
      if (!action || ['help', 'yardim'].includes(action)) { reply(context, 'kit.usage'); return; }
      if (['list', 'liste'].includes(action)) {
        let group = 'all', rawPage = '1';
        if (args[1] != null && /^\d+$/u.test(args[1])) {
          if (args.length > 2) { reply(context, 'kit.usage'); return; }
          rawPage = args[1];
        } else if (args[1] != null) {
          group = GROUPS.get(normalizeKitName(args[1])); rawPage = args[2] ?? '1';
        }
        if (args.length > 3 || !group || !/^[1-9]\d*$/u.test(rawPage)) { reply(context, 'kit.usage'); return; }
        const presets = system.catalog.presets.filter(preset => group === 'all' || preset.group === group);
        const pages = Math.max(1, Math.ceil(presets.length / PAGE_SIZE)), page = Number(rawPage);
        if (!Number.isSafeInteger(page) || page > pages) { reply(context, 'kit.invalidPage', { pages }, COLOR.WARNING); return; }
        const lines = presets.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
          .map(preset => `${preset.id} · ${kitName(context, preset)}`).join('\n');
        reply(context, 'kit.list', { group: translate(context, `kit.group.${group}`), page, pages, lines });
        return;
      }
      if (['status', 'durum'].includes(action) && args.length === 1) {
        reply(context, 'kit.status', { red: kitName(context, system.get(1)), blue: kitName(context, system.get(2)) });
        return;
      }
      if (['reset', 'sifirla'].includes(action) && args.length === 1) {
        system.reset(); reply(context, 'kit.reset', {}, COLOR.SUCCESS); return;
      }
      const teamId = TEAM.get(action);
      if (!teamId || args.length < 2) { reply(context, 'kit.usage'); return; }
      const name = args.slice(1).join(' '), normalized = normalizeKitName(name);
      const preset = ['original', 'orijinal', 'default'].includes(normalized)
        ? system.original(teamId) : system.catalog.find(name);
      if (!preset) { reply(context, 'kit.notFound', {}, COLOR.WARNING); return; }
      const changed = system.apply(teamId, preset);
      reply(context, changed ? 'kit.applied' : 'kit.already', {
        team: translate(context, teamId === 1 ? 'flow.team.red' : 'flow.team.blue'),
        kit: kitName(context, preset),
      }, COLOR.SUCCESS);
    },
  }];
};
