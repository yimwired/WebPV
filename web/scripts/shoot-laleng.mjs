// /labs/laleng: the page claims that the griddle writes its own name and browns it; that the
// ladle pours only while held and only over the griddle, never its lip, and a tap pours it all
// where it landed; that the rake spreads the batter without making any more of it, and that a
// careless rake gives a worse crepe than a careful one; that a sweep across the counter selects
// nothing the browser could then drag off mid-stroke; that a press on the crepe tosses it over;
// that a bowl tapped adds its price to the bill and tapped again takes it off, that a handful
// dragged out lands where it is dropped and comes off with a tap like any other, and that a
// touch the browser cancels on a bowl changes nothing; that a bottle draws sauce and the bill
// charges for it, and one picked during a drizzle stays in hand; that a short fold or roll
// springs back and a long one finishes; that the finished cone fits on the screen beside or
// above the bill, turns under a drag from its far side too, and lets the loop sleep; that the
// bill reports what the griddle measured and the stamp says who did the work; that "again"
// starts a clean crepe on the next slip; that the shop can run the whole thing alone without
// taking off a fruit the visitor added; that every step has a keyboard path, and folding in the
// middle of a drizzle still lets the loop sleep; that reduced motion and a browser without WebGL2
// are both looked after; and that all of it holds with real touches on a phone and at every
// window size listed below.
//
// The canvas has no DOM to query, so state is read through `window.__laleng`. Gestures are real
// input: the mouse on a desktop, Input.dispatchTouchEvent on a phone, because page.mouse on a
// phone would skip touch-action and the coarse pointer. Nothing here calls the engine's own
// gesture methods. Run it against a served export, one check at a time (scripts/CLAUDE.md):
//
//   SHOOT_URL=http://127.0.0.1:8788 node web/scripts/shoot-laleng.mjs
//
// ONLY=hand,phone,shop,keyboard,careless,motion,nowebgl,turned,sizes picks parts.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.env.SHOOT_URL || "http://127.0.0.1:8788";
const ROUTE = `${BASE}/labs/laleng`;
const OUT = process.env.AUDIT_OUT || "web/screenshots";
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
mkdirSync(OUT, { recursive: true });

/** The lab switcher's top edge, in px from the bottom of the screen. */
const SWITCHER_ROOM = 66;
const BASE_PRICE = 45;
const BY_HAND_DISCOUNT = 5;

const results = [];
const refused = [];
const retriedTaps = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

// Headless Chromium draws WebGL on SwiftShader unless told otherwise, and the engine turns the
// shadows off on a software renderer, so the checks would not be looking at what a visitor sees.
const GPU = process.platform === "win32" ? ["--use-angle=d3d11"] : [];
const browser = await chromium.launch({ args: [...GPU, "--enable-gpu", "--ignore-gpu-blocklist"] });

async function open({ width = 1600, height = 900, touch = false, reducedMotion = "no-preference", init } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: touch ? 2 : 1,
    hasTouch: touch,
    isMobile: touch,
    reducedMotion,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // Refused sockets are this machine's flake (scripts/CLAUDE.md), listed apart. X4122 is
    // ANGLE's compiler remarking on a float literal in three's own shader chunks.
    const text = message.text();
    if (text.includes("ERR_NETWORK_ACCESS_DENIED")) refused.push(text);
    else if (!text.includes("X4122")) errors.push(text);
  });
  if (init) await page.addInitScript(init);
  try {
    await page.goto(ROUTE, { waitUntil: "load" });
  } catch (error) {
    if (!String(error).includes("ERR_NETWORK_ACCESS_DENIED")) throw error;
    refused.push(`navigation: ${ROUTE}`);
    await page.waitForTimeout(500);
    await page.goto(ROUTE, { waitUntil: "load" });
  }
  const cdp = touch ? await context.newCDPSession(page) : null;
  return { context, page, errors, hand: makeHand(page, cdp), width, height, touch };
}

/** Press, move and lift, in whichever way this kind of device has. */
function makeHand(page, cdp) {
  if (cdp) {
    const send = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    return {
      down: (x, y) => send("touchStart", [{ x, y }]),
      move: (x, y) => send("touchMove", [{ x, y }]),
      up: () => send("touchEnd", []),
      /** The browser taking the touch back, as it does for a system gesture or a resting palm. */
      cancel: () => send("touchCancel", []),
    };
  }
  return {
    down: async (x, y) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
    },
    move: (x, y) => page.mouse.move(x, y),
    up: () => page.mouse.up(),
  };
}

