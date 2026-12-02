import test from "node:test";
import assert from "node:assert/strict";
import {
  secureRandomInt,
  bombsForGame,
  minePayout,
  MIN_MINES_BET,
  MAX_MINES_BET
} from "../src/legacy-bot.js";

test("Mines random cell selection stays inside the requested range",()=>{
  for(const max of [1,2,4,16,17,32]) {
    for(let i=0;i<100;i++) {
      const value=secureRandomInt(max);
      assert.ok(Number.isInteger(value));
      assert.ok(value>=0&&value<max);
    }
  }
  assert.throws(()=>secureRandomInt(0));
  assert.throws(()=>secureRandomInt(-1));
  assert.throws(()=>secureRandomInt(1.5));
});

test("Mines boards always contain five unique valid bomb cells",()=>{
  for(let i=0;i<100;i++) {
    const bombs=bombsForGame();
    assert.equal(bombs.length,5);
    assert.equal(new Set(bombs).size,5);
    assert.ok(bombs.every(cell=>Number.isInteger(cell)&&cell>=0&&cell<16));
  }
});

test("Mines payout compounds from the original stake and remains a safe integer",()=>{
  assert.equal(minePayout({stake:MIN_MINES_BET,safe_count:0}),MIN_MINES_BET);
  assert.equal(minePayout({stake:MIN_MINES_BET,safe_count:1}),16000);
  assert.equal(minePayout({stake:MIN_MINES_BET,safe_count:2}),25600);
  assert.ok(minePayout({stake:MAX_MINES_BET,safe_count:11})<=Number.MAX_SAFE_INTEGER);
  assert.throws(()=>minePayout({stake:MIN_MINES_BET-1,safe_count:1}));
  assert.throws(()=>minePayout({stake:MIN_MINES_BET,safe_count:12}));
  assert.throws(()=>minePayout({stake:Number.MAX_SAFE_INTEGER,safe_count:11}));
});
