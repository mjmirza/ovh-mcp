// Plays a second ovh-mcp process for test/order-guard.ts. argv is account, cart id, then the order as JSON.
import { claimOrder } from "../src/order-guard.js";

process.stdout.write(claimOrder(process.argv[2]!, process.argv[3]!, JSON.parse(process.argv[4]!), 24) ?? "claimed");