const ready = (page) => page.waitForFunction(() => window.__laleng?.ready === true, null, { timeout: 30000 });

const state = (page) =>
  page.evaluate(() => {
    const engine = window.__laleng;
    return { ...engine.snapshot(), live: engine.field.measure(), chocolate: engine.field.sauceAmount(0) };
  });

const phaseIs = (page, phase, timeout = 30000) =>
  page.waitForFunction((wanted) => window.__laleng?.phase === wanted, phase, { timeout });

async function until(page, predicate, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const s = await state(page);
    if (predicate(s)) return s;
    await page.waitForTimeout(40);
  }
  return null;
}

/** From griddle units, where the griddle's radius is 1, to the pixels a pointer lands on. */
const toScreen = (stage, x, y) => [stage.centerX + x * stage.radius, stage.centerY - y * stage.radius];

async function drag({ page, hand }, points, delay = 16) {
  const { stage } = await state(page);
  const [startX, startY] = toScreen(stage, ...points[0]);
  await hand.down(startX, startY);
  for (const point of points.slice(1)) {
    const [x, y] = toScreen(stage, ...point);
    await hand.move(x, y);
    await page.waitForTimeout(delay);
  }
  await hand.up();
}

/** A press on one spot of the griddle, in griddle units. */
async function pressGriddle({ page, hand }, x, y, held = 40) {
  const { stage } = await state(page);
  const [screenX, screenY] = toScreen(stage, x, y);
  await hand.down(screenX, screenY);
  await page.waitForTimeout(held);
  await hand.up();
}

/** A real tap on a piece of the page. */
async function tap({ page, touch }, locator) {
  const box = await locator.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/**
 * A tap that has to make something happen. Headless Chromium now and then turns a tap that follows
 * a CDP touch drag into pointerdown and pointerup with no click (seen on the restart button after
 * the cone was dragged round, about one run in three, never on desktop). One more tap is allowed
 * and counted, so a real failure still fails and a flake shows in the summary.
 */
async function tapUntil(session, locator, happened, name) {
  await tap(session, locator);
  try {
    await happened();
  } catch {
    retriedTaps.push(name);
    await tap(session, locator);
    await happened();
  }
}

const spiral = (from, to, turns = 28, count = 150) =>
  Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const radius = from + (to - from) * t;
    return [Math.cos(t * turns) * radius, Math.sin(t * turns) * radius];
  });

const shoot = (page, name) => page.screenshot({ path: `${OUT}/laleng-${name}.png` });

const total = (page, touch) =>
  page.evaluate((narrow) => Number(document.querySelector(narrow ? ".ll-bill-pill b" : ".ll-bill-sum")?.textContent), touch);

const bowl = (page, id) => page.locator(`[data-bowl="${id}"]`);

async function priceOf(page, id) {
  const label = await bowl(page, id).getAttribute("aria-label");
  return Number(label.match(/(\d+) บาท/)[1]);
}

const rect = (locator) => locator.evaluate((element) => {
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
});

/** The griddle's picture has to come out square: a global max-width once squeezed it into an oval. */
async function checkGriddleRound(page, label) {
  const box = await rect(page.locator(".ll-griddle"));
  check(`${label}: griddle picture is square`, Math.abs(box.width - box.height) < 1, `${box.width.toFixed(0)}x${box.height.toFixed(0)}`);
}

