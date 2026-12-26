import type { Page } from "playwright";

// Opens a page, and tries once more with longer to wait when the first load runs out of time. Busy sites often
// answer the second time: IKEA timed out on 2 of 4 pages, and python.org, NHS, NPR and Apple on a CI Mac.
export async function openPage(page: Page, url: string, waitUntil: "domcontentloaded" | "load" = "domcontentloaded") {
  try {
    return await page.goto(url, { waitUntil, timeout: 20000 });
  } catch (error) {
    if (!/Timeout \d+ms exceeded/.test(error instanceof Error ? error.message : String(error))) throw error;
    return page.goto(url, { waitUntil, timeout: 45000 });
  }
}
