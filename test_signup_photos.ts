import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkSignupFiles, validSignupPhotoCount, hasRequiredSignupPhotos, signupPhotoFiles } from "./src/lib/photos";

describe("Datevra signup photos", () => {
  it("keeps photo selection off the original account form and gates access after authentication", () => {
    const register = readFileSync("src/pages/public/Register.tsx", "utf8");
    const app = readFileSync("src/App.tsx", "utf8");
    const setup = readFileSync("src/components/SignupPhotos.tsx", "utf8");
    assert.doesNotMatch(register, /SignupPhotoPicker|type="file"|hasRequiredSignupPhotos/);
    assert.match(app, /if \(pendingProfileId\)/);
    assert.match(setup, /!consent \|\| !hasRequiredSignupPhotos\(selection\)/);
    assert.match(setup, /await recordSignupPrivacyConsent\(userId\)/);
  });
  it("requires three to six photos", () => {
    for (const n of [0, 1, 2, 7, -1, NaN, 1.5]) assert.equal(validSignupPhotoCount(n), false);
    for (const n of [3, 4, 5, 6]) assert.equal(validSignupPhotoCount(n), true);
  });
  it("requires a separate main photo and two additional gallery photos, keeping the main first", () => {
    const a = new File(["main"], "main.png", { type: "image/png" });
    const b = new File(["gallery 1"], "gallery1.png", { type: "image/png" });
    const c = new File(["gallery 2"], "gallery2.png", { type: "image/png" });
    assert.equal(hasRequiredSignupPhotos({ main: null, gallery: [a, b, c] }), false);
    assert.equal(hasRequiredSignupPhotos({ main: a, gallery: [b] }), false);
    assert.equal(hasRequiredSignupPhotos({ main: a, gallery: [b, c] }), true);
    assert.deepEqual(signupPhotoFiles({ main: a, gallery: [b, c] }), [a, b, c]);
    assert.equal(hasRequiredSignupPhotos({ main: a, gallery: [b, c, b, c, b, c] }), false);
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