/** The whole crepe, by hand, on whatever device this page is open on. */
async function handMadeRun(session, label) {
  const { page, touch, width } = session;
  await ready(page);
  await checkGriddleRound(page, label);

  // The opening word.
  const written = await until(page, (s) => s.live.area > 0.05, 8000);
  check(`${label}: the griddle writes its name`, Boolean(written), written ? `area ${written.live.area.toFixed(3)}` : "no batter");
  const browned = await until(page, (s) => s.live.cook > 0.5 && s.asleep, 16000);
  check(`${label}: the word browns, then the loop sleeps`, Boolean(browned), browned ? `cook ${browned.live.cook.toFixed(2)}` : "");
  await shoot(page, `${label}-intro`);

  await tap(session, page.getByRole("button", { name: "หยิบกระบวย" }));
  await phaseIs(page, "pour", 8000);
  await page.waitForTimeout(1000);
  const pourReady = await state(page);
  check(`${label}: the griddle is clean for the pour`, pourReady.live.area === 0, `area ${pourReady.live.area}`);
  check(`${label}: griddle sits in the middle of the screen`, Math.abs(pourReady.stage.centerX - width / 2) < 2, `x ${pourReady.stage.centerX.toFixed(0)}`);
  const asleepAtPour = await until(page, (s) => s.asleep, 4000);
  check(`${label}: nothing to draw while waiting for the pour`, Boolean(asleepAtPour));

  // The lip is not the griddle: a tap there once poured the whole ladle onto the rim.
  await pressGriddle(session, 0.7, 0.7);
  await page.waitForTimeout(600);
  const lipTapped = await state(page);
  check(`${label}: a tap on the griddle's lip pours nothing`, lipTapped.ladle === 1 && lipTapped.live.area === 0, `ladle ${lipTapped.ladle.toFixed(2)}, area ${lipTapped.live.area.toFixed(3)}`);

  // The ladle pours only while held.
  const { stage } = pourReady;
  const [cx, cy] = toScreen(stage, 0.02, 0);
  await session.hand.down(cx, cy);
  await page.waitForTimeout(450);
  await shoot(page, `${label}-pouring`);
  const held = await state(page);
  check(`${label}: holding pours from the ladle`, held.ladle < 0.9, `left ${held.ladle.toFixed(2)}`);
  await session.hand.up();
  await page.waitForTimeout(300);
  const lifted = await state(page);
  await page.waitForTimeout(300);
  const stillLifted = await state(page);
  check(`${label}: lifting stops the pour`, Math.abs(lifted.ladle - stillLifted.ladle) < 0.001, `${lifted.ladle.toFixed(3)} then ${stillLifted.ladle.toFixed(3)}`);
  await session.hand.down(cx, cy);
  await phaseIs(page, "spread", 8000);
  await session.hand.up();

  // A sweep from the empty corner across the bowls used to select them and the canvas, and the
  // next stroke on the griddle then dragged that selection off as a picture while the browser
  // cancelled the rake (Film, 2026-11-08). A mouse selects; a finger on a phone does not.
  if (!touch) {
    await page.evaluate(() => {
      window.__nativeDrags = 0;
      document.addEventListener("dragstart", () => (window.__nativeDrags += 1), true);
    });
    const [gx, gy] = toScreen(stage, 0, 0);
    await session.hand.down(6, 6);
    for (let i = 1; i <= 30; i += 1) await session.hand.move(6 + (gx - 6) * (i / 30), 6 + (gy - 6) * (i / 30));
    await session.hand.up();
    const selected = await page.evaluate(() => getSelection().toString().trim());
    check(`${label}: a sweep across the counter selects nothing`, selected === "", selected.slice(0, 40));
  }

  // The rake.
  await page.waitForTimeout(250);
  const before = await state(page);
  const path = spiral(0.08, 0.8);
  await drag(session, path.slice(0, 70));
  await shoot(page, `${label}-raking`);
  await drag(session, path.slice(70));
  const after = await state(page);
  if (!touch) {
    const drags = await page.evaluate(() => window.__nativeDrags);
    check(`${label}: and no stroke after it gets dragged off as a picture`, drags === 0, `${drags} native drags`);
  }
  check(`${label}: the rake spreads it out`, after.live.radius > before.live.radius * 1.5, `radius ${before.live.radius.toFixed(2)} to ${after.live.radius.toFixed(2)}`);
  check(`${label}: and thins it`, after.live.thickness < before.live.thickness * 0.5, `${before.live.thickness.toFixed(2)} to ${after.live.thickness.toFixed(2)}`);
  const beforeVolume = before.live.area * before.live.thickness;
  const afterVolume = after.live.area * after.live.thickness;
  check(`${label}: without making more batter`, afterVolume < beforeVolume * 1.08, `volume ${beforeVolume.toFixed(3)} to ${afterVolume.toFixed(3)}`);
  check(`${label}: a careful spiral comes out round`, after.live.roundness > 0.9, `round ${after.live.roundness.toFixed(2)}`);

  await phaseIs(page, "cook", 8000);
  await page.waitForTimeout(1200);
  await shoot(page, `${label}-cooking`);
  await phaseIs(page, "flip", 30000);
  await page.waitForTimeout(400);
  await shoot(page, `${label}-flip`);

  // The toss.
  await pressGriddle(session, 0.1, 0.3);
  await phaseIs(page, "tossing", 3000);
  await page.waitForTimeout(450);
  await shoot(page, `${label}-toss`);
  await phaseIs(page, "fill", 5000);
  const landed = await state(page);
  check(`${label}: the toss lands it on its other side`, Math.abs(landed.toss - Math.PI) < 0.001, `toss ${landed.toss.toFixed(3)}`);
  await page.waitForTimeout(700);

  // The bill keeps up with the bowls.
  const start = await total(page, touch);
  check(`${label}: raking it yourself earns the discount`, start === BASE_PRICE - BY_HAND_DISCOUNT, `total ${start}`);
  const strawberry = await priceOf(page, "strawberry");
  await tap(session, bowl(page, "strawberry"));
  await page.waitForTimeout(300);
  check(`${label}: a tapped bowl goes on the bill`, (await total(page, touch)) === start + strawberry, `total ${await total(page, touch)}`);
  check(`${label}: and is ticked`, (await bowl(page, "strawberry").getAttribute("aria-pressed")) === "true");
  await tap(session, bowl(page, "strawberry"));
  await page.waitForTimeout(300);
  check(`${label}: tapped again it comes back off`, (await total(page, touch)) === start, `total ${await total(page, touch)}`);
  await page.waitForTimeout(700);

  // A touch the browser cancels chose nothing: no tap, and no handful dropped where the finger was.
  if (touch) {
    const mangoBox = await rect(bowl(page, "mango"));
    const [mangoX, mangoY] = [mangoBox.left + mangoBox.width / 2, mangoBox.top + mangoBox.height / 2];
    await session.hand.down(mangoX, mangoY);
    await page.waitForTimeout(60);
    await session.hand.cancel();
    await page.waitForTimeout(300);
    check(`${label}: a cancelled touch on a bowl adds nothing`, (await total(page, touch)) === start, `total ${await total(page, touch)}`);
    await session.hand.down(mangoX, mangoY);
    for (let i = 1; i <= 8; i++) {
      await session.hand.move(mangoX, mangoY - i * 10);
      await page.waitForTimeout(16);
    }
    await session.hand.cancel();
    await page.waitForTimeout(700);
    check(`${label}: and a cancelled handful goes back to its bowl`, (await total(page, touch)) === start, `total ${await total(page, touch)}`);
  }

  // A handful dragged out of a bowl lands where it is dropped.
  const blueberry = await priceOf(page, "blueberry");
  const bowlBox = await rect(bowl(page, "blueberry"));
  const [dropX, dropY] = toScreen(stage, 0.15, 0.2);
  await session.hand.down(bowlBox.left + bowlBox.width / 2, bowlBox.top + bowlBox.height / 2);
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    await session.hand.move(
      bowlBox.left + bowlBox.width / 2 + (dropX - bowlBox.left - bowlBox.width / 2) * t,
      bowlBox.top + bowlBox.height / 2 + (dropY - bowlBox.top - bowlBox.height / 2) * t,
    );
    await page.waitForTimeout(16);
  }
  await shoot(page, `${label}-handful`);
  await session.hand.up();
  await page.waitForTimeout(500);
  check(`${label}: a dragged handful goes on the bill`, (await total(page, touch)) === start + blueberry, `total ${await total(page, touch)}`);
  // A handful belongs to no portion, and its bowl once could not take it back while the bill charged for it.
  await tap(session, bowl(page, "blueberry"));
  await page.waitForTimeout(500);
  check(`${label}: tapped, the handful comes back off`, (await total(page, touch)) === start, `total ${await total(page, touch)}`);

  for (const id of ["strawberry", "banana", "blueberry", "cream", "mango", "threads"]) {
    await tap(session, bowl(page, id));
    await page.waitForTimeout(220);
  }
  await page.waitForTimeout(1300);

  // The bottle.
  const bottle = page.getByRole("button", { name: /หยิบขวดช็อกโกแลต/ });
  const noSauce = await state(page);
  const beforeSauce = await total(page, touch);
  await tap(session, bottle);
  await page.waitForTimeout(350);
  const wave = Array.from({ length: 91 }, (_, i) => {
    const t = i / 90;
    const angle = 2.6 + t * 3.6;
    const radius = 0.5 + 0.045 * Math.sin(t * 40);
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  });
  await drag(session, wave);
  await page.waitForTimeout(200);
  const sauced = await state(page);
  check(`${label}: the bottle draws sauce`, sauced.chocolate > noSauce.chocolate + 0.001, `amount ${sauced.chocolate.toFixed(4)}`);
  check(`${label}: the bill charges for it`, (await total(page, touch)) > beforeSauce, `total ${await total(page, touch)}`);
  await tap(session, bottle);

  // A bottle picked while the shop drizzles takes over. The drizzle used to hand its own bottle
  // back when it ended, and the page showed nothing in hand while the next press drew sauce.
  if (!touch) {
    await bottle.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".ll-bottle-pick[aria-pressed='true']") !== null, null, { timeout: 3000 });
    const milk = page.getByRole("button", { name: /หยิบขวดนมข้น/ });
    await tap(session, milk);
    await page.waitForTimeout(2000);
    check(`${label}: a bottle picked mid-drizzle stays in hand`, (await milk.getAttribute("aria-pressed")) === "true");
    await tap(session, milk);
    await page.waitForTimeout(200);
  }
  await shoot(page, `${label}-filled`);

  // A short fold springs back; a long one finishes.
  await tap(session, page.getByRole("button", { name: "พับได้เลย" }));
  await phaseIs(page, "fold", 3000);
  await page.waitForTimeout(250);
  await drag(session, Array.from({ length: 10 }, (_, i) => [0, 0.7 - (i / 9) * 0.2]), 20);
  const sprungFold = await until(page, (s) => s.fold < 0.01, 3000);
  check(`${label}: a short fold springs back`, Boolean(sprungFold));
  const halfway = Array.from({ length: 27 }, (_, i) => [0, 0.7 - (i / 26) * 1.35]);
  await drag(session, halfway.slice(0, 14), 20);
  await shoot(page, `${label}-folding`);
  await drag(session, halfway, 20);
  await phaseIs(page, "roll", 6000);
  check(`${label}: a long fold finishes`, (await state(page)).fold === 1);

  // Likewise the roll.
  await page.waitForTimeout(250);
  const circle = Array.from({ length: 61 }, (_, i) => {
    const angle = (i / 60) * Math.PI * 2;
    return [Math.cos(angle) * 0.5, Math.sin(angle) * 0.5];
  });
  await drag(session, circle.slice(0, 9), 20);
  const sprungRoll = await until(page, (s) => s.roll === 0, 3000);
  check(`${label}: a short roll springs back`, Boolean(sprungRoll));
  await drag(session, circle.slice(0, 28), 20);
  await page.waitForTimeout(150);
  await shoot(page, `${label}-rolling`);
  await drag(session, circle, 20);
  await phaseIs(page, "done", 15000);

  // The bill's verdict.
  await page.waitForTimeout(2600);
  await shoot(page, `${label}-done`);
  const done = await state(page);
  const stamp = await page.locator(".ll-stamp").textContent();
  check(`${label}: the stamp says who did the work`, stamp === "ละเลงเอง", stamp);
  const notes = await page.locator(".ll-bill-notes p").allTextContents();
  const percent = Math.round(done.roundness * 100);
  check(`${label}: the bill reports the roundness it measured`, notes[0]?.includes(`${percent}%`), notes.join(" / "));
  check(`${label}: and all three notes`, notes.length === 3);

  await checkFinishFits(session, label);

  // It turns under a drag, then the page can sleep. The drag starts on the left of the cone's
  // mouth: on a wide screen the cone stands left of the griddle, whose round hit area once left
  // that side deaf.
  const beforeSpin = done.spin;
  const { tip, left } = done.cone;
  const spinX = tip.x - (tip.x - left.x) * 0.6;
  const spinY = left.y + (tip.y - left.y) * 0.15;
  const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [spinX, spinY]);
  check(`${label}: the cone's left side takes the drag`, under === "ll-hit", under);
  await session.hand.down(spinX, spinY);
  for (let i = 1; i <= 16; i++) {
    await session.hand.move(spinX + i * 6, spinY);
    await page.waitForTimeout(16);
  }
  await session.hand.up();
  const turned = await state(page);
  check(`${label}: a drag turns the cone`, Math.abs(turned.spin - beforeSpin) > 0.5, `spin ${beforeSpin.toFixed(2)} to ${turned.spin.toFixed(2)}`);
  const slept = await until(page, (s) => s.asleep, 12000);
  check(`${label}: and then the loop sleeps`, Boolean(slept));

  // Again.
  await page.waitForTimeout(1500);
  await tapUntil(session, page.getByRole("button", { name: "ละเลงอีกแผ่น" }), () => phaseIs(page, "pour", 3000), `${label}: again`);
  await page.waitForTimeout(1000);
  const again = await state(page);
  check(`${label}: again clears the griddle`, again.live.area === 0 && again.roll === 0 && again.fold === 0, `area ${again.live.area} roll ${again.roll}`);
  check(`${label}: and starts a clean bill`, (await total(page, touch)) === BASE_PRICE, `total ${await total(page, touch)}`);
  const slip = await page.locator(".ll-bill-meta dd").first().textContent({ timeout: 500 }).catch(() => null);
  if (!touch) check(`${label}: on the next slip`, slip === "2", slip);
  await shoot(page, `${label}-again`);

  check(`${label}: no console errors`, session.errors.length === 0, session.errors[0]);
}

