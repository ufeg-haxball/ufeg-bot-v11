const { createPremiumGrantFlow } = require('../premium-grant-flow');

module.exports = function createPremiumCommands() {
  const flow = createPremiumGrantFlow();
  return [{
    name: 'grantpremium', aliases: ['premiumver'], category: 'admin', ownerOnly: true,
    description: 'Oda sahibi Premium verir; mevcut Premium varsa ekleme veya yeni süre seçilir.',
    usage: '!premiumver [id] [gün]', usageEn: '!grantpremium [id] [days]',
    ...flow,
  }];
};
