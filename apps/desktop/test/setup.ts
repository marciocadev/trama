import { cleanup, configure } from "@testing-library/react";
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
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
  this.open = false;
  this.dispatchEvent(new Event("close"));
};

// How long to wait for something to appear. The Mac of GitHub may take seconds for what is instant.
configure({ asyncUtilTimeout: 10_000 });

afterEach(cleanup);