/** Whether the finished cone, its bill and the restart all fit, and clear each other and the switcher. */
async function checkFinishFits(session, label) {
  const { page, width, height } = session;
  const { cone } = await state(page);
  const bill = await rect(page.locator(".ll-bill"));
  const again = await rect(page.locator(".ll-again .ll-cta"));
  const floor = height - SWITCHER_ROOM;
  const narrow = bill.top > height * 0.3;
  check(`${label}: the cone's top is on screen`, cone.top.y >= 0, `y ${cone.top.y.toFixed(0)}`);
  check(`${label}: the cone's sides are on screen`, cone.left.x >= -2 && cone.right.x <= width + 2, `${cone.left.x.toFixed(0)} to ${cone.right.x.toFixed(0)} of ${width}`);
  check(`${label}: the whole bill is above the switcher`, bill.top >= 0 && bill.bottom <= floor + 1, `${bill.top.toFixed(0)} to ${bill.bottom.toFixed(0)}, floor ${floor}`);
  check(`${label}: the restart button is above the switcher`, again.bottom <= floor + 1 && again.top >= 0, `${again.top.toFixed(0)} to ${again.bottom.toFixed(0)}`);
  check(`${label}: the restart button is on screen`, again.left >= 0 && again.right <= width, `${again.left.toFixed(0)} to ${again.right.toFixed(0)}`);
  if (narrow) {
    check(`${label}: the cone's tip clears the bill`, cone.tip.y <= bill.top + 2, `tip ${cone.tip.y.toFixed(0)}, bill ${bill.top.toFixed(0)}`);
  } else {
    check(`${label}: the cone clears the bill`, cone.right.x <= bill.left + 2, `cone ${cone.right.x.toFixed(0)}, bill ${bill.left.toFixed(0)}`);
    check(`${label}: the cone's tip is above the switcher`, cone.tip.y <= floor, `tip ${cone.tip.y.toFixed(0)}, floor ${floor}`);
  }
}

