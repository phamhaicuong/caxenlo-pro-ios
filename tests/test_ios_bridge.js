const assert = require("assert");
const path = require("path");
const b = require(path.join(__dirname, "../ios_app/Resources/caxenlo_ios_bridge.js"));

const stdBoard = [
  4,6,3,2,1,2,3,6,4, 0,0,0,0,0,0,0,0,0, 0,5,0,0,0,0,0,5,0, 7,0,7,0,7,0,7,0,7,
  0,0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0,
  15,0,15,0,15,0,15,0,15, 0,13,0,0,0,0,0,13,0, 0,0,0,0,0,0,0,0,0, 12,14,11,10,9,10,11,14,12
];

// 1. Standard Xiangqi FEN & legality
assert.strictEqual(b.boardToFen(stdBoard, "w"), "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1");
assert.strictEqual(b.isStandardXiangqiFenLegal(stdBoard), true);

// 2. Jieqi FEN (Maskfish / AB-JChess exact format)
const allHid = stdBoard.map(v => (v !== 0 && v !== 1 && v !== 9) ? 1 : 0);
assert.strictEqual(
  b.boardToJieqiFen(stdBoard, allHid, null, null),
  "xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1"
);
assert.strictEqual(
  b.boardToJieqiFen(stdBoard, new Array(90).fill(0), null, null),
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - 0 1"
);

// 3. Auto-handoff rule: Co Up with hidden > 0 -> Maskfish/AB-JChess; hidden === 0 & legal -> Pikafish 50.3MB!
assert.strictEqual(b.resolveNativeEngineForBoard(false, 0, stdBoard, "maskfish"), "pikafish");
assert.strictEqual(b.resolveNativeEngineForBoard(true, 10, stdBoard, "maskfish"), "maskfish");
assert.strictEqual(b.resolveNativeEngineForBoard(true, 10, stdBoard, "abjchess"), "abjchess");
assert.strictEqual(b.resolveNativeEngineForBoard(true, 0, stdBoard, "maskfish"), "pikafish");
// Cross-river Advisor on open Co Up -> stays on Maskfish (cannot handoff to standard Pikafish!)
const crossAdv = new Array(90).fill(0); crossAdv[4] = 1; crossAdv[85] = 9; crossAdv[40] = 10;
assert.strictEqual(b.resolveNativeEngineForBoard(true, 0, crossAdv, "maskfish"), "maskfish");

// 4. ZingPlay clock unit safety (5 min, 8024 ms elapsed -> full 1500 ms, NEVER 350 ms!)
const roomNormal = { gameDuration: 5, turnDurationSecs: 60, currTurnElapsedTime: 0, players: { "0": { matchElapsedTime: 8024 } } };
const bud1 = b.computeAdaptiveBudget(1500, roomNormal, "0", false);
assert.strictEqual(bud1.ms, 1500);
assert.strictEqual(bud1.effRem, 60);
const roomLow = { gameDuration: 5, turnDurationSecs: 60, currTurnElapsedTime: 0, players: { "0": { matchElapsedTime: 294000 } } };
assert.strictEqual(b.computeAdaptiveBudget(1500, roomLow, "0", false).ms, 400);

// 5. Vietnamese Caro blocked-both-ends guard & Rapfi BOARD command
const c = new Array(225).fill(0);
c[7*15+3] = 2; c[7*15+4] = 1; c[7*15+5] = 1; c[7*15+7] = 1; c[7*15+8] = 1; c[7*15+9] = 2;
assert.strictEqual(b.caroIsWinAtLocal(c, 7*15+6, 1), false);
c[7*15+9] = 0;
assert.strictEqual(b.findCaroInstantTactic(c, 1).cell, 7*15+6);
const rCmd = b.buildRapfiBoardCmd(c, 1);
assert(rCmd.startsWith("BOARD\n") && rCmd.endsWith("\nDONE") && rCmd.includes("4,7,1"));

// 6. ChessDB parser & Ponder pair
const cdb = b.parseChessDBText("move:b2e2,score:12,rank:2|move:h2e2,score:10,rank:2", stdBoard);
assert.strictEqual(cdb.length, 2);
const pb = b.applyUciPair(stdBoard, "b2e2", "b9c7");
assert(pb && b.isStandardXiangqiFenLegal(pb));

console.log("[PASS] All Caxenlo PRO ULTRA MAX iOS bridge tests passed (6/6)!");
