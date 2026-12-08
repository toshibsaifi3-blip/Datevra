import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computeMobileKeyboardOpen } from "./src/lib/mobileViewport";

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("DATEVRA — Mobile Chat Viewport & Android Keyboard Stability", () => {
  it("1. Viewport meta enables interactive-widget=resizes-content while keeping pinch-to-zoom accessible", () => {
    const html = read("index.html");
    assert.match(html, /width=device-width,\s*initial-scale=1\.0/);
    assert.match(html, /viewport-fit=cover/);
    assert.match(html, /interactive-widget=resizes-content/);
    assert.doesNotMatch(html, /user-scalable\s*=\s*no/i);
    assert.doesNotMatch(html, /maximum-scale\s*=\s*1(\.0)?\b/i);
  });

  it("2. Keyboard detection handles both resizes-content and resizes-visual while ignoring URL bar & desktop", () => {
    // Closed keyboard on Android mobile
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 390,
        visualHeight: 844,
        innerHeight: 844,
        baselineHeight: 844,
        isTextInputFocused: false,
      }),
      false,
    );

    // Chrome URL bar collapse/expand (~56px) must NOT trigger keyboardOpen
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 390,
        visualHeight: 788,
        innerHeight: 788,
        baselineHeight: 844,
        isTextInputFocused: false,
      }),
      false,
    );

    // Android Chrome with interactive-widget=resizes-content (innerHeight & visualHeight both shrink)
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 390,
        visualHeight: 500,
        innerHeight: 500,
        baselineHeight: 844,
        isTextInputFocused: true,
      }),
      true,
    );

    // Android WebView / iOS Safari with resizes-visual (innerHeight stays 844, visualHeight shrinks)
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 390,
        visualHeight: 490,
        innerHeight: 844,
        baselineHeight: 844,
        isTextInputFocused: true,
      }),
      true,
    );

    // Keyboard closes -> returns cleanly to false
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 390,
        visualHeight: 844,
        innerHeight: 844,
        baselineHeight: 844,
        isTextInputFocused: false,
      }),
      false,
    );

    // Desktop viewport never triggers mobile keyboard mode even if resized shorter
    assert.equal(
      computeMobileKeyboardOpen({
        viewportWidth: 1280,
        visualHeight: 500,
        innerHeight: 500,
        baselineHeight: 900,
        isTextInputFocused: true,
      }),
      false,
    );
  });

  it("3. Chat.tsx uses visualViewport flex-column sizing, container-only scrolling, preventScroll focus, and zero layout-shift sending", () => {
    const chatSrc = read("src/pages/user/Chat.tsx");

    // Uses mobile viewport state and cleans up document overflow lock
    assert.match(chatSrc, /useMobileViewportState/);
    assert.match(chatSrc, /data-mobile-chat-active=/);
    assert.match(chatSrc, /data-keyboard-open=/);
    assert.match(chatSrc, /overscroll-contain/);
    assert.match(chatSrc, /ResizeObserver/);

    // Never uses ancestor-scrolling .scrollIntoView() which shifts the outer page on Android
    assert.doesNotMatch(chatSrc, /\.scrollIntoView\(/);

    // Preserves focus without scrolling the outer document
    assert.match(chatSrc, /focus\(\{\s*preventScroll:\s*true\s*\}\)/);

    // Eliminates the layout-shifting 'Sending…' block below the form while keeping inline spinner
    assert.doesNotMatch(chatSrc, />Sending…<\/p>/);
    assert.match(chatSrc, /animate-spin/);

    // Emoji picker subtracts chat header height so it never overlaps the header
    assert.match(chatSrc, /chatHeaderRef/);
    assert.match(chatSrc, /paneHeight - headerHeight - composerHeight/);
  });

  it("4. UserShell coordinates BottomNav visibility and top bar pinning with mobile Chat keyboard state", () => {
    const layoutSrc = read("src/components/layout.tsx");
    const hookSrc = read("src/lib/mobileViewport.ts");

    assert.match(layoutSrc, /useMobileViewportState/);
    assert.match(layoutSrc, /hideBottomNavForKeyboard/);
    assert.match(layoutSrc, /!hideBottomNavForKeyboard && <BottomNav/);
    assert.match(layoutSrc, /viewportOffsetTop/);

    // Listeners are properly removed on unmount
    assert.match(hookSrc, /vv\?\.removeEventListener\("resize"/);
    assert.match(hookSrc, /vv\?\.removeEventListener\("scroll"/);
    assert.match(hookSrc, /window\.removeEventListener\("resize"/);
    assert.match(hookSrc, /document\.removeEventListener\("focusin"/);
    assert.match(hookSrc, /document\.removeEventListener\("focusout"/);
  });

  it("5. Active mobile chat renders edge-to-edge full-screen Instagram DM mode without outer navbar or rounded card box", () => {
    const chatSrc = read("src/pages/user/Chat.tsx");
    const layoutSrc = read("src/components/layout.tsx");

    // Outer navbar and bottom nav are hidden when active thread is open on mobile
    assert.match(layoutSrc, /isMobileActiveChat\s*\?\s*"hidden md:block fixed inset-x-0"/);
    assert.match(layoutSrc, /isMobileActiveChat\)\s*;/);

    // Active mobile thread uses exact visualViewport height starting at viewportOffsetTop (no APP_HEADER_HEIGHT_PX push)
    assert.match(chatSrc, /top:\s*`\$\{mobileVp\.viewportOffsetTop\}px`/);
    assert.match(chatSrc, /height:\s*`\$\{Math\.max\(220,\s*mobileVp\.viewportHeight\)\}px`/);
    assert.match(chatSrc, /fixed inset-x-0 z-50 flex flex-col p-0 bg-\[#0b0612\]/);
    assert.match(chatSrc, /bg-\[#0b0612\] rounded-none border-0 md:glass md:rounded-3xl/);
  });
});
