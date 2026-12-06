import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { applyImport } from "./components/DataBridgeCard";
import { migrateToProjectStorage, scopedKey } from "./lib/projectStorage";

const landingHeading = "仕事品質へ戻す制作OS。";
const dashboardHeading = "しずくの仕事机";
const caseStudyHeading = "Shizuku OS Dashboard";

let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("Dashboardの起動時のデータ復旧", () => {
  it.each([
    '{"unexpected":"保存形式が違う"}',
    '[null]',
    '[{"id":"broken-title","title":{"unexpected":"表示できない"}}]',
  ])(
    "制作候補 %s を残したまま、復旧操作に進める",
    (damaged) => {
      localStorage.clear();
      migrateToProjectStorage();
      const key = scopedKey("shizuku.tasks");
      localStorage.setItem(key, damaged);
      window.history.replaceState(null, "", "/#/dashboard");
      try {
        act(() => root.render(<App />));
        expectScreen(dashboardHeading);
        const recovery = Array.from(host.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("データ入出力（JSON）"),
        );
        expect(recovery).toBeDefined();
        act(() => recovery!.click());
        expect(host.querySelector('textarea[aria-label="読み込むJSON"]')).not.toBeNull();
        expect(localStorage.getItem(key)).toBe(damaged);

        const tasks = [{ id: "restored", title: "復元した制作候補", done: false }];
        act(() => { expect(applyImport({ "shizuku.tasks": tasks }, ["shizuku.tasks"]).ok).toBe(true); });
        expect(localStorage.getItem(key)).toBe(JSON.stringify(tasks));
        const original = Object.keys(localStorage).find((name) => name.startsWith("shizuku.recovery."));
        expect(original).toBeDefined();
        expect(JSON.parse(localStorage.getItem(original!)!)).toEqual({ key, raw: damaged });
      } finally {
        localStorage.clear();
      }
    },
  );
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

function expectScreen(heading: string) {
  const headings = host.querySelectorAll("h1");
  expect(headings).toHaveLength(1);
  expect(headings[0].textContent).toContain(heading);
}

describe("Appのハッシュルーティング", () => {
  it.each([
    ["/", landingHeading],
    ["/#/", landingHeading],
    ["/#/dashboard", dashboardHeading],
    ["/#dashboard", dashboardHeading],
    ["/#/case-study", caseStudyHeading],
    ["/#case-study", caseStudyHeading],
    ["/#/unknown", landingHeading],
  ])("%s を直接開くと対応する画面を表示する", (url, heading) => {
    window.history.replaceState(null, "", url);
    act(() => root.render(<App />));

    expectScreen(heading);
  });

  it("表示中にハッシュが変わると画面を切り替える", async () => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    act(() => root.render(<App />));
    expectScreen(landingHeading);

    await act(async () => {
      const hashChanged = new Promise<void>((resolve) => {
        window.addEventListener("hashchange", () => resolve(), { once: true });
      });
      window.location.hash = "/dashboard";
      await hashChanged;
    });

    expectScreen(dashboardHeading);
  });
});
