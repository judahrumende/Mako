// The 1.0.0 package root imports missing optional storage modules. Pin the MIME parser entry directly.
import { parseRawEmail } from "./node_modules/@autopilot-mail/core/dist/email/parser.js";
import { createGateway } from "./gateway.mjs";
export default createGateway(parseRawEmail);