/** The shop's path through a step, by keyboard. */
async function pressLink(page, name) {
  const link = page.getByRole("button", { name });
  await link.focus();
  await page.keyboard.press("Enter");
}

/**
 * Every step by keyboard, every bowl and bottle on the order when `everything` is set. With
 * `foldMidDrizzle` the fold is asked for while the first bottle is still drizzling.
 */
async function keyboardRun(session, label, { everything = false, foldMidDrizzle = false } = {}) {
  const { page } = session;
  await ready(page);
  await pressLink(page, "หยิบกระบวย");
  await phaseIs(page, "pour", 8000);
  await pressLink(page, "ให้ร้านเทให้");
  await phaseIs(page, "spread", 8000);
  await pressLink(page, "ให้ร้านละเลงให้");
  await phaseIs(page, "cook", 10000);
  await pressLink(page, "เร่งไฟ");
  await phaseIs(page, "flip", 15000);
  await pressLink(page, "ให้ร้านพลิกให้");
  await phaseIs(page, "fill", 6000);
  await page.waitForTimeout(300);

  const toppings = everything ? ["strawberry", "banana", "blueberry", "mango", "cream", "threads"] : ["strawberry", "cream"];
  for (const id of toppings) {
    await bowl(page, id).focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(120);
  }
  const bottles = page.getByRole("button", { name: /หยิบขวด/ });
  const count = everything ? await bottles.count() : 1;
  for (let i = 0; i < count; i++) {
    await bottles.nth(i).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".ll-bottle-pick[aria-pressed='true']") !== null, null, { timeout: 3000 }).catch(() => undefined);
    if (foldMidDrizzle) break;
    await page.waitForFunction(() => document.querySelector(".ll-bottle-pick[aria-pressed='true']") === null, null, { timeout: 8000 });
  }
  if (!foldMidDrizzle) {
    await page.waitForTimeout(800);
    await shoot(page, `${label}-filled`);
  }

  await pressLink(page, "พับได้เลย");
  await phaseIs(page, "fold", 3000);
  await pressLink(page, "พับให้");
  await phaseIs(page, "roll", 6000);
  await pressLink(page, "ม้วนให้");
  await phaseIs(page, "done", 10000);
  await page.waitForTimeout(2600);
}

