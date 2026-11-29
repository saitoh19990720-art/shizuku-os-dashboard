import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import DataBridgeCard from "./DataBridgeCard";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => localStorage.clear());

describe("データ入出力のバックアップ案内", () => {
  it("巻き戻し失敗の警告が入力編集と書き出し失敗の後にも残る", () => {
    localStorage.setItem("shizuku.v2.migration", JSON.stringify({ version: 2, projectId: "default" }));
    const tasks = "shizuku.v2.default.tasks";
    localStorage.setItem(tasks, "{broken");
    localStorage.setItem("shizuku.v2.default.nightLogs", "{broken");
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === "shizuku.v2.default.links" || (key === tasks && value === "{broken")) {
        throw new DOMException("Storage unavailable");
      }
      write.call(this, key, value);
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      act(() => root.render(<DataBridgeCard />));
      act(() => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
      const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="読み込むJSON"]')!;
      const edit = (value: string) => act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const click = (label: string) => act(() => {
        Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label))!.click();
      });
      edit('{"shizuku.tasks":[],"shizuku.links":[]}');
      click("読み込む（");
      const warning = host.querySelector('[role="alert"]')?.textContent;
      expect(warning).toContain("元の内容へ戻すことにも失敗");
      edit("{}");
      expect(host.textContent).toContain(warning!);
      click(".json ダウンロード");
      expect(host.textContent).toContain("書き出しできませんでした");
      expect(host.textContent).toContain(warning!);
    } finally {
      vi.restoreAllMocks();
      act(() => root.unmount());
      host.remove();
    }
  });

  it("通常時は書き出せない場合を説明し、書き出し失敗時は補足を隠す", () => {
    localStorage.setItem("shizuku.v2.migration", JSON.stringify({ version: 2, projectId: "default" }));
    localStorage.setItem("shizuku.v2.default.tasks", "{broken");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      act(() => root.render(<DataBridgeCard />));
      act(() => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
      expect(host.textContent).toContain("保存データが壊れている場合は書き出せません");
      const download = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes(".json ダウンロード"));
      expect(download).toBeDefined();
      act(() => download!.click());
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("書き出しできませんでした");
      expect(host.textContent).not.toContain("バックアップは「.json ダウンロード」で作成できます");
      expect(localStorage.getItem("shizuku.v2.default.tasks")).toBe("{broken");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
