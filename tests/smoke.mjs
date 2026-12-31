// Browser checks against the production build. Run `npm run build` first.
// Set PW_CHANNEL=msedge to use an installed browser instead of Playwright's Chromium.
//
// What to expect is read from the content folder the site was built from (content/, or the
// folder CONTENT_DIR names), so the same checks cover the demo content and anyone's own.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { preview } from "vite";
import { readContent } from "../scripts/content.mjs";

const PORT = 4180;
const URL = `http://localhost:${PORT}/`;
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const site = readContent("site.json");
const facts = readContent("facts.json");
const en = readContent("en.json");
const de = readContent("de.json");

const SOFT_HYPHEN = String.fromCharCode(0xad);
const plain = (text) => text.replaceAll(SOFT_HYPHEN, "");
const isPublic = (url) => url && url !== "#" && url !== `https://github.com/${site.github}`;
// In the order of the language file, which is the order on the site.
const studies = en.projects.items
  .map((p) => ({ ...p, ...facts.projects.find((f) => f.id === p.id) }))
  .filter((p) => p.caseStudy);
const studyPath = (study) => `work/${study.slug}/`;
const analyticsOn = Boolean(site.umamiWebsiteId);
const calendars = readContent("activity.json").calendars ?? [];
const activityOn = Boolean(site.github) && calendars.length > 0;

