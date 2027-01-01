import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

// The real APIs are side-effect free fakes; the only thing under test is that
// TitleBar forwards the right window call from the right region.
const win = {
  startDragging: vi.fn(),
  startResizeDragging: vi.fn(),
  toggleMaximize: vi.fn(),
  minimize: vi.fn(),
  close: vi.fn(),
  isMaximized: vi.fn(() => Promise.resolve(false)),
  onResized: vi.fn(() => Promise.resolve(() => {})),
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => win,
}));
vi.mock("../../../src/lib/api.js", () => ({ isTauri: true }));
vi.mock("../../../src/lib/windowState.js", () => ({
  flushWindowState: vi.fn(() => Promise.resolve()),
}));

import TitleBar from "../../../src/components/TitleBar.svelte";

beforeEach(() => {
  cleanup();
  Object.values(win).forEach((fn) => fn.mockClear());
});

describe("TitleBar drags and resizes from the window API", () => {
  it("drags the window when pressing empty title-bar space (not a control)", async () => {
    const { container } = render(TitleBar, {
      props: { updaterBusy: false },
    });
    const bar = container.querySelector(".titlebar");
    // press on the brand (not a button) -> should start dragging
    await fireEvent.mouseDown(bar.querySelector(".brand"));
    expect(win.startDragging).toHaveBeenCalledOnce();
    expect(win.startResizeDragging).not.toHaveBeenCalled();
  });

  it("does NOT drag when pressing a window control button", async () => {
    const { container } = render(TitleBar, {
      props: { updaterBusy: false },
    });
    const closeBtn = container.querySelector('[data-testid="win-close"]');
    await fireEvent.mouseDown(closeBtn);
    expect(win.startDragging).not.toHaveBeenCalled();
  });

  it("double-clicking empty title-bar space toggles maximize", async () => {
    const { container } = render(TitleBar, {
      props: { updaterBusy: false },
    });
    const bar = container.querySelector(".titlebar");
    await fireEvent.dblClick(bar.querySelector(".brand"));
    expect(win.toggleMaximize).toHaveBeenCalledOnce();
  });

  it("does NOT toggle maximize when double-clicking a control", async () => {
    const { container } = render(TitleBar, {
      props: { updaterBusy: false },
    });
    const maxBtn = container.querySelector('[data-testid="win-maximize"]');
    await fireEvent.dblClick(maxBtn);
    expect(win.toggleMaximize).not.toHaveBeenCalled();
  });
});

// Static guard for the layering contract. A frameless window has no native drag
// handle: an overlay covering the top strip silently freezes the window. Checking
// the source catches the next dialog added with `inset: 0`, which a click-through
// test on today's pages would miss.
describe("window chrome layering", () => {
  const root = resolve(process.cwd(), "src");
  const src = (p) => readFileSync(join(root, ...p.split("/")), "utf8");
  const overlays = [
    "App.svelte",
    ...readdirSync(join(root, "components"))
      .filter((f) => f.endsWith(".svelte"))
      .map((f) => `components/${f}`),
  ]
    .map((p) => ({ p, css: src(p) }))
    .filter(({ css }) => /\.mask\s*\{/.test(css));

  it("declares the title bar height and chrome layer once", () => {
    const css = src("styles/global.css");
    expect(css).toMatch(/--titlebar-h:\s*32px/);
    expect(css).toMatch(/--z-chrome:\s*1000/);
  });

  it("pins the title bar above every dialog", () => {
    expect(src("components/TitleBar.svelte")).toMatch(/z-index:\s*var\(--z-chrome/);
  });

  it("keeps every full-screen overlay below the title bar", () => {
    expect(overlays.length).toBeGreaterThanOrEqual(8);
    for (const { p, css } of overlays) {
      expect(css, p).toMatch(/top:\s*var\(--titlebar-h/);
      expect(css, p).not.toMatch(/inset:\s*0\s*;/);
      for (const m of css.matchAll(/z-index:\s*(\d+)/g)) {
        expect(Number(m[1]), p).toBeLessThan(1000);
      }
    }
  });

  it("sizes the editor against the content layer, not the viewport", () => {
    const css = src("components/TaskEditor.svelte");
    expect(css).toMatch(/height:\s*100%/);
    expect(css).not.toMatch(/height:\s*100vh/);
  });

  it("starts the history drawer below the title bar", () => {
    expect(src("components/HistoryDrawer.svelte")).toMatch(
      /\.drawer\s*\{[^}]*top:\s*var\(--titlebar-h/s
    );
  });
});
