import { mint, hex, topic } from "../apps/web/test/live-fixture.mjs";
import { GRAVITY_TOPICS } from "@objekt-stats/stats";
export const word = (x) => topic(x).slice(2);
export function gravityLogs() {
  return Array.from({ length: 16 }, (_, i) => ({
    ...mint(i + 1),
    logIndex: hex(i),
    topics: [GRAVITY_TOPICS.ABSTRACT_VOTED, topic(1), topic(42)],
    data: "0x" + word(i + 1) + word(2) + word(0),
  })).concat(
    Array.from({ length: 16 }, (_, i) => ({
      ...mint(i + 101),
      logIndex: hex(i + 16),
      topics: [GRAVITY_TOPICS.ABSTRACT_REVEALED, topic(1), topic(42)],
    })),
    [
      {
        ...mint(500),
        logIndex: hex(32),
        topics: [GRAVITY_TOPICS.ABSTRACT_FINALIZED, topic(1), topic(42)],
      },
    ],
  );
}