const server = await preview({ preview: { port: PORT, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const problems = [];

// The script comes from cloud.umami.is and visits are reported to gateway.umami.is.
const UMAMI = /\.umami\.is\//;

const openPage = async ({ path = "", ...options } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  // External services are not part of these checks.
  await context.route(UMAMI, (route) => route.abort());
  const page = await context.newPage();
  page.analyticsRequests = [];
  page.on("request", (request) => {
    if (UMAMI.test(request.url())) page.analyticsRequests.push(request.url());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(message.text())) {
      problems.push(message.text());
    }
  });
  await page.goto(URL + path, { waitUntil: "networkidle" });
  return page;
};

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const check = async (name, run) => {
  await run();
  console.log(`ok - ${name}`);
};

try {
  await check("pre-rendered content works without JavaScript", async () => {
    const page = await openPage({ javaScriptEnabled: false });
    assert.ok((await page.locator("h1").innerText()).includes(en.ui.hero.headline_a));
    // The portrait stays out of the headline, so the heading reads as one plain sentence.
    assert.equal(await page.locator("h1 img").count(), 0);
    assert.equal(await page.locator(`#top img[alt="${en.ui.a11y.portrait}"]`).count(), 1);
    assert.equal(await page.locator('#top a[aria-label^="Case study: "]').count(), Math.min(3, studies.length));
    assert.equal(await page.locator("#projects article").count(), Math.min(7, facts.projects.length));
  });

  await check(site.logo ? "the navigation shows the logo" : "the navigation shows the initials", async () => {
    const page = await openPage();
    const logo = page.locator(`header img[src="${site.logo}"]`);
    if (site.logo) {
      assert.equal(await logo.count(), 1);
      assert.ok(await logo.evaluate((img) => img.complete && img.naturalWidth > 0), "The logo didn't load");
      // The home link is named once, on a phone too, where the name beside the logo is hidden.
      for (const options of [{}, phone]) {
        const named = (await openPage(options)).locator("header").getByRole("link", { name: site.name, exact: true });
        assert.equal(await named.count(), 1, `The home link isn't named "${site.name}" once`);
      }
    } else {
      assert.equal(await page.locator("header a").first().locator("span").first().innerText(), site.initials);
    }
  });

  await check("sections, experience and projects render", async () => {
    const page = await openPage();
    for (const id of ["about", "experience", "expertise", "projects", "contact"]) {
      assert.equal(await page.locator(`#${id}`).count(), 1, id);
    }
    assert.equal(await page.locator("#activity").count(), activityOn ? 1 : 0, "activity shows only with a GitHub user");
    assert.equal(await page.locator("#experience ol > li").count(), facts.experience.length);
    const skills = en.skills.groups.reduce((sum, group) => sum + group.items.length, 0);
    assert.equal(await page.locator("#about li.chip").count(), skills, "skills are listed");
  });

  await check(site.sponsor ? "the sponsor link shows" : "no sponsor link without a sponsor page", async () => {
    const page = await openPage();
    const links = page.locator(`#contact a[href="${site.sponsor}"], footer a[href="${site.sponsor}"]`);
    assert.equal(await links.count(), site.sponsor ? 2 : 0);
    if (site.sponsor) {
      assert.equal(await links.first().getAttribute("target"), "_blank");
      assert.ok((await links.first().innerText()).includes(en.ui.sponsor.title));
    }
  });

  if (activityOn) {
    await check("GitHub activity shows the saved data without asking GitHub", async () => {
      const page = await openPage();
      const requests = [];
      page.on("request", (request) => requests.push(request.url()));
      await page.evaluate(() => document.getElementById("activity").scrollIntoView({ behavior: "instant" }));
      const [recent, ...years] = calendars;
      const days = page.locator('#activity [role="img"] > span');
      assert.equal(await days.count(), recent.counts.length, "a square per day of the last 12 months");
      assert.ok((await page.locator("#activity").innerText()).includes(String(recent.total)));

      // A year shows its own calendar and total, and the readout names the day under the pointer.
      const choices = page.locator('#activity [role="group"] button');
      assert.equal(await choices.count(), calendars.length, "the last 12 months and every year");
      if (years.length) {
        const year = years[0];
        await choices.nth(1).click();
        assert.equal(await choices.nth(1).getAttribute("aria-pressed"), "true");
        assert.equal(await days.count(), year.counts.length, `a square per day of ${year.id}`);
        assert.ok((await page.locator("#activity").innerText()).includes(String(year.total)));
      }
      await days.first().hover();
      assert.match(await page.locator('#activity [aria-live="polite"]').innerText(), /\d{4}/, "the day is named");

      assert.ok((await page.locator('#activity a[href*="/releases/tag/"]').count()) > 0, "a release is listed");
      assert.ok((await page.locator('#activity a[href*="/commit/"]').count()) > 0, "a commit is listed");
      await page.waitForTimeout(300);
      assert.deepEqual(
        requests.filter((url) => url.includes("github")),
        [],
      );
    });
  }

  if (studies.length) {
    await check("case study pages are pre-rendered and linked", async () => {
      const first = studies[0];
      const page = await openPage({ javaScriptEnabled: false, path: studyPath(first) });
      assert.equal(plain(await page.locator("h1").innerText()), plain(first.title));
      assert.equal(await page.title(), `${plain(first.title)} — ${site.name}`);
      assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `${site.url}/${studyPath(first)}`);
      assert.equal(await page.locator("main figure img").count(), first.screens.length);
      // Section links lead back to the home page.
      const about = page.getByRole("link", { name: en.ui.nav.about, exact: true }).first();
      assert.equal(await about.getAttribute("href"), "/#about");

      const last = studies.at(-1);
      const home = await openPage();
      await home.evaluate(() => document.getElementById("projects").scrollIntoView({ behavior: "instant" }));
      // The last case study can sit past the first few projects, behind "View all".
      const card = home.getByRole("link", { name: `${en.ui.study.read}: ${last.title}` });
      if (!(await card.count())) await home.getByRole("button", { name: en.projects.toggle.view_all }).click();
      await card.click();
      await home.waitForURL(new RegExp(`/${studyPath(last)}$`));
      assert.equal(plain(await home.locator("h1").innerText()), plain(last.title));
      // The last case study leads on to the first.
      await home.getByRole("link", { name: new RegExp(en.ui.study.next) }).click();
      await home.waitForURL(new RegExp(`/${studyPath(first)}$`));
      assert.equal(await home.locator("main figure").count(), first.screens.length + (first.video ? 1 : 0));
    });

    const documented = studies.find((study) => study.docs);
    if (documented) {
      await check("a case study links to the documentation", async () => {
        const page = await openPage({ javaScriptEnabled: false, path: studyPath(documented) });
        const link = page.getByRole("link", { name: en.ui.study.docs, exact: true });
        assert.equal(await link.getAttribute("href"), documented.docs);
      });
    }

    const filmed = studies.find((study) => study.video);
    if (filmed) {
      await check("the video of a case study waits until somebody plays it", async () => {
        const page = await openPage({ path: studyPath(filmed) });
        const video = page.locator("main video");
        await video.scrollIntoViewIfNeeded();
        const loaded = await page.evaluate(
          (url) => performance.getEntriesByName(url).length,
          await video.evaluate((one) => one.src),
        );
        assert.equal(loaded, 0, "it loads before somebody plays it");
        assert.equal(await video.getAttribute("aria-label"), filmed.study.video);
      });
    }

    const shown = studies.find((study) => study.screens.length > 1);
    if (shown) {
      await check("screenshots open in a viewer on the page", async () => {
        const page = await openPage({ path: studyPath(shown) });
        const url = page.url();
        await page.locator("main figure a").first().click();
        const viewer = page.locator("dialog[open]");
        assert.equal(await viewer.count(), 1);
        assert.equal(await viewer.locator("img").getAttribute("src"), shown.screens[0]);
        await page.keyboard.press("ArrowRight");
        assert.equal(await viewer.locator("img").getAttribute("src"), shown.screens[1]);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("dialog[open]").count(), 0);
        assert.equal(page.url(), url, "stays on the page");
        assert.equal(page.context().pages().length, 1, "no new tab");
      });
    }
  }

  await check("project filters and details work", async () => {
    const page = await openPage();
    await page.evaluate(() => document.getElementById("projects").scrollIntoView({ behavior: "instant" }));
    if (facts.projects.some((p) => !p.caseStudy)) {
      // The first projects may all have a case study, which has no details button.
      const details = page.locator("#projects article button");
      if ((await details.count()) === 0) {
        await page.getByRole("button", { name: en.projects.toggle.view_all }).click();
      }
      await details.first().click();
      assert.equal(await page.locator("dialog[open]").count(), 1);
      await page.keyboard.press("Escape");
    }
    const publicFilter = en.projects.filters.find((f) => f.id === "public").name;
    await page.locator("button[aria-pressed]", { hasText: publicFilter }).click();
    await page.waitForTimeout(700);
    const publicCount = facts.projects.filter((p) => isPublic(p.github)).length;
    assert.equal(await page.locator("#projects article").count(), Math.min(6, publicCount));
    const studiesFilter = en.projects.filters.find((f) => f.id === "studies")?.name;
    if (studiesFilter) {
      await page.locator("button[aria-pressed]", { hasText: studiesFilter }).click();
      await page.waitForTimeout(700);
      assert.equal(await page.locator("#projects article").count(), Math.min(6, studies.length));
    }
  });

  await check("command menu navigates", async () => {
    const page = await openPage();
    await page.keyboard.press("Control+k");
    await page.keyboard.type("contact");
    await page.keyboard.press("Enter");
    // Smooth scrolling takes longer on slower machines.
    await page.waitForFunction(
      () => Math.abs(document.getElementById("contact").getBoundingClientRect().top) < 200,
      null,
      {
        timeout: 5000,
      },
    );
  });

  if (studies.length > 1) {
    await check("command menu opens a case study", async () => {
      const [from, to] = [studies.at(-1), studies[0]];
      const page = await openPage({ path: studyPath(from) });
      await page.keyboard.press("Control+k");
      await page.keyboard.type(to.slug);
      await page.keyboard.press("Enter");
      await page.waitForURL(new RegExp(`/${studyPath(to)}$`));
      await page.waitForLoadState("networkidle");
      // A section is on the home page, so choosing one from a case study goes there.
      await page.keyboard.press("Control+k");
      await page.keyboard.type("contact");
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/#contact$/);
    });
  }

  await check(site.email ? "the email address shows" : "no email address is published", async () => {
    const page = await openPage();
    assert.equal(
      await page.locator('#contact a[href^="mailto:"], footer a[href^="mailto:"]').count(),
      site.email ? 3 : 0,
    );
    if (!site.email) {
      assert.doesNotMatch(await page.content(), /mailto:/);
      await page.keyboard.press("Control+k");
      assert.equal(await page.getByRole("option", { name: en.ui.cmd.copy }).count(), 0);
    }
  });

  await check("requesting the resume needs only a name and an email", async () => {
    const page = await openPage();
    const form = page.locator("#request-resume");
    const fields = () =>
      form.locator("input[name], textarea[name]:not([name^=g-])").evaluateAll((els) => els.map((el) => el.name));
    assert.deepEqual(await fields(), ["name", "email", "subject", "message"]);

    await page.locator("#top").getByRole("link", { name: en.ui.resume.request }).click();
    await form.getByText(en.ui.resume.text).waitFor();
    assert.deepEqual(await fields(), ["name", "email"]);

    await form.getByRole("button", { name: en.ui.resume.write_message }).click();
    assert.deepEqual(await fields(), ["name", "email", "subject", "message"]);

    await page.keyboard.press("Control+k");
    await page.keyboard.type(en.ui.resume.request);
    await page.keyboard.press("Enter");
    await form.getByText(en.ui.resume.text).waitFor();
    assert.equal(await page.locator('a[href$=".pdf"]').count(), 0, "no resume file is linked");
  });

  await check("German language and title load", async () => {
    const page = await openPage({ locale: "de-DE" });
    await page.waitForTimeout(500);
    assert.ok((await page.locator("h1").innerText()).includes(de.ui.hero.headline_a));
    assert.equal(await page.title(), de.ui.meta.title);

    if (studies.length) {
      const title = de.projects.items.find((p) => p.id === studies[0].id).title;
      const study = await openPage({ locale: "de-DE", path: studyPath(studies[0]) });
      await study.waitForTimeout(500);
      assert.equal(plain(await study.locator("h1").innerText()), plain(title));
      assert.equal(await study.title(), `${plain(title)} — ${site.name}`);
    }
  });

  for (const path of ["", ...studies.map(studyPath)]) {
    await check(`phone layout has no sideways scroll on /${path}`, async () => {
      const page = await openPage({ path, ...phone });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }

  // Magnetic buttons and tilting cards follow a mouse, and stay put for touch and reduced motion.
  const pointerMotion = async (options) => {
    const page = await openPage(options);
    const button = page.locator("#top a.magnetic");
    const card = page.locator(".project-card").first();
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    // Inside the rounded shape: its corners don't count as over the button.
    await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2);
    const magnet = await button.evaluate((el) => el.style.getPropertyValue("--mx-n"));
    await card.scrollIntoViewIfNeeded();
    const cardBox = await card.boundingBox();
    await page.mouse.move(cardBox.x + cardBox.width * 0.05, cardBox.y + cardBox.height / 2);
    const lean = await card.evaluate((el) => el.style.getPropertyValue("--px"));
    return { page, button, card, magnet, lean };
  };

  await check("magnetic buttons and tilting cards follow a mouse", async () => {
    const { page, button, card, magnet, lean } = await pointerMotion();
    assert.ok(Number(magnet) > 0.8, `button leans right: ${magnet}`);
    assert.ok(Number(lean) < -0.4, `card leans left: ${lean}`);
    await page.mouse.move(0, 0);
    assert.equal(await card.evaluate((el) => el.style.getPropertyValue("--px")), "");
    assert.equal(await button.evaluate((el) => el.style.getPropertyValue("--mx-n")), "");
  });

  for (const [name, options] of [
    ["touch screens", phone],
    ["reduced motion", { reducedMotion: "reduce" }],
  ]) {
    await check(`magnetic buttons and tilting cards stay still for ${name}`, async () => {
      const { magnet, lean } = await pointerMotion(options);
      assert.equal(magnet, "");
      assert.equal(lean, "");
    });
  }

  await check("tilting cards keep their reveal and hover transitions", async () => {
    const page = await openPage();
    const property = await page
      .locator(".project-card.reveal")
      .first()
      .evaluate((el) => getComputedStyle(el).transitionProperty);
    for (const name of ["opacity", "translate", "filter", "border-color", "transform"]) {
      assert.ok(property.split(", ").includes(name), `${name} in ${property}`);
    }
  });

  await check("the German headline fits a phone screen", async () => {
    const page = await openPage({ locale: "de-DE", ...phone });
    await page.waitForFunction((text) => document.querySelector("h1").innerText.includes(text), de.ui.hero.headline_a);
    assert.equal(await page.locator("h1").evaluate((h1) => h1.scrollWidth <= h1.clientWidth), true);
  });

  // Umami sets no cookies, so it loads on the first visit and nothing asks for consent.
  await check(
    analyticsOn
      ? "Umami loads on the first visit, with nothing to accept"
      : "without an analytics ID, nothing loads analytics",
    async () => {
      const page = await openPage();
      await page.waitForTimeout(800);
      if (analyticsOn) assert.ok(page.analyticsRequests.length > 0, "Umami loads");
      else assert.deepEqual(page.analyticsRequests, [], "no analytics requests");
      assert.equal(await page.getByRole("button", { name: /cookie/i }).count(), 0, "no cookie banner or settings");
    },
  );

  await check("privacy page opens", async () => {
    const page = await openPage({ path: "privacy/" });
    assert.equal(await page.locator("h1").first().innerText(), "Privacy Policy");
  });

  // GitHub Pages shows this for a missing address. The preview server doesn't, so it's opened directly.
  await check("the page-not-found page links home", async () => {
    const page = await openPage({ path: "404.html" });
    assert.equal(await page.locator("h1").innerText(), "Page not found");
    assert.ok((await page.locator('a[href="/"]').count()) > 0);
    assert.match(await page.title(), new RegExp(`— ${site.name}$`));
  });

  for (const [colorScheme, path] of [
    ["dark", ""],
    ["light", ""],
    ...(studies.length ? [["dark", studyPath(studies[0])]] : []),
    ...(studies.length > 1 ? [["light", studyPath(studies.at(-1))]] : []),
  ]) {
    await check(`no accessibility violations in ${colorScheme} theme on /${path}`, async () => {
      const page = await openPage({ colorScheme, reducedMotion: "reduce", path });
      await page.evaluate(() => document.querySelectorAll(".reveal").forEach((el) => el.classList.add("is-in")));
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () =>
        (await window.axe.run(document)).violations.map((v) => `${v.id} x${v.nodes.length}`),
      );
      assert.deepEqual(violations, []);
    });
  }

  assert.deepEqual(problems, [], "browser errors");
  console.log("All smoke checks passed.");
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
