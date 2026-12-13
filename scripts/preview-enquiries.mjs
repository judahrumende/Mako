import { previewEnquiries } from "../src/public-enquiry.ts";

if (!process.env.ARCHIPELAGO_HOME) throw new Error("Set ARCHIPELAGO_HOME to a disposable, configured fixture.");
const site = await previewEnquiries();
console.log(`Local supplier audit preview: ${site.origin}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, site.close);
