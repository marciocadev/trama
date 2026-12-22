import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Missing in jsdom. Nothing in these tests depends on sizes.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
  this.open = true;
};

afterEach(cleanup);
