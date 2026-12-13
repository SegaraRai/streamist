import { describe, expect, it } from "vite-plus/test";

import {
  clampDrawerProgress,
  drawerGesture,
  drawerProgressFromDrag,
  drawerSettleDuration,
  drawerShouldClaimDirection,
  isNativeGestureEdge,
  shouldOpenDrawer,
} from "./drawer-gesture";
import { clampPanelSize, readPanelSize, writePanelSize } from "./panel-size";

describe("drawer gesture", () => {
  it("clamps interactive progress", () => {
    expect(clampDrawerProgress(-0.2)).toBe(0);
    expect(clampDrawerProgress(0.45)).toBe(0.45);
    expect(clampDrawerProgress(1.2)).toBe(1);
    expect(drawerProgressFromDrag(0, 96, 240)).toBe(0.4);
    expect(drawerProgressFromDrag(1, -60, 240)).toBe(0.75);
  });

  it("settles from position unless a deliberate fling overrides it", () => {
    expect(shouldOpenDrawer(false, 72, 0)).toBe(true);
    expect(shouldOpenDrawer(false, 71, 0)).toBe(false);
    expect(shouldOpenDrawer(false, 24, 0.35)).toBe(true);
    expect(shouldOpenDrawer(true, -72, 0)).toBe(false);
    expect(shouldOpenDrawer(true, -71, 0)).toBe(true);
    expect(shouldOpenDrawer(true, -24, -0.35)).toBe(false);
    expect(drawerSettleDuration(0.9, true, 0, 240)).toBe(90);
    expect(drawerSettleDuration(0.5, true, 0, 240)).toBe(156);
    expect(drawerSettleDuration(0.2, true, 0.1, 240)).toBe(260);
  });

  it("uses the same settle distance regardless of drawer width", () => {
    for (const width of [240, 288, 384, 480]) {
      expect(shouldOpenDrawer(false, 72, 0)).toBe(true);
      expect(drawerProgressFromDrag(0, 72, width)).toBeCloseTo(72 / width);
    }
  });

  it("only claims directions that can move the drawer", () => {
    expect(drawerShouldClaimDirection(false, 12)).toBe(true);
    expect(drawerShouldClaimDirection(false, -12)).toBe(false);
    expect(drawerShouldClaimDirection(true, -12)).toBe(true);
    expect(drawerShouldClaimDirection(true, 12)).toBe(false);
  });

  it("reserves both viewport edges for native browser gestures", () => {
    expect(isNativeGestureEdge(0, 390, 24)).toBe(true);
    expect(isNativeGestureEdge(24, 390, 24)).toBe(true);
    expect(isNativeGestureEdge(195, 390, 24)).toBe(false);
    expect(isNativeGestureEdge(366, 390, 24)).toBe(true);
    expect(isNativeGestureEdge(390, 390, 24)).toBe(true);
  });

  it("reports finger-following progress before settling", () => {
    const listeners = new Map<string, (event: TouchEvent) => void>();
    const node = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.set(type, listener as (event: TouchEvent) => void),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as HTMLElement;
    const progress: Array<[number, boolean]> = [];
    let settled: boolean | null = null;
    drawerGesture(node, {
      enabled: true,
      open: false,
      edgeSize: Number.POSITIVE_INFINITY,
      getSize: () => 240,
      onProgress: (value, dragging) => progress.push([value, dragging]),
      onSettle: (open) => (settled = open),
    });
    const touch = (clientX: number, clientY: number) => ({ identifier: 7, clientX, clientY });
    let prevented = false;
    listeners.get("touchstart")?.({
      touches: [touch(100, 100)],
      timeStamp: 0,
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      touches: [touch(220, 102)],
      timeStamp: 120,
      preventDefault: () => (prevented = true),
    } as unknown as TouchEvent);
    listeners.get("touchend")?.({
      changedTouches: [touch(244, 102)],
      timeStamp: 160,
    } as unknown as TouchEvent);

    expect(prevented).toBe(true);
    expect(progress[0]).toEqual([0.5, true]);
    expect(progress.at(-1)).toEqual([1, false]);
    expect(settled).toBe(true);
  });

  it("tracks a right drawer from a swipe started away from the edge", () => {
    const listeners = new Map<string, (event: TouchEvent) => void>();
    const node = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.set(type, listener as (event: TouchEvent) => void),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as HTMLElement;
    const progress: Array<[number, boolean]> = [];
    let settled: boolean | null = null;
    let started = false;
    drawerGesture(node, {
      enabled: true,
      open: false,
      side: "right",
      edgeSize: Number.POSITIVE_INFINITY,
      getSize: () => 320,
      onStart: () => (started = true),
      onProgress: (value, dragging) => progress.push([value, dragging]),
      onSettle: (open) => (settled = open),
    });
    const touch = (clientX: number, clientY: number) => ({ identifier: 9, clientX, clientY });
    listeners.get("touchstart")?.({
      touches: [touch(260, 80)],
      timeStamp: 0,
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      touches: [touch(100, 82)],
      timeStamp: 160,
      preventDefault: () => undefined,
    } as unknown as TouchEvent);
    listeners.get("touchend")?.({
      changedTouches: [touch(68, 82)],
      timeStamp: 200,
    } as unknown as TouchEvent);

    expect(progress[0]).toEqual([0.5, true]);
    expect(progress.at(-1)).toEqual([1, false]);
    expect(settled).toBe(true);
    expect(started).toBe(true);
  });

  it("hands reserved edges and beyond-open movement back to the browser", () => {
    const listeners = new Map<string, (event: TouchEvent) => void>();
    const node = {
      ownerDocument: { defaultView: { innerWidth: 390 } },
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.set(type, listener as (event: TouchEvent) => void),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as HTMLElement;
    const progress: number[] = [];
    drawerGesture(node, {
      enabled: true,
      open: true,
      nativeEdgeSize: 24,
      getSize: () => 280,
      onProgress: (value) => progress.push(value),
      onSettle: () => undefined,
    });
    const touch = (clientX: number) => ({ identifier: 11, clientX, clientY: 100 });
    let prevented = false;

    listeners.get("touchstart")?.({
      touches: [touch(10)],
      timeStamp: 0,
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      touches: [touch(80)],
      timeStamp: 80,
      preventDefault: () => (prevented = true),
    } as unknown as TouchEvent);
    listeners.get("touchstart")?.({
      touches: [touch(100)],
      timeStamp: 100,
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      touches: [touch(140)],
      timeStamp: 160,
      preventDefault: () => (prevented = true),
    } as unknown as TouchEvent);

    expect(prevented).toBe(false);
    expect(progress).toEqual([]);
  });

  it("keeps recent release velocity when touchend repeats the last position", () => {
    const listeners = new Map<string, (event: TouchEvent) => void>();
    const node = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.set(type, listener as (event: TouchEvent) => void),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as HTMLElement;
    let settled: boolean | null = null;
    drawerGesture(node, {
      enabled: true,
      open: false,
      edgeSize: Number.POSITIVE_INFINITY,
      getSize: () => 384,
      onProgress: () => undefined,
      onSettle: (open) => (settled = open),
    });
    const touch = (clientX: number) => ({ identifier: 12, clientX, clientY: 100 });

    listeners.get("touchstart")?.({
      touches: [touch(100)],
      timeStamp: 0,
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      touches: [touch(140)],
      timeStamp: 100,
      preventDefault: () => undefined,
    } as unknown as TouchEvent);
    listeners.get("touchend")?.({
      changedTouches: [touch(140)],
      timeStamp: 120,
    } as unknown as TouchEvent);

    expect(settled).toBe(true);
  });
});

describe("persisted panel sizes", () => {
  it("parses and clamps stored values", () => {
    expect(readPanelSize("sidebarWidth", 232, 192, 384, { getItem: () => null })).toBe(232);
    expect(
      readPanelSize("sidebarWidth", 232, 192, 384, {
        getItem: () => JSON.stringify({ version: 1, sidebarWidth: 320, playbackSidebarWidth: 400 }),
      }),
    ).toBe(320);
    expect(
      readPanelSize("sidebarWidth", 232, 192, 384, {
        getItem: () => JSON.stringify({ version: 1, sidebarWidth: 900, playbackSidebarWidth: 400 }),
      }),
    ).toBe(384);
    expect(
      readPanelSize("sidebarWidth", 232, 192, 384, {
        getItem: () =>
          JSON.stringify({ version: 1, sidebarWidth: "invalid", playbackSidebarWidth: 400 }),
      }),
    ).toBe(232);
  });

  it("does not read removed individual panel keys", () => {
    expect(
      readPanelSize("sidebarWidth", 232, 192, 384, {
        getItem: (key) => (key === "streamist:sidebar-width" ? "320" : null),
      }),
    ).toBe(232);
  });

  it("clamps values before writing them", () => {
    let stored = "";
    expect(
      writePanelSize("sidebarWidth", 160, 192, 384, {
        getItem: () => null,
        setItem: (_key, value) => (stored = value),
      }),
    ).toBe(192);
    expect(JSON.parse(stored)).toEqual({
      version: 1,
      sidebarWidth: 192,
      playbackSidebarWidth: 400,
    });
    expect(clampPanelSize(248, 192, 384)).toBe(248);
  });
});
