// Headless browser test of the compiled application. Browser traffic goes
// straight to the isolated Worker or local built client files. No HTTP
// listener, shared browser profile, Wrangler state or real service is used.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve, sep, extname } from "node:path";
import { gzipSync } from "node:zlib";
import { sandbox, migrate, unavailable } from "./worker-local.mjs";
import { digest } from "./custody.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const source = {
  path: "data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite",
  hash: "596a6d7f622ccc401341f910c1a196f8e8e918d78732346a537583cd06c9e6f4",
};
const preview = process.argv.includes("--preview");
const output = mkdtempSync(resolve("data/raw/community-"));
console.log("Screens", output);
const client = resolve("apps/web/dist/client");
const origin = "http://localhost";
async function setup(db) {
  await migrate(db);
  const now = Date.now(),
    at = (mins) => new Date(now + 60000 * mins).toISOString();
  const member = await db
    .prepare(
      "SELECT id,name FROM members WHERE artist_id='triples' AND code='S23'",
    )
    .first();
  assert.ok(member);
  const rows = [
    db.prepare(`INSERT INTO spin_outcome_stats
       (artist_id,total_paired_spins,blank_count,fco_count,unique_spinners,updated_at)
       VALUES('triples',4,1,3,2,?),('artms',5,1,4,3,?)`).bind(at(-1), at(-1)),
    db.prepare("INSERT INTO spin_wallet_coverage VALUES('triples',4,2),('artms',1,1)"),
    db.prepare("DELETE FROM drop_schedule"),
    db
      .prepare("INSERT INTO sync_state VALUES ('base',123,?,0,?)")
      .bind(at(-5), at(-5)),
    db
      .prepare(
        `INSERT INTO sale_rounds(slug,artist_id,title,season,objekt_class,on_offline,sale_mechanic,start_at,end_at,
      total_mints,unique_buyers,participating_members,include_in_popularity,is_auto_detected,apollo_event_slug,apollo_event_name)
      VALUES('triples-trial-solo-seoah','triples','SeoAh Winter Portraits','Divine02','Double','online','solo_select',?,?,321,170,1,0,1,'trial','Winter Portraits')`,
      )
      .bind(at(-90), at(-6)),
    db
      .prepare(
        `INSERT INTO sale_round_member_stats(round_slug,member_id,mint_count,unique_buyers,mints_per_buyer,rank,share_pct,relative_index,z_score)
      VALUES('triples-trial-solo-seoah',?,321,170,1.89,1,100,1,0)`,
      )
      .bind(member.id),
    db
      .prepare(
        `INSERT INTO schedule_checks(artist_id,attempted_at,succeeded_at)
      VALUES('triples',?,?) ON CONFLICT(artist_id) DO UPDATE SET attempted_at=excluded.attempted_at,succeeded_at=excluded.succeeded_at,failure=NULL`,
      )
      .bind(at(-2), at(-2)),
  ];
  for (const [id, title, start, end] of [
    ["trial", "SeoAh Winter Portraits", -90, 60],
    ["upcoming", "Midnight in Seoul", 60, 190],
    ["previous", "First snow", -220, -160],
  ]) {
    rows.push(
      db
        .prepare(
          `INSERT INTO drop_schedule(slug,artist_id,name,event_type,start_at,end_at,fetched_at)
      VALUES(?,'triples',?,'shop',?,?,?)`,
        )
        .bind(id, title, at(start), at(end), at(-2)),
    );
  }
  for (const n of [308, 309, 310]) {
    const slug = "trial-" + n;
    rows.push(
      db
        .prepare(
          `INSERT INTO collections(slug,collection_id,artist_id,member_id,raw_member_name,season,objekt_class,
      collection_no,on_offline,total_mints,unique_minters,first_mint_at,last_mint_at,updated_at)
      VALUES(?,?,'triples',?,?,'Divine02','Double',?,'online',107,82,?,?,?)`,
        )
        .bind(
          slug,
          "Divine02 SeoAh " + n + "Z",
          member.id,
          member.name,
          n + "Z",
          at(-90),
          at(-6),
          at(-2),
        ),
      db
        .prepare(
          "INSERT INTO sale_round_collections VALUES('triples-trial-solo-seoah',?)",
        )
        .bind(slug),
      db
        .prepare(
          "INSERT INTO collection_daily_mints(collection_slug,mint_date,mint_count,unique_minters) VALUES(?,?,107,82)",
        )
        .bind(slug, at(-90).slice(0, 10)),
    );
  }
  await db.batch(rows);
}

