import type { Page } from "playwright";

export type Verification = "authentication" | "human";

// Only return the category. Neither the prompt nor the code is evidence for the model.
export async function verificationRequired(page: Page): Promise<Verification | undefined> {
  return page.evaluate(() => {
    const [authentication, human] = [
      'input[autocomplete="one-time-code"],input[name="otp" i],input[name="totp" i],input[name="verification_code" i]',
      'iframe[title*="captcha" i],iframe[title*="security challenge" i],.h-captcha,.g-recaptcha,.cf-turnstile',
    ].map(selector => Array.from(document.querySelectorAll(selector))
      .some(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden"));
    if (authentication) return "authentication";
    const heading = [document.title, ...Array.from(document.querySelectorAll("h1,h2,[role=heading]")).slice(0, 8)
      .map(node => (node as HTMLElement).innerText)].join(" ").slice(0, 1200);
    if (/enter (?:your |the )?(?:security|verification|one.time|authentication) code|approve (?:this |the )?(?:sign.in|login)|check your (?:phone|authenticator)|two.(?:factor authentication|step verification)/i.test(heading)) return "authentication";
    if (human ||
        /verify (?:that )?you(?: are|.re) (?:a )?human|human verification|complete (?:the |this )?captcha|security verification required/i.test(heading)) return "human";
    return undefined;
  });
}
