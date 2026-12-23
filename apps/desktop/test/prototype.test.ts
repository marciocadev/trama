import { createContext, runInContext } from "node:vm";
import { expect, test } from "vitest";
import { protectPrototype } from "../src/lib/prototype.ts";

/** Runs code in a world whose `Object.prototype` is protected. The one of the tests stays as it is. */
function run(code: string): unknown {
  const world = createContext({});
  runInContext(`"use strict"; (${protectPrototype.toString()})();`, world);
  return runInContext(`"use strict"; ${code}`, world);
}

test.each([
  "Object.prototype.polluted = true",
  "Object.prototype.toString = () => 'changed'",
  "({}).__proto__.polluted = true",
  "({}).__proto__.hasOwnProperty = () => true",
  "Object.defineProperty(Object.prototype, 'polluted', { value: true })",
  "Object.defineProperty(Object.prototype, 'toString', { value: () => 'changed' })",
  "Object.assign(Object.prototype, JSON.parse('{\"valueOf\":1}'))",
  "delete Object.prototype.toString",
  "Object.setPrototypeOf(Object.prototype, { polluted: true })",
])("nothing changes what every object inherits: %s", (attack) => {
  const after = `[({}).polluted, String({}), ({}).hasOwnProperty('a'), ({}).valueOf() instanceof Object]`;
  expect(run(`let refused = false; try { ${attack} } catch { refused = true } refused`)).toBe(true);
  expect(run(`try { ${attack} } catch {} JSON.stringify(${after})`)).toBe(
    JSON.stringify([undefined, "[object Object]", false, true]),
  );
});

test("an object can still have a property of its own with an inherited name", () => {
  expect(
    run(`
      const own = {};
      own.toString = () => "mine";
      class Parent {}
      Parent.prototype.valueOf = () => 7;
      const child = new Parent();
      child.constructor = "text";
      JSON.stringify([String(own), Object.keys(own), String({}), +child, child.constructor, new Parent().constructor === Parent]);
    `),
  ).toBe(JSON.stringify(["mine", ["toString"], "[object Object]", 7, "text", true]));
});

test("an object that is frozen stays as it is", () => {
  expect(() => run("Object.freeze({}).toString = 1")).toThrow(/not extensible/);
});
