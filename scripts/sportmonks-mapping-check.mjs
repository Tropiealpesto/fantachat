import assert from "node:assert/strict";
import { intStatValue } from "./sportmonks-sync.mjs";

const tackleDetails = [
  { type: { name: "Tacles Won Percentage", code: "tackles-won-percentage", developer_name: "TACKLES_WON_PERCENTAGE" }, data: { value: 100 } },
  { type: { name: "Tackles Won", code: "tackles-won", developer_name: "TACKLES_WON" }, data: { value: 1 } },
  { type: { name: "Tackles", code: "tackles", developer_name: "TACKLES" }, data: { value: 1 } },
];

assert.equal(
  intStatValue(tackleDetails, ["Tackles"], { exact: true }),
  1,
  "Tackles must use the exact Tackles statistic, never the won percentage"
);

assert.equal(
  intStatValue(tackleDetails.slice(0, 2), ["Tackles"], { exact: true }),
  0,
  "Missing Tackles must not fall back to Tackles Won Percentage"
);

console.log("Sportmonks mapping checks passed.");
