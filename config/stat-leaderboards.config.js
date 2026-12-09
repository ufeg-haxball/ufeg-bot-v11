module.exports = Object.freeze([
  { name: 'seasonpoints', aliases: ['sp'], stat: 'rankPoints', title: 'seasonPoints', unit: 'points' },
  { name: 'motm', aliases: ['my'], stat: 'playerOfTheMatch', title: 'motm', unit: 'awards' },
  { name: 'goal', aliases: ['gol'], stat: 'goals', title: 'goals', unit: 'goals' },
  { name: 'assist', aliases: [], stat: 'assists', title: 'assists', unit: 'assists' },
  { name: 'saves', aliases: ['gk'], stat: 'saves', title: 'saves', unit: 'saves' },
  { name: 'cs', aliases: [], stat: 'cleanSheets', title: 'cleanSheets', unit: 'cleanSheets' },
  { name: 'steals', aliases: ['tç', 'tc'], stat: 'tackles', title: 'tackles', unit: 'tackles' },
].map(entry => Object.freeze({ ...entry, aliases: Object.freeze(entry.aliases) })));
