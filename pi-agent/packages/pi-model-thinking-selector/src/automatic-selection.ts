/**
 * Lets another extension switch the model for its own purposes without the
 * switch being remembered as the user's choice.
 *
 * Extensions do not share module state, so the signal travels on pi's event bus.
 */

import type { EventBus } from "@earendil-works/pi-coding-agent";

const CHANNEL = "model-thinking-selector:automatic-selection";

export async function withAutomaticSelection<T>(events: EventBus, change: () => Promise<T>): Promise<T> {
  events.emit(CHANNEL, true);
  try {
    return await change();
  } finally {
    // pi does not wait for thinking_level_select handlers, so let them start before the signal ends.
    await new Promise((resolve) => setImmediate(resolve));
    events.emit(CHANNEL, false);
  }
}

/** Returns a check for whether the selection event being handled was automatic. */
export function trackAutomaticSelection(events: EventBus): () => boolean {
  let automatic = false;
  events.on(CHANNEL, (active) => {
    automatic = active === true;
  });
  return () => automatic;
}
