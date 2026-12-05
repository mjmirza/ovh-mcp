// Plays a second ovh-mcp process for test/order-guard.ts: claims the cart in argv[2] for the order in argv[3].
import { claimOrder } from "../src/order-guard.js";
import { cfgWith } from "./helpers.js";

process.stdout.write(claimOrder(cfgWith(), process.argv[2]!, JSON.parse(process.argv[3]!), 24) ?? "claimed");
