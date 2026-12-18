import type { Page } from "playwright";

export async function sensitivePage(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => Boolean(document.querySelector(
      'input[autocomplete="one-time-code"],input[name="otp" i],input[name="totp" i],input[name="verification_code" i],input[type=password],input[autocomplete*=password],input[autocomplete*=credit],input[autocomplete=email],input[type=email],input[name*=token i],input[name*=secret i]',
    )));
  } catch { return true; }
}

