import { useEffect } from "react";

/**
 * Fits the room to the part of the screen that is really visible, so that the film stays in place while a phone's
 * keyboard is open. Sets --view (that height) and marks the page with data-keyboard while the keyboard covers part of it.
 */
export function useVisibleHeight() {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const page = document.documentElement;
    const touch = window.matchMedia("(pointer: coarse)");
    let width = 0;
    let tallest = 0;
    const fit = () => {
      if (view.scale > 1.01) return; // Zoomed in with two fingers
      if (Math.abs(view.width - width) > 1) {
        width = view.width; // Turned around: heights from before mean nothing
        tallest = 0;
      }
      tallest = Math.max(tallest, view.height);
      page.style.setProperty("--view", `${view.height}px`);
      // Turning the phone changes the height too, so a keyboard counts only while a text box is in use.
      const typing = !!document.activeElement?.matches("input:not([type=range]), textarea");
      page.toggleAttribute("data-keyboard", touch.matches && typing && view.height < tallest * 0.75);
      // iPhones slide the page up to show the text box. Everything already fits, so slide it back.
      if (view.offsetTop > 0) window.scrollTo(0, 0);
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      page.style.removeProperty("--view");
      page.removeAttribute("data-keyboard");
    };
  }, []);
}
