const RED = 1;
const BLUE = 2;

function slot(key, role, x, y, kickoffX, kickoffY) {
  return Object.freeze({ key, role, position: Object.freeze({ x, y }),
    kickoffPosition: Object.freeze({ x: kickoffX, y: kickoffY }) });
}

module.exports = Object.freeze({
  id: "2-3-1",
  name: "2-3-1",
  outfield: Object.freeze({ defenders: 2, midfielders: 3, forwards: 1 }),
  teams: Object.freeze({
    [RED]: Object.freeze([
      slot("st", "forward", -175, -120, -260, 0),
      slot("ml", "midfielder", -265, -30, -500, -320),
      slot("mc", "midfielder", -175, -30, -500, 0),
      slot("mr", "midfielder", -85, -30, -500, 320),
      slot("dl", "defender", -235, 70, -800, -220),
      slot("dr", "defender", -115, 70, -800, 220),
      slot("gk", "goalkeeper", -175, 150, -1050, 0),
    ]),
    [BLUE]: Object.freeze([
      slot("st", "forward", 175, -120, 260, 0),
      slot("ml", "midfielder", 85, -30, 500, 320),
      slot("mc", "midfielder", 175, -30, 500, 0),
      slot("mr", "midfielder", 265, -30, 500, -320),
      slot("dl", "defender", 115, 70, 800, 220),
      slot("dr", "defender", 235, 70, 800, -220),
      slot("gk", "goalkeeper", 175, 150, 1050, 0),
    ]),
  }),
});
