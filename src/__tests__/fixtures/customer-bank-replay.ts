// Each invocation confirms one already accepted synthetic bank receipt from a
// fresh Node process, then projects the order and its seller-bound payment.
import {confirmServicePayment,serviceInvoice,serviceOrders} from "../../commerce/service-orders.js";
import {customerCheckout} from "../../commerce/customer-checkout.js";
import {readCustomerPaymentLedger} from "../../commerce/customer-payment-ledger.js";

const receipt=JSON.parse(process.argv[2]??"null") as {
  reference:string;statementId:string;amountAud:string;date:string;approved:boolean;
};
try{
  confirmServicePayment(receipt);
  const order=serviceOrders().find(row=>row.reference===receipt.reference);
  console.log("BANK_REPLAY "+JSON.stringify({
    reference:receipt.reference,
    token:serviceInvoice(receipt.reference).token,
    order,
    checkout:customerCheckout(receipt.reference),
    payments:readCustomerPaymentLedger(Date.now(),receipt.reference).payments,
  }));
}catch(error){
  console.log("BANK_REPLAY "+JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error)}));
}
