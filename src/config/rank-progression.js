module.exports = Object.freeze({
  // Reference rank card: 16 slanted filled/outlined blocks.
  barLength: 16,
  ranks: Object.freeze([
    Object.freeze({ key: "unranked", minPoints: 0, color: 0x8d8078 }),
    Object.freeze({ key: "bronze", minPoints: 1, color: 0x9c8b83 }),
    Object.freeze({ key: "silver", minPoints: 1500, color: 0xc1b9b9 }),
    Object.freeze({ key: "gold", minPoints: 3000, color: 0xd1ca9d }),
    Object.freeze({ key: "elite", minPoints: 4500, color: 0xa4c4cb }),
    Object.freeze({ key: "legend", minPoints: 6000, color: 0xe6aeae }),
    Object.freeze({ key: "unreachable", minPoints: 7500, color: 0x279075 }),
  ]),
});
