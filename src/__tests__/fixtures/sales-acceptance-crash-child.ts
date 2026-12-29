import { approvedSalesOrder, salesOfferTerms } from "../../sales.js";

const [id, replyId, inputFingerprint, acceptedInputHash] = process.argv.slice(2);
if (!id || !replyId || !inputFingerprint || !acceptedInputHash) throw new Error("Missing sales acceptance fixture inputs.");
approvedSalesOrder({ id, replyId, approved: true, terms: salesOfferTerms("audit", null), inputFingerprint,
  acceptedInputHash, priorFingerprints: new Map<string, string>(), currency: "USD" });
process.exit(86);
