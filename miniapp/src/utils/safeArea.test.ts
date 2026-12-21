import { describe, expect, it } from "vitest";
import { FULLSCREEN_CONTROLS_FALLBACK, safeTop } from "./safeArea";

describe("safeTop", () => {
  it("adds Telegram's content inset (its Close / menu buttons) to the device inset", () => {
    expect(safeTop({ device: 59, content: 46, fullscreen: true })).toBe(105);
  });
  it("fullscreen without a reported content inset falls back so the buttons never cover the header", () => {
    expect(safeTop({ device: 59, content: 0, fullscreen: true })).toBe(59 + FULLSCREEN_CONTROLS_FALLBACK);
    expect(FULLSCREEN_CONTROLS_FALLBACK).toBe(48);
  });
  it("regular (non-fullscreen) mode: Telegram draws its own header, nothing extra", () => {
    expect(safeTop({ device: 0, content: 0, fullscreen: false })).toBe(0);
  });
});
