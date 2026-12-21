import { expect, it } from "vitest";
import { huyaSliceSignal, isHuyaP2pSlice } from "./huya-monitor.ts";

it.each([
  ["https://tx.p2p.huya.com/huyalive/123.slice?seq=1", "known"],
  ["https://tx.p2p.huya.com./huyalive/123.slice", "known"],
  ["https://new-edge.example/huyalive/123.slice", "uncovered"],
  [
    "https://240e_d6_6666_31__e.bytefcdnrd.com/tx.p2p.huya.com/huyalive/123.slice",
    "uncovered",
  ],
  ["https://tx-dm.p2p.huya.com/huyalive/chat-123.slice", undefined],
  ["https://tx.flv.huya.com/src/123.flv", undefined],
  [
    "https://240e_d6_6666_31__e.bytefcdnrd.com/tx-dm.p2p.huya.com/huyalive/chat-123.slice",
    undefined,
  ],
  [
    "https://bytefcdnrd.com.example/tx.p2p.huya.com/huyalive/123.slice",
    undefined,
  ],
  ["https://example.com/download/123.slice", undefined],
] as const)("classifies %s without broadening the guard", (raw, expected) => {
  const url = new URL(raw);
  expect(huyaSliceSignal(url)).toBe(expected);
  expect(isHuyaP2pSlice(url)).toBe(expected === "known");
});
