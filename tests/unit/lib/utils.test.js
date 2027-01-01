// 执行时间的显示格式化。
// 时刻本身由 Windows 引擎算（src-tauri/src/runtimes.rs，cargo test 覆盖），
// 前端只负责把引擎返回的字符串显示出来，这里测的就是这一层。

import { describe, it, expect } from "vitest";
import {
  formatStamp,
  parseStamp,
  formatRelative,
  isPathUnder,
  compactGroups,
  groupCovered,
  isTaskSelected,
} from "../../../src/lib/utils.js";

describe("时间戳解析", () => {
  it("引擎返回的样式能解析回来，缺秒也能", () => {
    const want = new Date(2026, 0, 2, 9, 0, 0).getTime();
    expect(parseStamp("2026-01-02 09:00:00")).toBe(want);
    expect(parseStamp("2026-01-02 09:00")).toBe(want);
  });

  it("解析不了返回 NaN，不 fallback 成当前时间", () => {
    expect(Number.isNaN(parseStamp("不是时间"))).toBe(true);
  });
});

describe("时间戳格式化", () => {
  it("格式化与解析能来回转换", () => {
    const t = new Date(2026, 0, 1, 0, 0, 0).getTime();
    expect(formatStamp(new Date(2026, 0, 2, 9, 5, 3).getTime())).toBe("2026-01-02 09:05:03");
    expect(parseStamp(formatStamp(t))).toBe(t);
  });
});

describe("相对时间", () => {
  it("按中文习惯描述，过期的说过期不说负数", () => {
    const base = new Date(2026, 0, 1, 0, 0, 0).getTime();
    expect(formatRelative(new Date(2026, 0, 1, 3, 0, 0).getTime(), base)).toBe("3 小时");
    expect(formatRelative(base - 60000, base)).toBe("已过期");
  });
});

// Ticking a folder must store the folder rule, not a snapshot of its tasks:
// tasks are created later and have to be picked up by their path alone.
describe("勾选任务组的路径规则", () => {
  const sel = (o = {}) => ({ groups: [], excluded: [], tasks: [], ...o });

  it("路径前缀按段匹配，\\a\\ 不会误吃 \\ab\\", () => {
    expect(isPathUnder("\\a\\b\\", "\\a\\")).toBe(true);
    expect(isPathUnder("\\a\\", "\\a\\")).toBe(true);
    expect(isPathUnder("\\ab\\", "\\a\\")).toBe(false);
    expect(isPathUnder("\\any\\", "\\")).toBe(true);
  });

  it("勾选任务组后，后加进来的子任务自动命中", () => {
    const rules = sel({ groups: ["\\Maintenance\\"] });
    expect(isTaskSelected({ name: "Daily Data Backup", path: "\\Maintenance\\" }, rules)).toBe(true);
    // Created after the folder was ticked: in no snapshot, still selected.
    expect(isTaskSelected({ name: "Brand New Task", path: "\\Maintenance\\" }, rules)).toBe(true);
    expect(isTaskSelected({ name: "Deep Child", path: "\\Maintenance\\Logs\\" }, rules)).toBe(true);
    expect(isTaskSelected({ name: "Weekly Report", path: "\\Reports\\" }, rules)).toBe(false);
  });

  it("没有勾选规则时全部显示", () => {
    expect(isTaskSelected({ name: "x", path: "\\a\\" }, sel())).toBe(true);
  });

  it("单独勾选的任务按名字精确匹配", () => {
    const rules = sel({ tasks: [{ path: "\\a\\", name: "One" }] });
    expect(isTaskSelected({ name: "One", path: "\\a\\" }, rules)).toBe(true);
    expect(isTaskSelected({ name: "Two", path: "\\a\\" }, rules)).toBe(false);
  });

  it("排除子任务组后该枝不显示，兄弟枝与新增任务仍显示", () => {
    const rules = sel({ groups: ["\\a\\"], excluded: ["\\a\\skip\\"] });
    expect(isTaskSelected({ name: "root", path: "\\a\\" }, rules)).toBe(true);
    expect(isTaskSelected({ name: "skipped", path: "\\a\\skip\\" }, rules)).toBe(false);
    expect(isTaskSelected({ name: "deep", path: "\\a\\skip\\deep\\" }, rules)).toBe(false);
    expect(isTaskSelected({ name: "kept", path: "\\a\\keep\\" }, rules)).toBe(true);
    expect(isTaskSelected({ name: "new", path: "\\a\\keep\\" }, rules)).toBe(true);
  });

  it("显式勾选的任务可以越过排除规则", () => {
    const rules = sel({
      groups: ["\\a\\"],
      excluded: ["\\a\\skip\\"],
      tasks: [{ path: "\\a\\skip\\", name: "Pinned" }],
    });
    expect(isTaskSelected({ name: "Pinned", path: "\\a\\skip\\" }, rules)).toBe(true);
  });

  it("父规则压缩掉子规则，持久化保持最小", () => {
    expect(compactGroups(["\\a\\", "\\a\\b\\", "\\b\\"])).toEqual(["\\a\\", "\\b\\"]);
    expect(compactGroups(["\\", "\\a\\"])).toEqual(["\\"]);
    expect(compactGroups(["/a", "\\a\\"])).toEqual(["\\a\\"]);
    expect(groupCovered("\\a\\b\\", ["\\a\\"])).toBe(true);
    expect(groupCovered("\\ab\\", ["\\a\\"])).toBe(false);
  });
});