async function runHand() {
  const session = await open({ width: 1600, height: 900 });
  await handMadeRun(session, "desktop");
  await session.context.close();
}

async function runPhone() {
  const session = await open({ width: 390, height: 844, touch: true });
  await handMadeRun(session, "phone");

  // The pill opens the bill over the tray and it can be closed again.
  const { page } = session;
  await tap(session, page.locator(".ll-bill-pill"));
  await page.waitForTimeout(700);
  check("phone: the pill opens the bill", await page.locator(".ll-bill").isVisible());
  await shoot(page, "phone-bill-open");
  await tap(session, page.getByRole("button", { name: "ปิดบิล" }));
  await page.waitForTimeout(200);
  check("phone: and the bill closes", !(await page.locator(".ll-bill").isVisible()));
  await session.context.close();
}

async function runCareless() {
  const scrub = Array.from({ length: 131 }, (_, i) => {
    const t = i / 130;
    return [-0.8 + 1.6 * Math.abs(((t * 3) % 2) - 1), 0.05];
  });
  const barely = Array.from({ length: 131 }, (_, i) => {
    const t = i / 130;
    return [Math.cos(t * 6) * (0.05 + t * 0.2), Math.sin(t * 6) * (0.05 + t * 0.2)];
  });
  const outcome = {};
  for (const [name, gesture] of Object.entries({ scrub, barely, spiral: spiral(0.08, 0.8) })) {
    const session = await open();
    const { page } = session;
    await ready(page);
    await page.getByRole("button", { name: "หยิบกระบวย" }).click();
    await phaseIs(page, "pour", 8000);
    await page.waitForTimeout(900);
    await pressGriddle(session, 0, 0);
    await phaseIs(page, "spread", 8000);
    await page.waitForTimeout(200);
    await drag(session, gesture);
    await session.hand.move(5, 5);
    // Whatever the visitor left, the griddle moves on without them.
    await phaseIs(page, "cook", 12000);
    await phaseIs(page, "flip", 30000);
    outcome[name] = (await state(page)).live;
    await shoot(page, `careless-${name}`);
    await session.context.close();
  }
  check("careless: a small crepe still moves on to the flip", true, `barely radius ${outcome.barely.radius.toFixed(2)}`);
  check("careless: a back and forth scrub comes out less round than a spiral", outcome.scrub.roundness < outcome.spiral.roundness - 0.05, `${outcome.scrub.roundness.toFixed(2)} and ${outcome.spiral.roundness.toFixed(2)}`);
  check("careless: barely raking leaves it smaller", outcome.barely.radius < outcome.spiral.radius - 0.15, `${outcome.barely.radius.toFixed(2)} and ${outcome.spiral.radius.toFixed(2)}`);
  check("careless: and thicker", outcome.barely.thickness > outcome.spiral.thickness * 1.3, `${outcome.barely.thickness.toFixed(2)} and ${outcome.spiral.thickness.toFixed(2)}`);
}

