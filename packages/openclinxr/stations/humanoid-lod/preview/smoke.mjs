import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const out = join(root, ".openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/preview");
const url = process.argv[2] ?? JSON.parse(await readFile(join(out, "server.json"), "utf8")).url;
const deps = process.env.OPENCLINXR_STUDY_DEPENDENCIES ??
  (existsSync(join(root, "node_modules/.pnpm")) ? join(root, "node_modules") : resolve(root, "../../../node_modules"));
const require = createRequire(join(deps, "humanoid-lod-preview-smoke.cjs"));
const { chromium } = require("playwright");
const sharp = createRequire(new URL("../package.json", import.meta.url))("sharp");
const browser = await chromium.launch({ headless: true, args: ["--use-gl=angle", "--use-angle=metal"] });
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 950 } });
  const errors = [];
  const network = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (/\.(?:glb|bin|json)$/.test(path)) network.push({ path, status: response.status() });
  });
  await page.goto(url);
  async function ready(actor, tier, face) {
    await page.waitForFunction(({ actor, tier, face }) => {
      const state = window.previewReceipt?.();
      return state?.actor === actor && state.active === tier && state.face === face && state.triangles > 0 &&
        !state.status.startsWith("Loading") && !state.shaderError;
    }, { actor, tier, face }, { timeout: 30_000 });
    return page.evaluate(() => window.previewReceipt());
  }
  async function visibleFrame() {
    const shot = await page.locator("canvas").screenshot();
    const { data, info } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
    const background = data.subarray(0, 3);
    let changed = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (Math.max(...background.map((channel, c) => Math.abs(channel - data[i+c]))) > 10) changed++;
    }
    assert.ok(changed > 1000, "Actor must draw visibly on the canvas");
    return changed;
  }
  const receipts = {};
  receipts.w2Room = await ready("w2", "room", false);
  assert.ok(receipts.w2Room.secure);
  assert.deepEqual(network.map(({ path }) => path), ["/w2/manifest.json", "/w2/tiers/room.glb"]);
  const visiblePixels = { w2Room: await visibleFrame() };
  await page.screenshot({ path: join(out, "w2-10ft.png") });
  await page.getByRole("button", { name: "3 ft", exact: true }).click();
  receipts.w2Approach = await ready("w2", "approach", false);
  await page.getByRole("button", { name: "1 ft", exact: true }).click();
  receipts.w2Face = await ready("w2", "room", true);
  assert.deepEqual(network.map(({ path }) => path), ["/w2/manifest.json", "/w2/tiers/room.glb",
    "/w2/tiers/approach.glb", "/w2/regions/face.bin"]);
  visiblePixels.w2Face = await visibleFrame();
  await page.screenshot({ path: join(out, "w2-1ft-face.png") });
  await page.getByRole("button", { name: "3 in", exact: true }).click();
  await ready("w2", "room", true);
  assert.equal(network.length, 4);
  await page.getByRole("button", { name: "Full", exact: true }).click();
  receipts.w2Full = await ready("w2", "full", false);
  await page.getByRole("button", { name: "10 ft", exact: true }).click();
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  receipts.w2Return = await ready("w2", "room", false);
  assert.equal(network.length, 5);
  await page.getByRole("button", { name: "Tara", exact: true }).click();
  receipts.taraRoom = await ready("tara", "room", false);
  await page.getByRole("button", { name: "3 ft", exact: true }).click();
  receipts.taraApproach = await ready("tara", "approach", false);
  await page.getByRole("button", { name: "Face", exact: true }).click();
  receipts.taraFace = await ready("tara", "room", true);
  visiblePixels.taraFace = await visibleFrame();
  await page.screenshot({ path: join(out, "tara-face.png") });
  assert.deepEqual(network.slice(5).map(({ path }) => path), ["/tara/manifest.json", "/tara/tiers/room.glb",
    "/tara/tiers/approach.glb", "/tara/regions/face.bin"]);
  assert.deepEqual(errors, []);
  assert.ok(network.every(row => row.status === 200));
  const motion1 = await page.evaluate(() => window.previewReceipt().time);
  await page.waitForTimeout(125);
  assert.notEqual(await page.evaluate(() => window.previewReceipt().time), motion1);
  const report = { url, browser: browser.version(), receipts, network, errors, visiblePixels,
    note: "Desktop headless WebGL smoke; no physical headset or immersive session proof." };
  await writeFile(join(out, "smoke.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ url, network, w2: receipts.w2Room.triangles, tara: receipts.taraRoom.triangles }));
} finally { await browser.close(); }
