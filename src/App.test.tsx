import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

const landingHeading = "仕事品質へ戻す制作OS。";
const dashboardHeading = "しずくの仕事机";
const caseStudyHeading = "Shizuku OS Dashboard";

let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
