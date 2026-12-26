import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSignupFiles, validSignupPhotoCount } from "./src/lib/photos";

describe("Datevra signup photos", () => {
  it("requires two to six photos", () => {
    for (const n of [0, 1, 7, -1, NaN, 1.5]) assert.equal(validSignupPhotoCount(n), false);
    for (const n of [2, 3, 4, 5, 6]) assert.equal(validSignupPhotoCount(n), true);
  });
  it("rejects invalid uploads before creating any member record", async () => {
    await assert.rejects(checkSignupFiles([new File([], "empty.jpg", { type: "image/jpeg" })]), /empty/);
    await assert.rejects(checkSignupFiles([new File(["abc"], "test.txt", { type: "text/plain" })]), /JPG/);
    await assert.rejects(checkSignupFiles([new File([new Uint8Array(5242881)], "big.png", { type: "image/png" })]), /5 MB/);
  });
  it("rejects a renamed duplicate and unreadable images", async () => {
    const old = globalThis.Image;
    try {
      Object.assign(globalThis, { Image: class {
        naturalWidth = 10;
        naturalHeight = 20;
        async decode() {}
      } });
      const file = (data: string, name: string) => new File([data], name, { type: "image/png" });
      const first = file("first", "a.png");
      await assert.rejects(checkSignupFiles([first, file("first", "b.png")]), /different photos/);
      await checkSignupFiles([first, file("second", "b.png")]);
      Object.assign(globalThis, { Image: class { async decode() { throw new Error(); } } });
      await assert.rejects(checkSignupFiles([first]), /opened/);
    } finally {
      if (old) globalThis.Image = old;
      else Reflect.deleteProperty(globalThis, "Image");
    }
  });
});
