"use client";

import { memo } from "react";

import type { OrderReport } from "./engine";
import { BASE_PRICE, BY_HAND_DISCOUNT, SAUCE_BY_ID, TOPPING_BY_ID } from "./menu";

function roundnessNote(roundness: number): string {
  const percent = Math.round(roundness * 100);
  if (percent >= 95) return `กลม ${percent}% ยังกับใช้วงเวียน`;
  if (percent >= 85) return `กลม ${percent}% แม่ค้าเหลียวมอง`;
  if (percent >= 70) return `กลม ${percent}% รีนิดๆ รสเท่าเดิม`;
  return `กลม ${percent}% ทรงแผนที่ประเทศไทย`;
}

function thicknessNote(thickness: number): string {
  const times = thickness.toFixed(1);
  if (thickness <= 1.25) return `หนา ${times} เท่าของช่าง บางถึงมือ`;
  if (thickness <= 1.8) return `หนา ${times} เท่าของช่าง กินอิ่มดี`;
  return `หนา ${times} เท่าของช่าง เกือบเป็นโรตี`;
}

function cookNote(seconds: number, browning: number): string {
  const whole = Math.round(seconds);
  // The griddle only offers the flip from a light gold, so nobody gets told off for taking the offer.
  if (browning <= 1.15) return `สุก ${whole} วิ เหลืองทองกำลังดี`;
  return `สุก ${whole} วิ เกรียมหอม ใจถึง`;
}

export function orderTotal(order: OrderReport): number {
  let total = BASE_PRICE;
  for (const id of order.toppings) total += TOPPING_BY_ID[id].price;
  for (const id of order.sauces) total += SAUCE_BY_ID[id].price;
  if (order.byHand) total -= BY_HAND_DISCOUNT;
  return total;
}

interface BillProps {
  order: OrderReport;
  finished: boolean;
  dateText: string;
  /** which slip on the pad: the next crepe gets the next one */
  slip: number;
}

/**
 * The carbon pad every Thai market stall keeps by the till: printed in red, filled
 * in by hand in blue ballpoint. It tots up as the crepe is built and, when the
 * crepe is finished, writes down what the griddle measured.
 */
export const Bill = memo(function Bill({ order, finished, dateText, slip }: BillProps) {
  return (
    <section className="ll-bill" aria-label="บิลเงินสด">
      <div className="ll-bill-holes" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <header className="ll-bill-head">
        <h2>บิลเงินสด</h2>
        <p>ร้านละเลง ตลาดหน้าจอ</p>
      </header>
      <dl className="ll-bill-meta">
        <div>
          <dt>เลขที่</dt>
          <dd>{slip}</dd>
        </div>
        <div>
          <dt>วันที่</dt>
          <dd>{dateText}</dd>
        </div>
      </dl>
      <div className="ll-bill-columns" aria-hidden="true">
        <span>รายการ</span>
        <span>บาท</span>
      </div>
      <ul className="ll-bill-rows">
        <li>
          <span>เครปแป้งบาง</span>
          <span>{BASE_PRICE}</span>
        </li>
        {order.toppings.map((id) => (
          <li key={id}>
            <span>{TOPPING_BY_ID[id].name}</span>
            <span>{TOPPING_BY_ID[id].price}</span>
          </li>
        ))}
        {order.sauces.map((id) => (
          <li key={id}>
            <span>ราด{SAUCE_BY_ID[id].name.replace("ซอส", "")}</span>
            <span>{SAUCE_BY_ID[id].price}</span>
          </li>
        ))}
        {order.byHand ? (
          <li className="ll-bill-off">
            <span>ละเลงเอง ลด</span>
            <span>-{BY_HAND_DISCOUNT}</span>
          </li>
        ) : null}
      </ul>
      <div className="ll-bill-total">
        <span>รวม</span>
        <span className="ll-bill-sum" aria-live="polite">
          {orderTotal(order)}
        </span>
        {finished ? (
          <span className="ll-stamp" aria-hidden="true">
            {order.byHand ? "ละเลงเอง" : "ร้านทำให้"}
          </span>
        ) : null}
      </div>
      {finished ? (
        <div className="ll-bill-notes">
          <p>{roundnessNote(order.roundness)}</p>
          <p>{thicknessNote(order.thickness)}</p>
          <p>{cookNote(order.cookSeconds, order.browning)}</p>
        </div>
      ) : null}
      <p className="ll-bill-foot">ร้านสมมติ เดโมนี้ไม่เก็บเงิน</p>
    </section>
  );
});
