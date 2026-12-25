/* Samajh — About: six-chapter cinematic storytelling
 *
 * Loaded only by about.html. Progressive enhancement:
 *  - base HTML/CSS is a readable stacked essay without this file;
 *  - desktop + motion allowed gets a sticky chapter stage, word-by-word
 *    heading illumination, subtle scene parallax and a chapter index;
 *  - phones, reduced-motion and print keep natural stacked scrolling.
 * Performance: passive listeners, rAF-batched reads, cached geometry,
 * transform/opacity only. CSP-safe classic script.
 */
(function (global) {
  "use strict";

  var doc = global.document;
  if (!doc || typeof doc.getElementById !== "function") return;

  function ready(fn) {
    // Wait for DOMContentLoaded (registered after pages-i18n.js) so the
    // heading split happens after the stored language has been applied.
    if (doc.readyState === "complete") {
      fn();
    } else if (typeof doc.addEventListener === "function") {
      doc.addEventListener("DOMContentLoaded", fn, { once: true });
    }
  }

  ready(function init() {
    var root = doc.documentElement;
    var bar = doc.getElementById("about-bar");
    var fill = doc.getElementById("about-progress-fill");
    var story = doc.getElementById("about-story");
    var track = doc.getElementById("about-track");
    var stage = track && track.querySelector(".story-stage");
    var railFill = track && track.querySelector(".story-rail-fill");
    var chapters = Array.prototype.slice.call(doc.querySelectorAll(".story-chapter"));
    var buttons = Array.prototype.slice.call(doc.querySelectorAll(".story-index-btn"));
    var headings = Array.prototype.slice.call(doc.querySelectorAll("[data-split-words]"));
    if (!chapters.length) return;

    var desktopQuery = typeof global.matchMedia === "function"
      ? global.matchMedia("(min-width: 1024px) and (min-height: 640px)")
      : null;
    var reduceQuery = typeof global.matchMedia === "function"
      ? global.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

    var enhanced = false;
    var activeIndex = -1;
    var rafId = 0;
    var trackTop = 0;
    var trackHeight = 1;
    var stageHeight = 1;
    var viewportHeight = 800;
    var chapterOffsets = [];
    var docHeight = 1;
    var lastProgress = -1;

    function prefersReduced() {
      return Boolean(reduceQuery && reduceQuery.matches);
    }

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value));
    }

    function splitHeading(el) {
      if (!el || el.dataset.splitDone === "1") return;
      var text = String(el.textContent || "").trim();
      if (!text) return;
      var words = text.split(/\s+/);
      el.textContent = "";
      words.forEach(function (word, index) {
        var span = doc.createElement("span");
        span.className = "story-word";
        span.style.setProperty("--i", String(Math.min(index, 14)));
        span.textContent = word;
        el.appendChild(span);
        if (index < words.length - 1) {
          el.appendChild(doc.createTextNode(" "));
        }
      });
      el.dataset.splitDone = "1";
    }

    function splitAllHeadings() {
      headings.forEach(splitHeading);
    }

    function scrollY() {
      return typeof global.scrollY === "number" ? global.scrollY : (global.pageYOffset || 0);
    }

    function measure() {
      viewportHeight = global.innerHeight || 800;
      var scroll = scrollY();
      docHeight = Math.max(1, (root.scrollHeight || doc.body.scrollHeight || 1) - viewportHeight);
      if (enhanced && stage) {
        var rect = track.getBoundingClientRect();
        var stickyTop = parseFloat(global.getComputedStyle(stage).top) || 0;
        trackTop = rect.top + scroll - stickyTop;
        trackHeight = rect.height;
        stageHeight = stage.offsetHeight;
      } else {
        chapterOffsets = chapters.map(function (chapter) {
          var r = chapter.getBoundingClientRect();
          return r.top + scroll;
        });
      }
    }

    function updateButtons(index) {
      buttons.forEach(function (button, i) {
        var isActive = i === index;
        button.classList.toggle("is-active", isActive);
        if (isActive) button.setAttribute("aria-current", "step");
        else button.removeAttribute("aria-current");
      });
    }

    function setActive(index, parity) {
      index = clamp(index, 0, chapters.length - 1);
      if (index === activeIndex) {
        if (enhanced && parity !== null && parity !== undefined) {
          var current = chapters[index];
          if (current) current.style.setProperty("--scene-parallax", parity.toFixed(3));
        }
        return;
      }
      activeIndex = index;
      chapters.forEach(function (chapter, i) {
        var isActive = i === index;
        chapter.classList.toggle("is-active", isActive);
        chapter.classList.toggle("is-past", enhanced && i < index);
        if (enhanced) {
          chapter.inert = !isActive;
          if (isActive) chapter.removeAttribute("aria-hidden");
          else chapter.setAttribute("aria-hidden", "true");
        } else {
          chapter.removeAttribute("aria-hidden");
        }
      });
      updateButtons(index);
      if (enhanced && parity !== null && parity !== undefined) {
        var active = chapters[index];
        if (active) active.style.setProperty("--scene-parallax", parity.toFixed(3));
      }
    }

    function render() {
      rafId = 0;
      var y = scrollY();
      if (bar) bar.classList.toggle("is-scrolled", y > 8);

      if (fill) {
        var pageProgress = clamp(y / docHeight, 0, 1);
        fill.style.transform = "scaleX(" + pageProgress.toFixed(4) + ")";
      }
      if (!story) return;

      if (enhanced && stage) {
        var travel = Math.max(1, trackHeight - stageHeight);
        var progress = clamp((y - trackTop) / travel, 0, 0.99999);
        if (progress === lastProgress) return;
        lastProgress = progress;
        var scaled = progress * chapters.length;
        var index = Math.min(chapters.length - 1, Math.floor(scaled));
        var parity = scaled - index - 0.5;
        if (railFill) railFill.style.transform = "scaleY(" + progress.toFixed(4) + ")";
        setActive(index, parity);
      } else {
        var mark = y + viewportHeight * 0.42;
        var idx = 0;
        for (var i = 0; i < chapterOffsets.length; i += 1) {
          if (chapterOffsets[i] <= mark) idx = i;
        }
        setActive(idx, null);
      }
    }

    function tick() {
      if (rafId) return;
      if (typeof global.requestAnimationFrame === "function") {
        rafId = global.requestAnimationFrame(render);
      } else {
        render();
      }
    }

    function remeasureAndTick() {
      measure();
      tick();
    }

    function enableEnhanced() {
      root.classList.add("about-enhanced");
      root.style.setProperty("--story-count", String(chapters.length));
      if (track) track.style.setProperty("--story-count", String(chapters.length));
      chapters.forEach(function (chapter) {
        chapter.style.removeProperty("--scene-parallax");
      });
    }

    function disableEnhanced() {
      root.classList.remove("about-enhanced");
      chapters.forEach(function (chapter) {
        chapter.classList.remove("is-past");
        chapter.style.removeProperty("--scene-parallax");
        chapter.removeAttribute("aria-hidden");
        chapter.inert = false;
      });
      if (railFill) railFill.style.removeProperty("transform");
    }

    function syncMode() {
      var shouldEnhance = Boolean(desktopQuery && desktopQuery.matches && !prefersReduced());
      if (shouldEnhance !== enhanced) {
        enhanced = shouldEnhance;
        if (enhanced) enableEnhanced();
        else disableEnhanced();
        activeIndex = -1;
        lastProgress = -1;
      }
      measure();
      tick();
    }

    splitAllHeadings();

    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        var index = clamp(Number(button.dataset.chapterTarget) || 0, 0, chapters.length - 1);
        var behavior = prefersReduced() ? "auto" : "smooth";
        if (enhanced && stage) {
          var travel = Math.max(1, trackHeight - stageHeight);
          var target = trackTop + ((index + 0.5) / chapters.length) * travel;
          if (typeof global.scrollTo === "function") {
            global.scrollTo({ top: Math.max(0, target), behavior: behavior });
          } else {
            chapters[index].scrollIntoView({ behavior: behavior, block: "start" });
          }
        } else if (chapters[index] && typeof chapters[index].scrollIntoView === "function") {
          chapters[index].scrollIntoView({ behavior: behavior, block: "start" });
        }
      });
    });

    var resizeTimer = 0;
    function onResize() {
      if (resizeTimer && typeof global.clearTimeout === "function") global.clearTimeout(resizeTimer);
      resizeTimer = global.setTimeout ? global.setTimeout(remeasureAndTick, 90) : 0;
      if (!global.setTimeout) remeasureAndTick();
    }

    if (typeof global.addEventListener === "function") {
      global.addEventListener("scroll", tick, { passive: true });
      global.addEventListener("resize", onResize, { passive: true });
      global.addEventListener("orientationchange", onResize, { passive: true });
      if (doc.fonts && doc.fonts.ready && typeof doc.fonts.ready.then === "function") {
        doc.fonts.ready.then(function () {
          remeasureAndTick();
        }).catch(function () { /* fonts best-effort */ });
      }
      if (desktopQuery) {
        if (typeof desktopQuery.addEventListener === "function") desktopQuery.addEventListener("change", syncMode);
        else if (typeof desktopQuery.addListener === "function") desktopQuery.addListener(syncMode);
      }
      if (reduceQuery) {
        if (typeof reduceQuery.addEventListener === "function") reduceQuery.addEventListener("change", syncMode);
        else if (typeof reduceQuery.addListener === "function") reduceQuery.addListener(syncMode);
      }
      global.addEventListener("pagehide", function () {
        if (rafId && typeof global.cancelAnimationFrame === "function") global.cancelAnimationFrame(rafId);
        rafId = 0;
      });
    }

    if (doc.images) {
      Array.prototype.forEach.call(doc.images, function (img) {
        if (img && !img.complete && typeof img.addEventListener === "function") {
          img.addEventListener("load", onResize, { once: true });
        }
      });
    }

    syncMode();
  });
})(typeof window !== "undefined" ? window : globalThis);
