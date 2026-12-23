import { buildEngine } from "../build.ts";

/** The tests run the bundle that the app will ship. */
export default async (): Promise<void> => {
  await buildEngine();
};
