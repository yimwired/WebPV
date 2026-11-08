"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Volume2, VolumeX } from "lucide-react";

import { Bill, orderTotal } from "./bill";
import type { LalengEngine, OrderReport, Phase, Stage } from "./engine";
import { SAUCES, TOPPINGS, type SauceId, type ToppingId } from "./menu";

declare global {
  interface Window {
    /** The checks read the griddle through this, since a canvas has no DOM to query. */
    __laleng?: LalengEngine;
  }
}

const ASSETS = "/lab-assets/laleng";
const NARROW = "(max-width: 699px), (max-aspect-ratio: 23/20)";

/** Every gesture in the stall belongs to the engine: a browser drag would cancel the pointer mid-stroke. */
const refuseNativeDrag = (event: ReactDragEvent) => event.preventDefault();

const PROMPTS: Record<Phase, { say: string; skip?: string }> = {
  intro: { say: "" },
  scrape: { say: "ขูดกระทะแป๊บ" },
  pour: { say: "กดค้างบนกระทะ เทให้หมดกระบวย", skip: "ให้ร้านเทให้" },
  spread: { say: "ลากไม้ละเลงวนออกไป ให้บางทั่วแผ่น", skip: "ให้ร้านละเลงให้" },
  cook: { say: "ปล่อยให้สุก รอขอบล่อนจากกระทะ", skip: "เร่งไฟ" },
  flip: { say: "ขอบล่อนแล้ว กดบนแผ่นเพื่อตวัดพลิก", skip: "ให้ร้านพลิกให้" },
  tossing: { say: "ฮึบ" },
  fill: { say: "แตะถ้วยใส่ไส้ หยิบขวดมาวาด จะเขียนชื่อก็ได้", skip: "พับได้เลย" },
  fold: { say: "ลากลงมา พับครึ่งแผ่น", skip: "พับให้" },
  roll: { say: "ลากวนไปมา ม้วนเป็นกรวย", skip: "ม้วนให้" },
  done: { say: "ลากหมุนดูรอบๆ ได้" },
};

/** What the finished bill and the switcher under it take from the bottom of a narrow screen, in px. */
const NARROW_BILL_ROOM = 336;
/** How wide the finished cone is for its height, bouquet included. */
const CONE_WIDTH_TO_HEIGHT = 0.82;

/** The bill is dated in the visitor's browser: a static page would otherwise carry the day it was built. */
const neverChanges = () => () => {};
const todayInThai = () => new Date().toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
const noDateOnServer = () => "";

const EMPTY_ORDER: OrderReport = { toppings: [], sauces: [], byHand: false, roundness: 0, thickness: 0, cookSeconds: 0, browning: 0 };

function computeStage(width: number, height: number, phase: Phase, narrow: boolean): Stage {
  if (narrow) {
    const radius = Math.min(width * 0.44, height * 0.245);
    const centerY = radius * 1.12 + 8;
    const heroRoom = Math.min(height - NARROW_BILL_ROOM - 24, (width - 12) / CONE_WIDTH_TO_HEIGHT, height * 0.52);
    return {
      centerX: width / 2,
      centerY,
      radius,
      heroX: width / 2,
      heroY: 10 + heroRoom / 2,
      heroHeight: heroRoom / height,
      heroMaxScale: 3,
    };
  }
  // Set a little above the middle: the lab switcher takes the bottom of the screen.
  const radius = Math.min(height * 0.372, width * 0.215);
  const centerX = phase === "intro" ? width * 0.33 : width * 0.5;
  return { centerX, centerY: height * 0.472, radius, heroX: width * 0.32, heroY: height * 0.46, heroHeight: 0.78, heroMaxScale: 3 };
}