async function runShop() {
  const session = await open();
  const { page } = session;
  await ready(page);
  await page.getByRole("button", { name: "ให้ร้านทำให้ดู" }).click();

  // A visitor who adds a fruit before the shop reaches it keeps it: the shop's own tap on that
  // bowl used to take it straight back off.
  await phaseIs(page, "fill", 60000);
  await tap(session, bowl(page, "strawberry"));
  const addedFirst = await bowl(page, "strawberry").getAttribute("aria-pressed");
  await page.waitForTimeout(1500);
  const strawberryLater = await bowl(page, "strawberry").getAttribute("aria-pressed");
  const bananaLater = await bowl(page, "banana").getAttribute("aria-pressed");
  check("shop: keeps the fruit a visitor added", strawberryLater === "true" && bananaLater === "true", `strawberry ${addedFirst} then ${strawberryLater}, banana ${bananaLater}`);

  await phaseIs(page, "done", 60000);
  await page.waitForTimeout(2600);
  await shoot(page, "shop-done");
  const stamp = await page.locator(".ll-stamp").textContent();
  check("shop: runs itself to the finish, and says so on the stamp", stamp === "ร้านทำให้", stamp);
  const rows = await page.locator(".ll-bill-rows li").allTextContents();
  check("shop: no discount for watching", !rows.some((row) => row.includes("ลด")), `${rows.length} rows`);
  const { live } = await state(page);
  check("shop: its crepe is round", live.roundness > 0.85, `round ${live.roundness.toFixed(2)}`);
  await checkFinishFits(session, "shop");
  check("shop: no console errors", session.errors.length === 0, session.errors[0]);
  await session.context.close();
}