async function runBrowser({ db, fetch }) {
  await setup(db);
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "chrome",
    headless: true,
  });
  const errors = [];
  const sizes = {};
  try {
    for (const width of preview
      ? [375, 1280]
      : [320, 375, 430, 640, 768, 1024, 1280]) {
      const mobile = width < 640;
      const context = await browser.newContext({
        viewport: { width, height: mobile ? 812 : 900 },
        isMobile: mobile,
        hasTouch: mobile,
        deviceScaleFactor: 1,
        timezoneId: "America/Chicago",
        locale: "en-US",
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(9500);
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => {
        if (
          m.type() === "error" &&
          !m.text().includes("Failed to load resource")
        )
          errors.push(m.text().slice(0, 220));
      });
      await context.route("**/*", async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        try {
          const file = resolve(client, "." + url.pathname);
          if (
            file.startsWith(client + sep) &&
            /\.(?:css|js|svg|woff2|png)$/.test(file)
          ) {
            const mime = {
              ".css": "text/css",
              ".js": "text/javascript",
              ".svg": "image/svg+xml",
              ".woff2": "font/woff2",
              ".png": "image/png",
            };
            return await route.fulfill({
              body: readFileSync(file),
              contentType: mime[extname(file)],
            });
          }
          const headers = { ...request.headers() };
          for (const k of [
            "host",
            "content-length",
            "accept-encoding",
            "connection",
          ])
            delete headers[k];
          const res = await fetch(url.pathname + url.search, {
            method: request.method(),
            headers,
            body: request.postDataBuffer() ?? undefined,
          });
          const body = Buffer.from(await res.arrayBuffer());
          const outgoing = Object.fromEntries(res.headers);
          for (const k of [
            "content-length",
            "content-encoding",
            "transfer-encoding",
            "connection",
          ])
            delete outgoing[k];
          if (request.isNavigationRequest() && !url.search)
            sizes[url.pathname] = [body.length, gzipSync(body).length];
          if (res.status >= 500)
            errors.push([
              res.status,
              url.pathname,
              body.toString().slice(0, 125),
            ]);
          await route.fulfill({ status: res.status, headers: outgoing, body });
        } catch (err) {
          if (!page.isClosed()) errors.push(String(err));
          await route.abort().catch(() => {});
        }
      });
      const shot = async (name) => {
        const result = await page.evaluate(() => {
          const w = document.documentElement.clientWidth;
          return {
            width: w,
            overflow: document.documentElement.scrollWidth - w,
            heading: document.querySelector("h1")?.innerText,
            wide: [...document.querySelectorAll("main *")]
              .filter(
                (x) =>
                  x.getBoundingClientRect().right > w + 2 &&
                  !x.closest(
                    ".overflow-x-auto,.overflow-auto,.overflow-hidden",
                  ),
              )
              .slice(0, 3)
              .map(
                (e) => e.tagName + "." + e.className.toString().slice(0, 64),
              ),
          };
        });
        if (name && (width === 375 || width === 1280 || result.overflow > 0))
          await page.screenshot({
            path: join(output, width + "-" + name + ".png"),
          });
        if (preview || result.overflow || !result.heading)
          console.log(width, name, result);
        if (!preview) {
          assert.equal(result.overflow, 0, name + " overflow at " + width);
          assert.equal(result.width, width);
          assert.ok(result.heading, name);
        }
      };
      async function visit(path, name) {
        const response = await page.goto(origin + path, {
          waitUntil: "networkidle",
        });
        assert.equal(response.status(), 200, path);
        await shot(name);
      }
      try {
        await visit("/", "home");
        await visit("/rounds", "catalog");
        await visit("/members", "members");
        if (!preview && width === 375) {
          await page
            .getByRole("button", { name: "Show full matrix" })
            .scrollIntoViewIfNeeded();
          await shot("matrix");
        }
        if (width === 375 || width === 1280) {
          await visit("/gravity", "gravity");
          assert.match(await page.locator("main").innerText(), /partial coverage/);
          const gravityId = await db.prepare("SELECT gravity_id FROM gravity_polls WHERE cosmo_poll_id=1").first("gravity_id");
          await visit("/gravity/" + gravityId + "?poll=1", "gravity-detail");
          const firstDay = await page.locator("main").innerText();
          assert.match(firstDay, /Partial coverage.*2,371 indexed COMO.*10,758 event total/);
          assert.match(firstDay, /match the Polygon tally/);
          await visit("/gravity/3?poll=59", "gravity-repeat");
          const song = await page.locator("main").innerText();
          assert.match(song, /Partial coverage.*6,793 indexed COMO.*6,764 revealed.*57,340 event total/);
          assert.match(song, /last 20 votes \(29 COMO\) have no recorded choice/);
          await visit("/trades", "trades");
          assert.match(await page.locator("main").innerText(), /top 400/);
          await visit("/spins", "spin-wallets");
          const spins = await page.locator("main").innerText();
          assert.match(spins, /4 settled Spins · 2 distinct wallet addresses/);
          assert.doesNotMatch(spins, /paired Abstract|at least 2 distinct/);
          await visit("/spins?artist=artms", "spin-wallets-partial");
          assert.match(await page.locator("main").innerText(), /at least 3 distinct wallet addresses/);
          await visit("/earnings", "earnings");
          assert.match(await page.locator("main").innerText(), /Digital list-price equivalent/);
          await visit("/wallet", "wallet");
          assert.equal(await page.getByLabel("Chains to search").locator("option").count(), 4);
          if (width === 375) await checkWalletRetry(page);
        }
        await visit("/rounds/triples-trial-solo-seoah", "detail");
        if (!preview) await interactions({ page, shot, width, visit, db });
        console.log("Checked", width);
      } catch (e) {
        console.log(page.url());
        await page.screenshot({ path: join(output, width + "-failure.png") });
        throw e;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    console.log("Sizes", sizes, "Errors", errors.slice(0, 6));
  }
  assert.deepEqual(errors, []);
}
await sandbox(async ({ run, snapshots }) => {
  snapshots.set("legacy", source);
  await run("legacy", unavailable, runBrowser);
});
assert.equal(await digest(source.path), source.hash);

async function checkWalletRetry(page) {
  const address = "0x" + "a".repeat(40);
  const card = (tokenId) => ({
    tokenId,
    slug: "s1",
    collectionId: "Divine02 SeoYeon 101Z",
    artistId: "triples",
    rawArtist: "tripleS",
    memberName: "SeoYeon",
    season: "Divine02",
    objektClass: "First",
    collectionNo: "101Z",
    onOffline: "online",
  });
  let attempts = 0;
  const batches = [];
  await page.route("**/api/wallet/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/lookup"))
      return route.fulfill({
        json: {
          identity: { address, inputType: "address" },
          warnings: [],
          needsBaseRefresh: false,
          base: {
            address,
            headBlock: 70000000,
            openingTokenIds: [],
            logs: [1, 2].map((tokenId) => ({
              chain: "base",
              txHash: "0x" + String(tokenId).repeat(64),
              tokenId,
              logIndex: tokenId,
              blockNumber: 69000000,
              from: "0x" + "0".repeat(40),
              to: address,
              timestamp: "2026-12-18T00:00:00Z",
            })),
          },
          abstract: { address: null, logs: [] },
          polygon: { address: null, loaded: true, logs: [], eras: [] },
          unresolvedTokenIds: [1, 2],
          missingTokenIds: [],
          members: [],
          metadata: {},
          curatedPrices: {},
        },
      });
    if (url.pathname.endsWith("/resolve-tokens")) {
      batches.push(route.request().postDataJSON().tokenIds);
      attempts++;
      if (attempts === 1)
        return route.fulfill({
          status: 503,
          json: { error: "simulated outage" },
        });
      if (attempts === 2)
        return route.fulfill({
          json: { resolved: { 1: card(1) }, failedIds: [2] },
        });
      if (attempts === 3)
        return route.fulfill({ json: { resolved: {}, remainingIds: [2] } });
      return route.fulfill({ json: { resolved: { 2: card(2) } } });
    }
    if (url.pathname.endsWith("/gravity"))
      return route.fulfill({
        json: {
          summary: {
            totalComoSpent: 0,
            abstractComoSpent: 0,
            polygonComoSpent: 0,
            baseComoSpent: 0,
            gravitiesParticipated: 0,
            pollsParticipated: 0,
            totalVotes: 0,
            winRatePct: null,
          },
          history: [],
          liveComoBalance: { triples: 0, artms: 0 },
        },
      });
    return route.fulfill({ json: { collections: {}, newDrops: {} } });
  });
  await page.getByLabel("Chains to search").selectOption("base");
  await page.getByPlaceholder(/Enter COSMO nickname/).fill(address);
  await page.getByRole("button", { name: "Estimate Spend" }).click();
  const retry = page.getByRole("button", { name: /Retry 1 missing/ });
  await retry.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("chain"), "base");
  await retry.click();
  await page.getByText(/0 missing records/).waitFor();
  assert.deepEqual(batches, [[1, 2], [1, 2], [2], [2]]);
  await page.unroute("**/api/wallet/**");
}

