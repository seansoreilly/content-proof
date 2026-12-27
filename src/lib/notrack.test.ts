import { afterEach, describe, expect, it, vi } from "vitest";
import { applyNotrack } from "./analytics";

const FLAG = "ga-disable-G-TEST123";

interface Visit {
  search?: string;
  webdriver?: boolean;
  storage?: Map<string, string> | "blocked";
}

function disabledAfter({ search = "", webdriver = false, storage = new Map() }: Visit): boolean {
  const blocked = (): never => {
    throw new Error("storage blocked");
  };
  const localStorage =
    storage === "blocked"
      ? { getItem: blocked, setItem: blocked, removeItem: blocked }
      : {
          getItem: (key: string): string | null => storage.get(key) ?? null,
          setItem: (key: string, value: string): void => void storage.set(key, value),
          removeItem: (key: string): void => void storage.delete(key),
        };
  const win: Record<string, unknown> = {
    location: { search },
    localStorage,
    navigator: { webdriver },
  };
  vi.stubGlobal("window", win);
  applyNotrack("G-TEST123");
  return win[FLAG] === true;
}

describe("applyNotrack", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves a normal visit tracked", () => {
    expect(disabledAfter({})).toBe(false);
  });

  it("stores ?notrack=1 and stays off on later visits", () => {
    const storage = new Map<string, string>();
    expect(disabledAfter({ search: "?notrack=1", storage })).toBe(true);
    expect(storage.get("notrack")).toBe("1");
    expect(disabledAfter({ storage })).toBe(true);
  });

  it("clears the opt-out with ?notrack=0", () => {
    const storage = new Map([["notrack", "1"]]);
    expect(disabledAfter({ search: "?notrack=0", storage })).toBe(false);
    expect(storage.has("notrack")).toBe(false);
  });

  it("ignores automated browsers without storing anything", () => {
    const storage = new Map<string, string>();
    expect(disabledAfter({ webdriver: true, storage })).toBe(true);
    expect(storage.size).toBe(0);
  });

  it("survives blocked storage", () => {
    expect(disabledAfter({ search: "?notrack=1", storage: "blocked" })).toBe(false);
    expect(disabledAfter({ webdriver: true, storage: "blocked" })).toBe(true);
  });
});