async function runKeyboard() {
  const session = await open();
  await keyboardRun(session, "keyboard", { foldMidDrizzle: true });
  const { page } = session;
  check("keyboard: every step has a path", (await state(page)).phase === "done");
  // A drizzle cut short by the fold once stayed running for good, and kept the loop awake.
  const slept = await until(page, (s) => s.asleep, 15000);
  check("keyboard: folded mid-drizzle, the loop still sleeps at the end", Boolean(slept));
  check("keyboard: and the bottle is back in its place", (await page.locator(".ll-bottle-pick[aria-pressed='true']").count()) === 0);
  await pressLink(page, "ละเลงอีกแผ่น");
  await phaseIs(page, "pour", 4000);
  check("keyboard: and again", true);
  check("keyboard: no console errors", session.errors.length === 0, session.errors[0]);
  await session.context.close();
}

async function runMotion() {
  const session = await open({ reducedMotion: "reduce" });
  const { page } = session;
  await ready(page);
  const word = await until(page, (s) => s.live.area > 0.05 && s.live.cook > 0.5 && s.asleep, 2500);
  check("reduced motion: the word is simply there, and nothing runs", Boolean(word));
  await keyboardRun(session, "motion");
  const done = await until(page, (s) => s.asleep, 8000);
  check("reduced motion: the finished cone lets the loop sleep", Boolean(done));
  const before = (await state(page)).spin;
  await page.waitForTimeout(800);
  check("reduced motion: the cone holds still", (await state(page)).spin === before, `spin ${before.toFixed(3)}`);
  check("reduced motion: no console errors", session.errors.length === 0, session.errors[0]);
  await session.context.close();
}

async function runNoWebgl() {
  const session = await open({
    init: () => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind === "webgl2" ? null : original.call(this, kind, ...rest);
      };
    },
  });
  const { page } = session;
  await page.waitForFunction(() => document.querySelector(".ll-root")?.dataset.webgl === "missing", null, { timeout: 10000 });
  check("no WebGL2: the page says so", await page.locator(".ll-fallback").isVisible());
  check("no WebGL2: the griddle is still drawn", await page.locator(".ll-griddle").isVisible());
  check("no WebGL2: the button is not offered", await page.getByRole("button", { name: "หยิบกระบวย" }).isDisabled());
  await shoot(page, "no-webgl");
  check("no WebGL2: no page errors", session.errors.length === 0, session.errors[0]);
  await session.context.close();
}

async function runTurned() {
  const session = await open({ width: 844, height: 390, touch: true });
  await session.page.waitForTimeout(800);
  check("landscape phone: asked to turn it upright", await session.page.locator(".ll-turn").isVisible());
  await shoot(session.page, "landscape-phone");
  await session.context.close();
}

const SIZES = [
  [1920, 1080],
  [1366, 768],
  [1280, 720],
  [1024, 768],
  [820, 1180],
  [430, 932],
  [360, 640],
];

async function runSizes() {
  for (const [width, height] of SIZES) {
    const label = `${width}x${height}`;
    const session = await open({ width, height });
    const { page } = session;
    await checkGriddleRound(page, label);
    await keyboardRun(session, label, { everything: true });
    await shoot(page, `${label}-done`);
    await checkFinishFits(session, label);
    check(`${label}: no console errors`, session.errors.length === 0, session.errors[0]);
    await session.context.close();
  }
}

const PARTS = {
  hand: runHand,
  phone: runPhone,
  careless: runCareless,
  shop: runShop,
  keyboard: runKeyboard,
  motion: runMotion,
  nowebgl: runNoWebgl,
  turned: runTurned,
  sizes: runSizes,
};

for (const [name, run] of Object.entries(PARTS)) {
  if (ONLY && !ONLY.has(name)) continue;
  try {
    await run();
  } catch (error) {
    check(`${name}: finished`, false, String(error).split("\n")[0]);
  }
}

await browser.close();
const failed = results.filter((result) => !result.pass);
if (refused.length) console.log(`(${refused.length} requests refused by this machine's Chromium flake)`);
if (retriedTaps.length) console.log(`(taps that needed a second try: ${retriedTaps.join(", ")})`);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