async function interactions({ page, shot, width, visit, db }) {
  // Never touch the system clipboard during a recap test.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (t) => {
          window.testRecap = t;
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Copy Recap" }).click();
  const recap = await page.evaluate(() => window.testRecap);
  assert.match(recap, /unverified/);
  assert.match(recap, /Base through .* UTC/);
  assert.doesNotMatch(recap, /170 wallets|321 Objekts minted/);
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  for (const path of [
    "/wallet",
    "/leaderboards",
    "/earnings",
    "/trades",
    "/gravity",
    "/spins",
    "/methodology",
  ])
    assert(
      await page.locator('#more-links a[href^="' + path + '"]').isVisible(),
      path,
    );
  await page.keyboard.press("Escape");
  await page.locator("#more-links").waitFor({ state: "hidden" });
  await visit("/", "home");
  const stamp = page.getByRole("button", { name: /Updated .*Show UTC/ });
  await stamp.click();
  assert.match(
    await page
      .getByRole("button", { name: /Updated .*Show local time/ })
      .textContent(),
    /UTC/,
  );
  await page.getByLabel("Find a member, card or release").fill("S23");
  await page
    .getByRole("link", { name: /S23 SeoAh/ })
    .first()
    .waitFor();
  await page.getByLabel("Find a member, card or release").fill("S23 309Z");
  await page.getByRole("button", { name: "Search releases" }).click();
  await page.waitForURL(/rounds\?.*q=/);
  const result = page.locator('main li a[href*="trial-solo"]');
  await result.waitFor();
  await page
    .getByRole("combobox", { name: "Season", exact: true })
    .selectOption("Divine02");
  await page.waitForURL(/season=Divine02/);
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("mints");
  await page.waitForURL(/sort=mints/);
  await page
    .getByRole("combobox", { name: "Release type" })
    .selectOption("solo");
  await page.waitForURL(/filter=solo/);
  const url = page.url();
  assert.equal(new URL(url).searchParams.get("season"), "Divine02");
  assert.equal(new URL(url).searchParams.get("sort"), "mints");
  assert.equal(new URL(url).searchParams.get("q"), "S23 309Z");
  await page.reload({ waitUntil: "networkidle" });
  await shot("results");
  assert.equal(
    await page.getByRole("combobox", { name: "Sort by" }).inputValue(),
    "mints",
  );
  assert.equal(await page.locator("main ul li").count(), 1);
  await result.click();
  await page.waitForURL("**/rounds/triples-trial-solo-seoah");
  await page.goBack();
  await result.waitFor();
  assert.equal(page.url(), url);
  assert.equal(await page.locator("#release-search").inputValue(), "S23 309Z");
  await page.getByRole("link", { name: "Clear filters" }).click();
  await page.waitForURL(origin + "/rounds");
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await page.waitForURL(/page=2/);
  await page.getByText("31–60 of", { exact: false }).first().waitFor();
  await page.getByRole("link", { name: "ARTMS", exact: true }).click();
  await page.waitForURL(/artist=artms/);
  await shot("artms");
  assert(!page.url().includes("page="));
  await visit("/events", "events");
  await visit("/members/triples-seoyeon", "profile");
  assert.equal(await page.locator(".member-history tbody tr").count(), 30);
  if (width === 375) {
    await page
      .getByRole("heading", { name: /Sale Round History/ })
      .evaluate((el) => el.scrollIntoView());
    await shot("history");
  }
  await page.getByRole("button", { name: /Show all .* releases/ }).click();
  assert((await page.locator(".member-history tbody tr").count()) > 30);
  await page.getByRole("button", { name: /Show latest 30/ }).click();
  await visit("/members", "members");
  const chart = page.getByRole("slider", { name: /by release/ });
  await chart.focus();
  await chart.press("Home");
  const first = Number(await chart.getAttribute("aria-valuenow"));
  await chart.press("ArrowRight");
  assert.equal(Number(await chart.getAttribute("aria-valuenow")), first + 1);
  await chart.press("End");
  assert.equal(
    await chart.getAttribute("aria-valuenow"),
    await chart.getAttribute("aria-valuemax"),
  );
  await chart.press("Escape");
  const start = page.getByRole("slider", { name: "Start of chart range" });
  const value = Number(await start.inputValue());
  await start.press("ArrowRight");
  assert.equal(Number(await start.inputValue()), value + 1);
  await page.getByRole("button", { name: "Show chart data" }).click();
  await page.getByRole("region", { name: "Chart data" }).waitFor();
  assert(
    (await page.locator('div[aria-label="Chart data"] tbody tr').count()) >= 2,
  );
  await shot("chart");
  if (width < 1024) {
    await page.getByRole("button", { name: "Show full matrix" }).click();
    await page.getByRole("region", { name: "Full member matrix" }).waitFor();
    await page.getByRole("button", { name: "Show compact rows" }).click();
  }
  const long = await db
    .prepare(
      "SELECT round_slug FROM round_daily_mints GROUP BY 1 HAVING count(*)>62 ORDER BY count(*) DESC LIMIT 1",
    )
    .first("round_slug");
  assert(long);
  await visit("/rounds/" + long, "long");
  await page.getByRole("button", { name: /Show all .* active days/ }).click();
  await page.getByRole("button", { name: "Summarize by month" }).click();
  if (width === 1280) {
    await checkClock(page, db);
    // 1280 CSS pixels at 200% browser zoom give a 640 CSS pixel layout.
    // Also exercise text-only magnification with the desktop viewport.
    await page.goto(origin + "/rounds", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await shot("large-text");
    assert(
      await page
        .getByText("Top by wallets", { exact: true })
        .first()
        .isHidden(),
      "The desktop header should collapse at double text size",
    );
  }
  if (width === 375) {
    await visit("/artms", "artms-home");
    await page.getByText(/Schedule unavailable/).waitFor();
  }
  for (const url of [
    "/rounds/missing-release-test",
    "/members/missing-member-test",
  ]) {
    const res = await page.goto(origin + url, { waitUntil: "networkidle" });
    assert.equal(res.status(), 404, url);
    await shot(null);
  }
}

async function checkClock(page, db) {
  // Use simulated visibility and browser time, not changes to the system clock.
  const end = new Date(Date.now() + 25000).toISOString();
  await db
    .prepare("UPDATE drop_schedule SET end_at=? WHERE slug='trial'")
    .bind(end)
    .run();
  await db
    .prepare("UPDATE drop_schedule SET start_at=? WHERE slug='upcoming'")
    .bind(end)
    .run();
  await page.clock.install();
  await page.goto(origin + "/", { waitUntil: "networkidle" });
  const current = page.locator('section[aria-label="Drop schedule"] h3');
  assert.match(await current.textContent(), /SeoAh/);
  await db
    .prepare(
      "UPDATE drop_schedule SET name='Midnight premiere' WHERE slug='upcoming'",
    )
    .run();
  await page.clock.fastForward(30000);
  await page.getByRole("heading", { name: "Midnight premiere" }).waitFor();
  await db
    .prepare(
      "UPDATE drop_schedule SET name='Refreshed on interval' WHERE slug='upcoming'",
    )
    .run();
  await page.clock.fastForward(61000);
  await page.getByRole("heading", { name: "Refreshed on interval" }).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await db
    .prepare("UPDATE drop_schedule SET name='Resumed' WHERE slug='upcoming'")
    .run();
  await page.clock.fastForward(120000);
  await page.waitForLoadState("networkidle");
  assert.equal(await current.textContent(), "Refreshed on interval");
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByRole("heading", { name: "Resumed" }).waitFor();
  await db
    .prepare("UPDATE drop_schedule SET name='Focused' WHERE slug='upcoming'")
    .run();
  await page.clock.fastForward(2000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("heading", { name: "Focused" }).waitFor();
  console.log("Boundary, timer, hidden tab, resume and focus passed");
}
