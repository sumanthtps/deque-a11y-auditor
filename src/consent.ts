import type { BrowserContext, Page } from "playwright";
// Chromium supplies a test pattern and a tone, so the real camera and microphone are never opened.
export const mediaArguments = (browserName: string) => browserName === "chromium"
  ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : [];

// Clipboard reading is left out because it would expose what the person last copied.
export async function grantPermissions(context: BrowserContext, url: string | URL) {
  const granted: string[] = [];
  await context.setGeolocation({ latitude: 0, longitude: 0 });
  for (const permission of ["camera", "microphone", "geolocation", "notifications"]) {
    try {
      await context.grantPermissions([...granted, permission], { origin: new URL(url).origin });
      granted.push(permission);
    } catch {
      // Firefox and WebKit support fewer permissions.
    }
  }
  return granted;
}

// Serialized into the page. Marks the accept button of a cookie notice and returns its name.
function findAccept() {
  const known = "#onetrust-accept-btn-handler,#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll,#didomi-notice-agree-button,.fc-cta-consent,#truste-consent-button";
  const accept = /^(?:i['’]m ok with (?:analytics )?cookies|(?:yes,? )?(?:i )?(?:accept|allow|agree|ok|okay|got it|i understand)(?: (?:all|cookies|all cookies|to all|and continue|and close|& continue|& close|(?:additional|optional|analytics|recommended) cookies))*)[.!]?$/i;
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
  const nameOf = (element: HTMLElement) => (element.getAttribute("aria-label") || element.innerText || (element as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
  // "Accept" on its own could agree to terms, so the notice around it must be about cookies.
  const aboutCookies = (element: HTMLElement) => {
    for (let box = element.parentElement, depth = 0; box && box !== document.body && depth < 8; box = box.parentElement, depth++) {
      const text = box.innerText ?? "";
      if (text.length > 4000) return false;
      if (/\bcookies?\b/i.test(text)) return !/\b(?:terms of (?:service|use)|terms and conditions|non-disclosure)\b/i.test(text) || /cookie|consent/i.test(`${box.id} ${box.className}`);
    }
    return false;
  };
  const button = [...document.querySelectorAll<HTMLElement>(known)].find(visible)
    ?? [...document.querySelectorAll<HTMLElement>("button,[role=button],input[type=button],input[type=submit]")].find((element) =>
      visible(element) && !(element as HTMLButtonElement).disabled && accept.test(nameOf(element)) && aboutCookies(element));
  if (!button) return null;
  document.querySelector<HTMLElement>("[data-audit-accept]")?.removeAttribute("data-audit-accept");
  button.setAttribute("data-audit-accept", "");
  return nameOf(button) || "Accept";
}

// Notices often appear after the page loads and can sit in a frame, so keep looking for a short while.
export const bannerNote = ({ name, closed }: { name: string; closed: boolean }) => ({
  id: "cookie-notice", count: 1,
  help: closed ? `A cookie notice was accepted with "${name}" to reach the page. The notice itself is untested. Use --keep-cookies to test it.`
    : `A cookie notice stayed open after "${name}" was pressed. It may cover parts of the page.`,
});

export async function acceptCookies(page: Page, { limit = 2500 } = {}) {
  let deadline = Date.now() + limit;
  let name = null;
  do {
    let open = false;
    for (const frame of page.frames()) {
      const found = await frame.evaluate(findAccept).catch(() => null);
      if (!found) continue;
      // A button can appear before the app responds to it, so press again until the notice is gone.
      if (!name) deadline = Date.now() + 8000;
      name = found;
      open = true;
      const button = frame.locator("[data-audit-accept]").first();
      await button.click({ timeout: 1500 }).catch(() => {});
      await button.waitFor({ state: "hidden", timeout: 700 }).catch(() => {});
      break;
    }
    if (name && !open) return { name, closed: true };
    if (!name) await page.waitForTimeout(200);
  } while (Date.now() < deadline);
  return name ? { name, closed: false } : null;
}

// Pressing the button takes focus away from where the page put it, which would distort a keyboard check.
// A reload shows the page as a returning visitor gets it.
export async function passCookieNotice(page: Page) {
  const notice = await acceptCookies(page);
  if (!notice?.closed) return notice;
  await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
  const focus = await page.evaluateHandle(() => document.activeElement);
  const again = await acceptCookies(page, { limit: 1000 });
  if (again?.closed) {
    await focus.evaluate((element) => {
      if (element?.isConnected && element !== document.body && document.activeElement === document.body) (element as HTMLElement).focus();
    }).catch(() => {});
  }
  await focus.dispose();
  return again ?? notice;
}
