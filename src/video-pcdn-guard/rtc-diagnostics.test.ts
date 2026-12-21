import { expect, it } from "vitest";
import type { Page } from "./guard.ts";
import { monitorRtcUploads } from "./rtc-diagnostics.ts";

it("keeps sampled bytes on ICE errors and reports the final round after close", async () => {
  let sample: () => Promise<void> = async () => {};
  class Peer {
    signalingState = "stable";
    bytes = 0;
    sctp = {
      transport: {
        iceTransport: {
          getSelectedCandidatePair() {
            throw new Error("ICE path unavailable");
          },
        },
      },
    };

    async getStats() {
      return new Map([
        [
          "channel",
          { id: "channel", type: "data-channel", bytesSent: this.bytes },
        ],
      ]);
    }
  }

  const page = {
    RTCPeerConnection: Peer,
    performance,
    setInterval(callback: () => void) {
      sample = async () => {
        callback();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      };
      return 1;
    },
    clearInterval() {},
  };
  const status = monitorRtcUploads(page as unknown as Page);
  const peer = new page.RTCPeerConnection();
  peer.bytes = 128;
  await sample();
  expect(status()).toContain("累计发送 128 B");
  expect(status()).toContain("发送路径：路径未知");
  peer.bytes = 256;
  peer.signalingState = "closed";
  await sample();
  expect(status()).toContain("累计发送 256 B");
  expect(status()).toContain("最近一轮新增 128 B");
});
