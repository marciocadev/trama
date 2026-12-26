/**
 * Zod compiles its checks when it may, and tries it out with the first one. The content policy
 * refuses that, as it should, and reports it as an attack. This has to run before any other module
 * that makes a schema, so it is the first import of the page.
 */
import { config } from "zod";

config({ jitless: true });
