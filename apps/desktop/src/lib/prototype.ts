/**
 * Untrusted data can never change what every object inherits. Freezing `Object.prototype` is enough
 * for that, but then nobody can give an object of their own a `toString`: an assignment fails when
 * the inherited property is read-only. The code editor does it while it loads. An accessor lets the
 * assignment through, to the object that asked for it and to no other.
 *
 * It uses nothing from outside, so that a test can run it in a world of its own.
 */
export function protectPrototype(): void {
  const prototype = Object.prototype;
  for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
    if (!property.writable) continue;
    const { value, enumerable = false } = property;
    Object.defineProperty(prototype, key, {
      enumerable,
      get: () => value,
      // On the prototype itself it fails, because by then that is frozen.
      set(this: object, own: unknown) {
        const descriptor = { value: own, writable: true, enumerable: true, configurable: true };
        Object.defineProperty(this, key, descriptor);
      },
    });
  }
  Object.freeze(prototype);
}
