import { test as register } from "bun:test";

const [index = 1, count = 1] = (process.env.QC_TEST_SHARD ?? "1/1").split("/").map(Number);
let named = 0;

/**
 * `test` for a file whose cases CI divides among its shards. `bun test --shard` divides files, not
 * cases, so a file that takes longer than a shard registers every COUNT-th case itself. Without
 * `QC_TEST_SHARD` (INDEX/COUNT) every case runs.
 */
export function test(...args: Parameters<typeof register>): void {
  const mine = named % count === index - 1;
  named += 1;
  if (mine) register(...args);
}
