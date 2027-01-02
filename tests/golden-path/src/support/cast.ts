import { After, Before, setDefaultTimeout } from "@cucumber/cucumber";
import { Ability, actorCalled, configure, type Actor, type Cast, type UsesAbilities } from "@serenity-js/core";
import { BrowseTheWebWithPlaywright as BrowseTheWeb, PlaywrightPage } from "@serenity-js/playwright";
import { chromium, type Browser, type Page } from "playwright";
import { facultyAuthHeader, learnerAuthHeader } from "../../../../tests/openclinxr/helpers/local-auth.js";
import { launch } from "./launcher.js";

const PEOPLE = ["Casey", "Avery", "Morgan", "Lee", "Fran"];

export class CallTheApi extends Ability {
  constructor(private readonly origin: string, private readonly auth: Record<string, string>) {
    super();
  }

  request(path: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin) throw new Error("Expected a local API path");
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(this.auth)) headers.set(key, value);
    if (init.body) headers.set("content-type", "application/json");
    return fetch(url, { ...init, headers, redirect: "error" });
  }
}

let services: Awaited<ReturnType<typeof launch>> | undefined;
let browser: Browser | undefined;
let page: Page | undefined;

class GoldenPathCast implements Cast {
  prepare(actor: Actor): Actor {
    if (!PEOPLE.includes(actor.name)) throw new Error(`${actor.name} is not in the golden path's cast: ${PEOPLE.join(", ")}`);
    if (!services || !page) return actor;
    if (actor.name === "Casey") return actor.whoCan(BrowseTheWeb.usingPage(page), new CallTheApi(services.apiUrl, facultyAuthHeader(actor.name)));
    if (actor.name === "Lee") return actor.whoCan(new CallTheApi(services.apiUrl, learnerAuthHeader(actor.name)));
    return actor;
  }
}

// Allow Playwright assertions to report their own failures before Cucumber times out.
setDefaultTimeout(15_000);
configure({ actors: new GoldenPathCast() });

const authoring = { tags: "@GP-01", timeout: 60_000 };

Before(authoring, async () => {
  services = await launch();
  browser = await chromium.launch();
  page = await browser.newPage({ baseURL: services.adminUrl });
  page.setDefaultTimeout(8_000);
  const { origin } = new URL(services.adminUrl);
  // A case may only ever reach this run's own servers, whatever address the site was built with.
  await page.route((url) => url.protocol.startsWith("http") && url.origin !== origin, route => route.abort("blockedbyclient"));
  // The admin site has no sign-in of its own on a local server, so the suite adds Casey's token.
  const auth = facultyAuthHeader("Casey");
  await page.route(`${services.adminUrl}/admin/**`, route => route.continue({ headers: { ...route.request().headers(), ...auth } }));
});

// Cucumber runs After even if Before or a step fails.
After(authoring, async () => {
  try {
    await browser?.close();
  } finally {
    const running = services;
    services = undefined;
    browser = undefined;
    page = undefined;
    await running?.close();
  }
});

export async function caseyPage(actor: UsesAbilities = actorCalled("Casey")): Promise<Page> {
  const current = await BrowseTheWeb.as(actor).currentPage();
  if (!(current instanceof PlaywrightPage)) throw new Error("Expected Casey's Playwright page");
  return current.nativePage();
}

export async function signInCasey() {
  if (!services) return "pending"; // GP-R2 shares this Given.
  await (await caseyPage()).goto("/authoring/new");
  return undefined;
}
