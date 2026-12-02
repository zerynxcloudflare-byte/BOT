import test from "node:test";
import assert from "node:assert/strict";
import {
  secureRandomInt, bombsForGame, minePayout, mineText,
  MIN_MINES_BET, MAX_MINES_BET
} from "../src/legacy-bot.js";

test("Mines random selection stays within range and rejects invalid ranges", () => {
  for (let i=0;i<200;i++) {
    const value=secureRandomInt(16);
    assert.ok(Number.isInteger(value) && value>=0 && value<16);
  }
  assert.throws(()=>secureRandomInt(0));
  assert.throws(()=>secureRandomInt(-1));
  assert.throws(()=>secureRandomInt(1.5));
});

test("Mines board has exactly five unique valid bomb cells", () => {
  for (let i=0;i<50;i++) {
    const bombs=bombsForGame();
    assert.equal(bombs.length,5);
    assert.equal(new Set(bombs).size,5);
    assert.ok(bombs.every(cell=>Number.isInteger(cell)&&cell>=0&&cell<16));
  }
});

test("Mines payout validates stakes and all 11 safe cells", () => {
  assert.throws(()=>minePayout({stake:MIN_MINES_BET-1,safe_count:0}));
  assert.throws(()=>minePayout({stake:MAX_MINES_BET+1,safe_count:0}));
  assert.throws(()=>minePayout({stake:MIN_MINES_BET,safe_count:12}));
  assert.equal(minePayout({stake:MIN_MINES_BET,safe_count:0}),MIN_MINES_BET);
  assert.ok(minePayout({stake:MIN_MINES_BET,safe_count:11})>MIN_MINES_BET);
});

test("Mines final winning cell renders without calculating an impossible twelfth payout", () => {
  const text=mineText({
    id:"test-game",owner:"123456789",stake:MIN_MINES_BET,safe_count:11,
    bombs:[0,1,2,3,4],revealed:[5,6,7,8,9,10,11,12,13,14,15],
    pending:null,ended:true,result:"win"
  },{id:123456789,first_name:"Tester"});
  assert.match(text,/تمام خانه‌های امن پیدا شدند/);
  assert.match(text,/برداشت احتمالی پس از خانه امن بعدی: <b>0 ZP<\/b>/);
});