const LALENG_CSS = `
html:has(.ll-root), html:has(.ll-root) body {
  overflow: hidden;
  overscroll-behavior: none;
}
.ll-root {
  --ink: #2a1a12;
  --paper: #f8f2e4;
  --red: #a81f19;
  --ballpoint: #1f3a94;
  --ease: cubic-bezier(.2, .85, .25, 1);
  --bowl: clamp(92px, min(10.8vw, 19.5vh), 232px);
  --bill-w: clamp(216px, 20vw, 348px);
  --bill-big: 1.1;
  position: fixed;
  inset: 0;
  height: 100dvh;
  overflow: hidden;
  isolation: isolate;
  color: var(--ink);
  background-color: #c6c9bc;
  background-image: url(${ASSETS}/terrazzo.webp);
  background-size: 512px 512px;
  font-family: var(--font-laleng-print), system-ui, sans-serif;
  /* Nothing here is text to copy. A drag that starts on the counter used to select the bowls and
     the canvas, and the next stroke on the griddle then carried that selection off as a picture
     while the browser cancelled the rake or the sauce under it. */
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.ll-vignette {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background: radial-gradient(120% 110% at 42% 40%, rgba(255, 250, 235, 0.16), rgba(40, 42, 30, 0.2) 100%);
}
.ll-griddle {
  position: absolute;
  left: var(--stage-x, 50vw);
  top: var(--stage-y, 50vh);
  width: calc(var(--stage-r, 38vh) * 2.8);
  max-width: none;
  height: calc(var(--stage-r, 38vh) * 2.8);
  transform: translate(-50%, -50%);
  z-index: 1;
  pointer-events: none;
  user-select: none;
}
.ll-dim {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background: rgba(34, 24, 14, 0.56);
  backdrop-filter: blur(5px);
  opacity: 0;
  transition: opacity 0.9s ease;
}
.ll-root[data-phase="done"] .ll-dim { opacity: 1; }
.ll-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 4;
  pointer-events: none;
}
.ll-sun {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: 9;
  pointer-events: none;
  mix-blend-mode: multiply;
  user-select: none;
  transition: opacity 0.9s ease;
}
.ll-root[data-phase="done"] .ll-sun { opacity: 0.4; }
.ll-hit {
  position: absolute;
  left: var(--stage-x, 50vw);
  top: var(--stage-y, 50vh);
  width: calc(var(--stage-r, 38vh) * 2.04);
  height: calc(var(--stage-r, 38vh) * 2.04);
  transform: translate(-50%, -50%);
  border-radius: 50%;
  z-index: 5;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}
/* The finished cone stands off to one side of the griddle, so in the last step the whole counter turns it. */
.ll-root[data-phase="done"] .ll-hit {
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  transform: none;
  border-radius: 0;
  cursor: grab;
}
@media (pointer: fine) {
  .ll-root[data-tool="on"] .ll-hit { cursor: none; }
}

/* The opening card */
.ll-card {
  position: absolute;
  z-index: 6;
  left: calc(var(--stage-x, 33vw) + var(--stage-r, 38vh) * 1.42);
  right: clamp(20px, 5vw, 96px);
  top: 50%;
  max-width: 660px;
  padding: clamp(24px, 3.1vw, 52px);
  background: var(--paper);
  transform: translateY(-50%) rotate(-0.8deg);
  box-shadow: 10px 16px 26px rgba(30, 22, 10, 0.3), 2px 3px 5px rgba(30, 22, 10, 0.2);
  transition: transform 0.65s var(--ease), opacity 0.4s ease;
}
.ll-card::before {
  content: "";
  position: absolute;
  top: -15px;
  left: 50%;
  width: 128px;
  height: 32px;
  transform: translateX(-50%) rotate(1.6deg);
  background: rgba(226, 211, 164, 0.82);
  box-shadow: 0 1px 2px rgba(50, 40, 20, 0.2);
}
.ll-root:not([data-phase="intro"]) .ll-card {
  transform: translate(130%, -50%) rotate(7deg);
  opacity: 0;
  pointer-events: none;
}
.ll-kicker {
  margin: 0 0 clamp(10px, 1.2vw, 18px);
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(17px, 1.45vw, 23px);
  color: var(--red);
}
.ll-card h1 {
  margin: 0;
  font-family: var(--font-laleng-display), serif;
  font-weight: 400;
  font-size: clamp(31px, 3.55vw, 66px);
  line-height: 1.24;
  letter-spacing: 0;
  text-wrap: balance;
}
.ll-card h1 span { display: block; }
.ll-lede {
  margin: clamp(14px, 1.5vw, 24px) 0 clamp(20px, 2.2vw, 34px);
  font-size: clamp(16px, 1.22vw, 20px);
  line-height: 1.7;
  max-width: 34em;
}
.ll-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 20px;
}
.ll-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 54px;
  padding: 10px 30px;
  border: 0;
  border-radius: 999px;
  background: var(--red);
  color: #fff8ec;
  font: inherit;
  font-weight: 600;
  font-size: clamp(17px, 1.28vw, 21px);
  cursor: pointer;
  box-shadow: inset 0 0 0 2px rgba(255, 240, 210, 0.3), 3px 5px 10px rgba(50, 20, 8, 0.35);
  transition: transform 0.18s var(--ease), background-color 0.18s ease;
}
.ll-cta:hover { background: #8f1712; transform: translateY(-1px); }
.ll-cta:active { transform: translateY(1px); }
.ll-link {
  min-height: 44px;
  padding: 6px 2px;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: clamp(15px, 1.1vw, 18px);
  text-decoration: underline;
  text-underline-offset: 4px;
  text-decoration-thickness: 1px;
  cursor: pointer;
}
.ll-root button:focus-visible {
  outline: 3px solid var(--ballpoint);
  outline-offset: 3px;
}

/* The prompt: a strip of masking tape over the griddle */
.ll-prompt {
  position: absolute;
  z-index: 7;
  left: var(--stage-x, 50vw);
  top: 10px;
  display: flex;
  align-items: center;
  gap: 4px 14px;
  width: max-content;
  max-width: min(94vw, 760px);
  padding: 7px 18px;
  transform: translateX(-50%) rotate(-0.5deg);
  background: rgba(241, 231, 203, 0.97);
  box-shadow: 2px 4px 8px rgba(40, 30, 12, 0.28);
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(17px, 1.42vw, 24px);
  line-height: 1.3;
  transition: opacity 0.3s ease, transform 0.45s var(--ease);
}
.ll-root[data-phase="intro"] .ll-prompt {
  opacity: 0;
  transform: translate(-50%, -160%);
  pointer-events: none;
}
.ll-prompt .ll-link {
  flex: none;
  min-height: 34px;
  font-family: var(--font-laleng-print), sans-serif;
  font-size: clamp(14px, 1vw, 16px);
  color: var(--red);
  font-weight: 600;
}

/* The bowls and bottles */
.ll-tray {
  position: absolute;
  z-index: 2;
  left: 0;
  top: 0;
  bottom: 0;
  width: calc(var(--stage-x, 50vw) - var(--stage-r, 38vh) * 1.13);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(0px, 0.6vh, 10px);
  transition: transform 0.8s var(--ease);
}
.ll-root[data-phase="intro"] .ll-tray,
.ll-root[data-phase="scrape"] .ll-tray { transform: translateX(-100vw); }
.ll-bowls {
  display: grid;
  grid-template-columns: repeat(2, var(--bowl));
  gap: 0 clamp(0px, 0.4vw, 8px);
}
.ll-bowl {
  position: relative;
  display: block;
  width: var(--bowl);
  height: calc(var(--bowl) * 1.02);
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  transition: transform 0.22s var(--ease);
}
.ll-bowl img {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
  pointer-events: none;
}
.ll-root[data-phase="fill"] .ll-bowl:hover { transform: translateY(-3px) rotate(-1.2deg); }
.ll-bowl[aria-disabled="true"] { cursor: default; }
.ll-tag {
  position: absolute;
  left: 50%;
  bottom: 2%;
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 104%;
  padding: 2px 9px;
  transform: translateX(-50%) rotate(-1.4deg);
  background: var(--paper);
  box-shadow: 1px 2px 4px rgba(40, 30, 12, 0.32);
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(12.5px, 0.92vw, 16px);
  line-height: 1.28;
  white-space: nowrap;
}
.ll-tag b {
  font-weight: 400;
  color: var(--red);
}
.ll-tick {
  position: absolute;
  right: 12%;
  top: 8%;
  width: 34%;
  height: 34%;
  pointer-events: none;
}
.ll-tick path {
  fill: none;
  stroke: #157a43;
  stroke-width: 9;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
  transition: stroke-dashoffset 0.28s ease;
  filter: drop-shadow(1px 1.5px 0 rgba(255, 252, 240, 0.9));
}
.ll-bowl[aria-pressed="true"] .ll-tick path { stroke-dashoffset: 0; }
.ll-bottles {
  display: flex;
  justify-content: center;
  gap: 0;
  margin-top: clamp(0px, 0.6vh, 10px);
}
.ll-bottle {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: calc(var(--bowl) * 0.7);
}
.ll-bottle-pick {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: transform 0.22s var(--ease), opacity 0.22s ease;
}
.ll-bottle-pick img {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
  pointer-events: none;
}
.ll-root[data-phase="fill"] .ll-bottle-pick:hover { transform: translateY(-3px); }
.ll-bottle-pick[aria-pressed="true"] { opacity: 0.16; }
.ll-bottle-pick[aria-disabled="true"] { cursor: default; }
.ll-bottle-name {
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(12.5px, 0.86vw, 15px);
  line-height: 1.25;
  text-align: center;
  background: var(--paper);
  padding: 1px 7px;
  box-shadow: 1px 2px 3px rgba(40, 30, 12, 0.28);
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ll-bottle .ll-link {
  min-height: 30px;
  padding: 2px 4px;
  font-size: clamp(13px, 0.86vw, 14.5px);
  color: var(--ink);
  background: rgba(248, 242, 228, 0.86);
  margin-top: 3px;
  text-decoration-color: var(--red);
}
.ll-root:not([data-phase="fill"]) .ll-bottle .ll-link { visibility: hidden; }

/* The bill */
.ll-billing {
  position: absolute;
  z-index: 6;
  top: 50%;
  left: calc(var(--stage-x, 50vw) + var(--stage-r, 38vh) * 1.13 + (100vw - var(--stage-x, 50vw) - var(--stage-r, 38vh) * 1.13 - var(--bill-w)) / 2);
  width: var(--bill-w);
  transform: translateY(-50%) rotate(1.3deg);
  transition: transform 0.85s var(--ease), left 0.9s var(--ease);
}
.ll-root[data-phase="intro"] .ll-billing,
.ll-root[data-phase="scrape"] .ll-billing { transform: translate(100vw, -50%) rotate(8deg); }
.ll-root[data-phase="done"] .ll-billing {
  top: calc(50% - 40px);
  left: calc(58vw + (42vw - var(--bill-w)) / 2);
  transform: translateY(-50%) rotate(-1.2deg) scale(var(--bill-big));
}
.ll-bill {
  position: relative;
  padding: 24px clamp(14px, 1.4vw, 24px) 14px;
  background:
    repeating-linear-gradient(0deg, transparent 0 25px, rgba(180, 60, 60, 0.13) 25px 26px),
    #f8ded6;
  box-shadow: 9px 14px 24px rgba(30, 22, 10, 0.32), 2px 3px 5px rgba(30, 22, 10, 0.2);
  color: var(--red);
}
.ll-bill-holes {
  position: absolute;
  top: 8px;
  left: 0;
  right: 0;
  display: flex;
  justify-content: center;
  gap: 40px;
}
.ll-bill-holes span {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: rgba(70, 60, 50, 0.5);
  box-shadow: inset 1px 1px 1px rgba(0, 0, 0, 0.4);
}
.ll-bill-head { text-align: center; }
.ll-bill-head h2 {
  margin: 0;
  font-family: var(--font-laleng-display), serif;
  font-weight: 400;
  font-size: clamp(21px, 1.7vw, 29px);
  line-height: 1.3;
}
.ll-bill-head p {
  margin: 0;
  font-size: clamp(13px, 0.86vw, 14.5px);
  font-weight: 600;
}
.ll-bill-meta {
  display: flex;
  justify-content: space-between;
  margin: 8px 0 6px;
  font-size: clamp(13px, 0.82vw, 14px);
}
.ll-bill-meta div { display: flex; gap: 5px; align-items: baseline; }
.ll-bill-meta dt { font-weight: 600; }
.ll-bill-meta dd {
  margin: 0;
  color: var(--ballpoint);
  font-family: var(--font-laleng-hand), cursive;
  font-size: 1.14em;
}
.ll-bill-columns {
  display: flex;
  justify-content: space-between;
  padding: 3px 0;
  border-top: 1.5px solid var(--red);
  border-bottom: 1.5px solid var(--red);
  font-size: clamp(13px, 0.82vw, 14px);
  font-weight: 600;
}
.ll-bill-rows {
  list-style: none;
  margin: 0;
  padding: 3px 0 2px;
  min-height: 4.6em;
  color: var(--ballpoint);
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(15.5px, 1.1vw, 19px);
  line-height: 1.5;
}
.ll-bill-rows li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  animation: ll-write 0.34s ease-out both;
}
@keyframes ll-write {
  from { clip-path: inset(0 100% 0 0); }
  to { clip-path: inset(0 0 0 0); }
}
.ll-bill-off { color: #1b6b3d; }
.ll-bill-total {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  position: relative;
  padding: 3px 0 2px;
  border-top: 1.5px solid var(--red);
  font-weight: 600;
  font-size: clamp(14px, 0.95vw, 16px);
}
.ll-bill-sum {
  color: var(--ballpoint);
  font-family: var(--font-laleng-hand), cursive;
  font-weight: 400;
  font-size: clamp(24px, 1.9vw, 32px);
  line-height: 1.1;
}
.ll-bill-notes {
  position: relative;
  margin-top: 4px;
  padding-top: 5px;
  border-top: 1px dashed rgba(168, 31, 25, 0.5);
  color: var(--ballpoint);
  font-family: var(--font-laleng-hand), cursive;
  font-size: clamp(14px, 0.98vw, 16.5px);
  line-height: 1.48;
}
.ll-bill-notes p {
  margin: 0;
  animation: ll-write 0.45s ease-out both;
}
.ll-bill-notes p:nth-child(2) { animation-delay: 0.45s; }
.ll-bill-notes p:nth-child(3) { animation-delay: 0.9s; }
.ll-stamp {
  position: absolute;
  left: 21%;
  top: 2px;
  padding: 2px 10px;
  border: 3px solid rgba(168, 31, 25, 0.82);
  border-radius: 8px;
  color: rgba(168, 31, 25, 0.82);
  font-family: var(--font-laleng-display), serif;
  font-size: clamp(15px, 1.15vw, 19px);
  font-weight: 400;
  line-height: 1.25;
  transform: rotate(-7deg);
  animation: ll-stamp 0.26s 1.3s cubic-bezier(0.3, 1.3, 0.5, 1) both;
  mix-blend-mode: multiply;
}
@keyframes ll-stamp {
  from { opacity: 0; transform: rotate(-2deg) scale(2.1); }
  to { opacity: 1; transform: rotate(-7deg) scale(1); }
}
.ll-bill-foot {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.35;
  text-align: center;
  color: #7c2a22;
}
.ll-bill-pill, .ll-bill-close, .ll-spin-hint { display: none; }
.ll-again {
  position: absolute;
  top: calc(100% + 14px);
  left: 50%;
  white-space: nowrap;
  transform: translateX(-50%) rotate(1.2deg);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease;
}
/* It waits for the stamp on the way in, and leaves at once with the cone. */
.ll-root[data-phase="done"] .ll-again {
  opacity: 1;
  pointer-events: auto;
  transition: opacity 0.5s ease 1.4s;
}
.ll-sound {
  position: absolute;
  z-index: 8;
  top: 12px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 40px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: rgba(248, 242, 228, 0.94);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  box-shadow: 2px 3px 7px rgba(40, 30, 12, 0.28);
}
.ll-fallback {
  display: none;
  position: absolute;
  z-index: 10;
  left: 50%;
  bottom: 86px;
  transform: translateX(-50%);
  width: min(92vw, 520px);
  padding: 14px 18px;
  background: var(--paper);
  text-align: center;
  font-size: 15px;
  line-height: 1.6;
}
.ll-root[data-webgl="missing"] .ll-fallback { display: block; }

@media (max-height: 800px) {
  .ll-root { --bill-big: 0.96; }
}
@media (max-height: 680px) {
  .ll-root { --bill-big: 0.82; }
}
@media (pointer: coarse) {
  /* Blending the sun over a live canvas is the priciest thing on the page, so a phone only lights the counter. */
  .ll-sun { z-index: 0; }
}

@media (max-width: 699px), (max-aspect-ratio: 23/20) {
  .ll-root {
    --bowl: min(30vw, 15.5vh);
    --bill-w: min(92vw, 400px);
  }
  .ll-card {
    left: 14px;
    right: 14px;
    top: auto;
    bottom: 76px;
    max-width: none;
    padding: 20px 20px 16px;
    transform: rotate(-0.5deg);
  }
  .ll-card h1 { font-size: clamp(25px, 7.4vw, 44px); }
  .ll-lede { margin: 8px 0 12px; font-size: 15.5px; line-height: 1.55; }
  .ll-root:not([data-phase="intro"]) .ll-card { transform: translateY(130%); }
  .ll-prompt {
    top: calc(var(--stage-y, 25vh) + var(--stage-r, 20vh) * 1.13);
    flex-wrap: wrap;
    justify-content: center;
    text-align: center;
    padding: 4px 12px;
    font-size: 15.5px;
  }
  .ll-root[data-phase="intro"] .ll-prompt { transform: translate(-50%, 40%); }
  .ll-prompt .ll-link { min-height: 28px; padding: 2px; font-size: 14px; }
  .ll-tray {
    top: calc(var(--stage-y, 25vh) + var(--stage-r, 20vh) * 1.13 + 64px);
    bottom: 70px;
    width: 100%;
    justify-content: flex-start;
    gap: 2px;
    overflow: hidden;
  }
  .ll-root[data-phase="intro"] .ll-tray,
  .ll-root[data-phase="scrape"] .ll-tray { transform: translateY(120%); }
  .ll-bowls {
    grid-template-columns: repeat(3, var(--bowl));
    gap: 0 1vw;
  }
  .ll-bowl { height: calc(var(--bowl) * 0.96); }
  .ll-tag { font-size: 12.5px; padding: 1px 6px; }
  .ll-bottles { margin-top: 0; }
  .ll-bottle { width: calc(var(--bowl) * 0.72); flex-direction: row; flex-wrap: wrap; justify-content: center; }
  .ll-bottle-name { display: none; }
  .ll-bottle .ll-link { display: none; }
  .ll-billing {
    top: auto;
    bottom: 70px;
    left: 8px;
    width: auto;
    transform: none;
    z-index: 7;
  }
  .ll-root[data-phase="intro"] .ll-billing,
  .ll-root[data-phase="scrape"] .ll-billing { transform: translateY(calc(100% + 70px)); }
  .ll-root[data-phase="done"] .ll-billing {
    top: auto;
    left: 50%;
    width: min(100vw - 16px, 460px);
    transform: translateX(-50%);
  }
  .ll-root[data-phase="done"] .ll-prompt { display: none; }
  .ll-bill-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    padding: 0 14px;
    border: 0;
    background: #f8ded6;
    color: var(--red);
    font: inherit;
    font-weight: 600;
    font-size: 14px;
    box-shadow: 2px 3px 7px rgba(40, 30, 12, 0.3);
    cursor: pointer;
  }
  .ll-bill-pill b {
    color: var(--ballpoint);
    font-family: var(--font-laleng-hand), cursive;
    font-weight: 400;
    font-size: 20px;
  }
  .ll-billing[data-open="false"] .ll-bill { display: none; }
  .ll-billing[data-open="true"] .ll-bill-pill { display: none; }
  .ll-billing[data-open="true"] .ll-bill {
    width: min(100vw - 16px, 460px);
    max-height: calc(100dvh - 90px);
    overflow-y: auto;
    padding: 10px 14px;
    animation: ll-bill-rise 0.6s var(--ease) both;
  }
  /* The cone needs the screen more than the pad's printing does, so a phone keeps what was written on it. */
  .ll-bill-holes, .ll-bill-head p, .ll-bill-meta, .ll-bill-columns, .ll-bill-foot { display: none; }
  .ll-bill-head h2 { font-size: 21px; margin-bottom: 4px; }
  .ll-bill-rows {
    min-height: 0;
    columns: 2;
    column-gap: 20px;
    border-top: 1.5px solid var(--red);
    font-size: 15px;
    line-height: 1.4;
  }
  .ll-bill-rows li { break-inside: avoid; }
  .ll-bill-notes { font-size: 14.5px; line-height: 1.42; }
  .ll-billing[data-open="true"] .ll-bill-close {
    display: block;
    position: absolute;
    top: 4px;
    right: 8px;
    z-index: 1;
    min-height: 34px;
    color: var(--red);
    font-size: 14px;
  }
  .ll-root[data-phase="done"] .ll-bill-close { display: none !important; }
  .ll-again {
    top: auto;
    bottom: calc(100% + 8px);
    left: auto;
    right: 0;
    transform: none;
  }
  .ll-root[data-phase="done"] .ll-again .ll-cta { min-height: 44px; padding: 6px 18px; font-size: 15px; }
  .ll-root[data-phase="done"] .ll-spin-hint {
    display: block;
    position: absolute;
    bottom: calc(100% + 14px);
    left: 2px;
    margin: 0;
    color: var(--paper);
    font-family: var(--font-laleng-hand), cursive;
    font-size: 15px;
    line-height: 1.3;
    text-shadow: 0 1px 3px rgba(20, 12, 6, 0.7);
  }
  .ll-sound { top: auto; bottom: 70px; right: 8px; min-height: 40px; padding: 0 11px; }
  .ll-root[data-phase="done"] .ll-sound { display: none; }
  .ll-sound span { display: none; }
}
@keyframes ll-bill-rise {
  from { transform: translateY(40%); opacity: 0; }
  to { transform: none; opacity: 1; }
}

/* A griddle that fits under a landscape phone is too small to rake, so ask for the phone to be turned. */
.ll-turn { display: none; }
@media (orientation: landscape) and (max-height: 480px) {
  .ll-turn {
    display: grid;
    place-content: center;
    position: absolute;
    inset: 0;
    z-index: 30;
    margin: 0;
    padding: 24px;
    background: rgba(34, 24, 14, 0.86);
    color: var(--paper);
    font-family: var(--font-laleng-hand), cursive;
    font-size: 20px;
    text-align: center;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ll-root *, .ll-root *::before, .ll-root *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-delay: 0s !important;
  }
}
`;

