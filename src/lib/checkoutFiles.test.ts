import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: (string | null)[] = [];
let fail = false;
vi.mock("../ipc/tauri", () => ({
  ipc: {
    paletteIndexFiles: (_limit: number | undefined, root?: string) => {
      calls.push(root ?? null);
      return fail
        ? Promise.reject(new Error("nope"))
        : Promise.resolve([`${root ?? "project"}/a.ts`]);
    },
  },
}));

import { CHECKOUT_FILES_TTL_MS, checkoutFiles, forgetCheckoutFiles } from "./checkoutFiles";

beforeEach(() => {
  calls.length = 0;
  fail = false;
  forgetCheckoutFiles();
});

describe("the files @ offers are those of the session's checkout", () => {
  it("asks the backend for that root, and for the project when there is none", async () => {
    expect(await checkoutFiles("/wt/retry", 0)).toEqual(["/wt/retry/a.ts"]);
    expect(await checkoutFiles(null, 0)).toEqual(["project/a.ts"]);
    expect(calls).toEqual(["/wt/retry", null]);
  });

  it("keeps a listing briefly, then asks again: a worktree changes under the agent", async () => {
    await checkoutFiles("/wt", 1000);
    await checkoutFiles("/wt", 1000 + CHECKOUT_FILES_TTL_MS - 1);
    expect(calls).toHaveLength(1);
    await checkoutFiles("/wt", 1000 + CHECKOUT_FILES_TTL_MS);
    expect(calls).toHaveLength(2);
  });

  it("does not remember a failure", async () => {
    fail = true;
    await expect(checkoutFiles("/wt", 0)).rejects.toThrow("nope");
    fail = false;
    expect(await checkoutFiles("/wt", 1)).toEqual(["/wt/a.ts"]);
  });
});