/**
 * Laleng: a crepe stall where the visitor does the cooking.
 *
 * Built from a reel Film sent of an order-your-pizza page, whose whole point is
 * that building the order is the fun. The griddle here takes that further: the
 * batter is a simulated film that goes where it is raked, the crepe that comes out
 * is the one the visitor made, and the bill reports how round it was. The name is
 * the Thai idiom for a talker, "ละเลงขนมเบื้องด้วยปาก": spreading a pancake with your
 * mouth. Everything has a "let the shop do it", which is also the keyboard's path.
 */
export function LalengDemo() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<LalengEngine | null>(null);
  const phaseRef = useRef<Phase>("intro");
  const dragRef = useRef<{ id: ToppingId; pointerId: number; startX: number; startY: number; carrying: boolean } | null>(null);
  /** the finger or mouse that owns the griddle's gesture, so a second finger cannot steer or end it */
  const griddlePointerRef = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>("intro");
  const [order, setOrder] = useState<OrderReport>(EMPTY_ORDER);
  const [held, setHeld] = useState<SauceId | null>(null);
  const [audible, setAudible] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const dateText = useSyncExternalStore(neverChanges, todayInThai, noDateOnServer);
  const [slip, setSlip] = useState(1);
  const [ready, setReady] = useState(false);

  const placeStage = useCallback((animate: boolean) => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!canvas || !engine) return;
    const stage = computeStage(window.innerWidth, window.innerHeight, phaseRef.current, window.matchMedia(NARROW).matches);
    engine.setStage(stage, animate);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;

    // The griddle's picture is laid out from these before any script has run.
    const initial = computeStage(window.innerWidth, window.innerHeight, "intro", window.matchMedia(NARROW).matches);
    root.style.setProperty("--stage-x", `${initial.centerX}px`);
    root.style.setProperty("--stage-y", `${initial.centerY}px`);
    root.style.setProperty("--stage-r", `${initial.radius}px`);

    let disposed = false;
    let engine: LalengEngine | null = null;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const display = getComputedStyle(root).getPropertyValue("--font-laleng-display").trim();

    const onResize = () => {
      engine?.resize();
      placeStage(false);
    };

    void import("./engine").then(async ({ createLaleng }) => {
      if (disposed) return;
      engine = createLaleng(canvas, {
        root,
        reducedMotion: motion.matches,
        displayFont: display,
        onPhase: (next) => {
          phaseRef.current = next;
          setPhase(next);
          if (next === "pour") placeStage(true);
          if (next === "done") setBillOpen(true);
          if (next === "pour") setBillOpen(false);
        },
        onOrder: setOrder,
        onHeld: setHeld,
      });
      if (!engine) {
        root.dataset.webgl = "missing";
        return;
      }
      engineRef.current = engine;
      window.__laleng = engine;
      engine.setStage(initial, false);
      window.addEventListener("resize", onResize);
      try {
        await engine.load();
        if (!disposed) setReady(true);
      } catch (error) {
        console.error(error);
        root.dataset.webgl = "missing";
      }
    });

    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
      engine?.dispose();
      engineRef.current = null;
      delete window.__laleng;
    };
  }, [placeStage]);

  const begin = useCallback(async (shopRuns: boolean) => {
    const engine = engineRef.current;
    if (!engine) return;
    // Audio can only start from a gesture, and this is the first one.
    const running = await engine.sound.enable();
    setAudible(running);
    if (shopRuns) engine.playAll();
    else engine.start();
    phaseRef.current = engine.phase;
    placeStage(true);
  }, [placeStage]);

  const toggleSound = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (audible) {
      engine.sound.disable();
      setAudible(false);
    } else {
      setAudible(await engine.sound.enable());
    }
  }, [audible]);

  const again = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setOrder(EMPTY_ORDER);
    setSlip((current) => current + 1);
    engine.restart();
  }, []);

  // The griddle itself: every step's gesture lands here and the engine decides what it means. The
  // engine follows one pointer, so the first one down owns the gesture until it lifts.
  const griddleHandlers = useMemo(() => {
    const isOther = (event: ReactPointerEvent) => griddlePointerRef.current !== null && griddlePointerRef.current !== event.pointerId;
    const release = (event: ReactPointerEvent) => {
      if (griddlePointerRef.current !== event.pointerId) return;
      griddlePointerRef.current = null;
      engineRef.current?.pointerUp();
    };
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (griddlePointerRef.current !== null) return;
        griddlePointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        engineRef.current?.pointerDown(event.clientX, event.clientY);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
        // With nothing pressed, a hovering mouse still carries the tool about.
        if (isOther(event) || (griddlePointerRef.current === null && !event.isPrimary)) return;
        engineRef.current?.pointerMove(event.clientX, event.clientY);
      },
      onPointerUp: release,
      onPointerCancel: release,
      // Capture can go without an up, when the browser takes the pointer back; the gesture ends with it.
      onLostPointerCapture: release,
      onPointerEnter: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!isOther(event)) engineRef.current?.pointerEnter();
      },
      onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!isOther(event)) engineRef.current?.pointerLeave();
      },
    };
  }, []);

  const bowlDown = (id: ToppingId) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (phaseRef.current !== "fill" || dragRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, carrying: false };
  };

  const bowlMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const engine = engineRef.current;
    if (!drag || !engine || drag.pointerId !== event.pointerId) return;
    if (!drag.carrying && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 10) {
      drag.carrying = true;
      engine.beginCarry(drag.id, drag.startX, drag.startY);
    }
    if (drag.carrying) engine.moveCarry(event.clientX, event.clientY);
  };

  const bowlUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const engine = engineRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!engine) return;
    if (drag.carrying) {
      engine.endCarry(event.clientX, event.clientY);
    } else {
      const rect = event.currentTarget.getBoundingClientRect();
      engine.toggleTopping(drag.id, rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
  };

  // A cancelled press chose nothing: the bowl stays as it was, and a handful in the air goes back.
  const bowlCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.carrying) engineRef.current?.cancelCarry();
  };

  const bowlKey = (id: ToppingId) => (event: React.MouseEvent<HTMLButtonElement>) => {
    // A pointer's click has been handled on pointer up; detail 0 is the keyboard.
    if (event.detail !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    engineRef.current?.toggleTopping(id, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };

  const prompt = PROMPTS[phase];
  const filling = phase === "fill";
  const toolInHand =
    phase === "pour" || phase === "spread" || phase === "flip" || phase === "fold" || (phase === "fill" && held !== null);

  return (
    <div
      ref={rootRef}
      className="ll-root"
      data-phase={phase}
      data-tool={toolInHand ? "on" : "off"}
      onDragStart={refuseNativeDrag}
    >
      <style>{LALENG_CSS}</style>
      <div className="ll-vignette" />
      {/* eslint-disable-next-line @next/next/no-img-element -- laid out by the engine's own numbers, in step with the canvas */}
      <img
        className="ll-griddle"
        src={`${ASSETS}/griddle.webp`}
        srcSet={`${ASSETS}/griddle-small.webp 1100w, ${ASSETS}/griddle.webp 1960w`}
        sizes="(max-width: 699px) 125vw, 105vh"
        alt=""
        draggable={false}
      />

      <div className="ll-tray">
        <div className="ll-bowls">
          {TOPPINGS.map((topping) => {
            const chosen = order.toppings.includes(topping.id);
            return (
              <button
                key={topping.id}
                type="button"
                className="ll-bowl"
                data-bowl={topping.id}
                aria-pressed={chosen}
                aria-disabled={!filling}
                aria-label={`${topping.name} ${topping.price} บาท`}
                onPointerDown={bowlDown(topping.id)}
                onPointerMove={bowlMove}
                onPointerUp={bowlUp}
                onPointerCancel={bowlCancel}
                onClick={bowlKey(topping.id)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- a fixed-size sprite, already the size it is shown at */}
                <img src={`${ASSETS}/bowl-${topping.id}.webp`} alt="" draggable={false} />
                <span className="ll-tag">
                  {topping.name} <b>{topping.price}</b>
                </span>
                <svg className="ll-tick" viewBox="0 0 100 100" aria-hidden="true">
                  <path d="M14 56 L40 82 L88 18" pathLength={100} />
                </svg>
              </button>
            );
          })}
        </div>
        <div className="ll-bottles">
          {SAUCES.map((sauce) => (
            <div key={sauce.id} className="ll-bottle">
              <button
                type="button"
                className="ll-bottle-pick"
                aria-pressed={held === sauce.id}
                aria-disabled={!filling}
                aria-label={`หยิบขวด${sauce.name} ${sauce.price} บาท`}
                onClick={(event) => {
                  const engine = engineRef.current;
                  if (!engine) return;
                  // From the keyboard there is nothing to draw with, so the shop drizzles it instead.
                  if (event.detail === 0) engine.drizzleFor(sauce.id);
                  else engine.pickBottle(sauce.id);
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- a fixed-size sprite, already the size it is shown at */}
                <img src={`${ASSETS}/bottle-${sauce.id}.webp`} alt="" draggable={false} />
              </button>
              <span className="ll-bottle-name">{sauce.name}</span>
              <button type="button" className="ll-link" tabIndex={filling ? 0 : -1} onClick={() => engineRef.current?.drizzleFor(sauce.id)}>
                ราดให้
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="ll-dim" />
      <canvas ref={canvasRef} className="ll-canvas" role="img" aria-label="กระทะเครป แป้งบนกระทะเปลี่ยนไปตามที่ลาก" />
      <div className="ll-hit" {...griddleHandlers} />

      <section className="ll-card">
        <p className="ll-kicker">ร้านเครปสมมติ เปิดหน้าจอขาย</p>
        <h1>
          <span>ละเลงด้วยปากน่ะง่าย</span>
          <span>ลองด้วยมือดูบ้าง</span>
        </h1>
        <p className="ll-lede">กระทะร้อนแล้ว แป้งอยู่ในกระบวย ส่วนจะกลมหรือเป็นแผนที่ประเทศไทย เดี๋ยวบิลฟ้องเอง</p>
        <div className="ll-actions">
          <button type="button" className="ll-cta" disabled={!ready} onClick={() => void begin(false)}>
            หยิบกระบวย
          </button>
          <button type="button" className="ll-link" disabled={!ready} onClick={() => void begin(true)}>
            ให้ร้านทำให้ดู
          </button>
        </div>
      </section>

      <div className="ll-prompt" aria-live="polite">
        <span>{prompt.say}</span>
        {prompt.skip ? (
          <button type="button" className="ll-link" onClick={() => engineRef.current?.skip()}>
            {prompt.skip}
          </button>
        ) : null}
      </div>

      <div className="ll-billing" data-open={billOpen}>
        <button type="button" className="ll-bill-pill" onClick={() => setBillOpen(true)} aria-label={`ดูบิล รวม ${orderTotal(order)} บาท`}>
          บิล <b>{orderTotal(order)}</b>
        </button>
        <button type="button" className="ll-link ll-bill-close" onClick={() => setBillOpen(false)}>
          ปิดบิล
        </button>
        <Bill order={order} finished={phase === "done"} dateText={dateText} slip={slip} />
        <p className="ll-spin-hint">{PROMPTS.done.say}</p>
        <div className="ll-again">
          <button type="button" className="ll-cta" tabIndex={phase === "done" ? 0 : -1} onClick={again}>
            ละเลงอีกแผ่น
          </button>
        </div>
      </div>

      {phase !== "intro" ? (
        <button type="button" className="ll-sound" onClick={() => void toggleSound()} aria-pressed={audible} aria-label={audible ? "ปิดเสียง" : "เปิดเสียง"}>
          {audible ? <Volume2 size={17} aria-hidden="true" /> : <VolumeX size={17} aria-hidden="true" />}
          <span>{audible ? "เสียงเปิด" : "เสียงปิด"}</span>
        </button>
      ) : null}

      {/* eslint-disable-next-line @next/next/no-img-element -- a plate multiplied over everything, not a picture of anything */}
      <img className="ll-sun" src={`${ASSETS}/sunlight.webp`} alt="" draggable={false} />

      <p className="ll-turn">จอแนวนอนวางกระทะไม่พอ หมุนมือถือตั้งขึ้นก่อนนะ</p>

      <p className="ll-fallback">เบราว์เซอร์นี้เปิด WebGL2 ไม่ได้ กระทะเลยยังไม่ติดไฟ ลองเปิดใน Chrome, Edge, Firefox หรือ Safari รุ่นใหม่ดู</p>
    </div>
  );
}
