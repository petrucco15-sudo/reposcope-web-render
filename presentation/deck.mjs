(function () {
  "use strict";

  var STORAGE_THEME = "reposcope.deck.theme";
  var SLIDE_W = 1280;
  var SLIDE_H = 720;

  var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
  var total = slides.length;
  if (!total) return;

  var progressEl = document.getElementById("progress-fill");
  var counterEl = document.getElementById("corner-counter");
  var overviewBackdrop = document.getElementById("overview-backdrop");
  var overviewGrid = document.getElementById("overview-grid");
  var viewportEl = document.getElementById("stage-viewport");

  var currentIndex = 0;

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function clampIndex(idx) {
    if (!isFinite(idx)) return 0;
    return Math.max(0, Math.min(total - 1, Math.floor(idx)));
  }

  function applyTheme(theme) {
    var next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(STORAGE_THEME, next);
    } catch (_) {
      /* Ignore storage restrictions under file:// */
    }
  }

  function initTheme() {
    var params = new URLSearchParams(window.location.search);
    var urlTheme = params.get("theme");
    if (urlTheme === "light" || urlTheme === "dark") {
      applyTheme(urlTheme);
      return;
    }
    var saved = null;
    try {
      saved = localStorage.getItem(STORAGE_THEME);
    } catch (_) {
      saved = null;
    }
    applyTheme(saved === "light" ? "light" : "dark");
  }

  function updateScale() {
    if (!viewportEl) return;
    var rect = viewportEl.getBoundingClientRect();
    var scale = Math.min(rect.width / SLIDE_W, rect.height / SLIDE_H);
    document.documentElement.style.setProperty("--deck-scale", scale.toFixed(4));
  }

  function buildOverview() {
    if (!overviewGrid) return;
    overviewGrid.textContent = "";
    slides.forEach(function (slide, idx) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "overview-item";
      btn.dataset.slide = String(idx);

      var top = document.createElement("div");
      top.className = "overview-item-top";
      var num = document.createElement("span");
      num.textContent = pad2(idx + 1) + " / " + pad2(total);
      var tag = document.createElement("span");
      tag.textContent = slide.dataset.kicker || "";
      top.appendChild(num);
      top.appendChild(tag);

      var title = document.createElement("div");
      title.className = "overview-item-title";
      title.textContent = slide.dataset.title || "Слайд " + (idx + 1);

      var sub = document.createElement("div");
      sub.className = "overview-item-sub";
      sub.textContent = slide.dataset.summary || "";

      btn.appendChild(top);
      btn.appendChild(title);
      btn.appendChild(sub);

      btn.addEventListener("click", function () {
        goTo(idx);
        closeOverview();
      });
      overviewGrid.appendChild(btn);
    });
  }

  function syncOverviewActive() {
    if (!overviewGrid) return;
    var items = overviewGrid.querySelectorAll(".overview-item");
    items.forEach(function (item, idx) {
      item.classList.toggle("is-current", idx === currentIndex);
    });
  }

  function goTo(index, options) {
    var opts = options || {};
    var next = clampIndex(index);

    slides.forEach(function (slide, idx) {
      slide.dataset.dir = idx < next ? "prev" : "next";
      var active = idx === next;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", active ? "false" : "true");
    });

    currentIndex = next;

    if (counterEl) {
      counterEl.textContent = pad2(currentIndex + 1) + " / " + pad2(total);
    }
    if (progressEl) {
      var pct = ((currentIndex + 1) / total) * 100;
      progressEl.style.width = pct.toFixed(2) + "%";
    }

    syncOverviewActive();

    if (!opts.skipHash) {
      var hash = "#slide-" + (currentIndex + 1);
      if (window.location.hash !== hash) {
        try {
          history.replaceState(null, "", hash);
        } catch (_) {
          window.location.hash = hash;
        }
      }
    }
  }

  function openOverview() {
    if (!overviewBackdrop) return;
    overviewBackdrop.hidden = false;
    syncOverviewActive();
    var currentCard = overviewGrid && overviewGrid.querySelector(".overview-item.is-current");
    if (currentCard) currentCard.focus();
  }

  function closeOverview() {
    if (!overviewBackdrop) return;
    overviewBackdrop.hidden = true;
  }

  function isOverviewOpen() {
    return Boolean(overviewBackdrop && !overviewBackdrop.hidden);
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      var el = document.documentElement;
      if (el.requestFullscreen) el.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  function parseInitialSlide() {
    var params = new URLSearchParams(window.location.search);
    var qSlide = Number(params.get("slide"));
    if (qSlide >= 1 && qSlide <= total) return qSlide - 1;
    var match = /^#slide-(\d+)$/i.exec(window.location.hash || "");
    if (match) {
      var hSlide = Number(match[1]);
      if (hSlide >= 1 && hSlide <= total) return hSlide - 1;
    }
    return 0;
  }

  if (overviewBackdrop) {
    overviewBackdrop.addEventListener("click", function (ev) {
      if (ev.target === overviewBackdrop) closeOverview();
    });
  }

  // Click left/right side of stage to navigate cleanly on projector
  if (viewportEl) {
    viewportEl.addEventListener("click", function (ev) {
      if (isOverviewOpen()) return;
      var rect = viewportEl.getBoundingClientRect();
      var relX = (ev.clientX - rect.left) / Math.max(1, rect.width);
      if (relX < 0.35) goTo(currentIndex - 1);
      else goTo(currentIndex + 1);
    });
  }

  // Keyboard navigation
  document.addEventListener("keydown", function (ev) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

    if (ev.key === "Escape") {
      if (isOverviewOpen()) {
        ev.preventDefault();
        closeOverview();
      }
      return;
    }

    if (isOverviewOpen()) {
      if (ev.key === "g" || ev.key === "G" || ev.key === "п" || ev.key === "П") {
        ev.preventDefault();
        closeOverview();
      }
      return;
    }

    switch (ev.key) {
      case "ArrowRight":
      case "PageDown":
      case " ":
      case "Enter":
        ev.preventDefault();
        goTo(currentIndex + 1);
        break;
      case "ArrowLeft":
      case "PageUp":
      case "Backspace":
        ev.preventDefault();
        goTo(currentIndex - 1);
        break;
      case "Home":
        ev.preventDefault();
        goTo(0);
        break;
      case "End":
        ev.preventDefault();
        goTo(total - 1);
        break;
      case "g":
      case "G":
      case "п":
      case "П":
        ev.preventDefault();
        openOverview();
        break;
      case "t":
      case "T":
      case "е":
      case "Е":
        ev.preventDefault();
        applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light");
        break;
      case "f":
      case "F":
      case "а":
      case "А":
        ev.preventDefault();
        toggleFullscreen();
        break;
    }
  });

  // Touch swipe navigation
  var touchStartX = null;
  var touchStartY = null;
  if (viewportEl) {
    viewportEl.addEventListener("touchstart", function (ev) {
      if (!ev.touches || ev.touches.length !== 1) return;
      touchStartX = ev.touches[0].clientX;
      touchStartY = ev.touches[0].clientY;
    }, { passive: true });
    viewportEl.addEventListener("touchend", function (ev) {
      if (touchStartX === null || !ev.changedTouches || !ev.changedTouches.length) return;
      var dx = ev.changedTouches[0].clientX - touchStartX;
      var dy = ev.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) goTo(currentIndex + 1);
        else goTo(currentIndex - 1);
      }
    }, { passive: true });
  }

  window.addEventListener("resize", updateScale);
  window.addEventListener("hashchange", function () {
    var match = /^#slide-(\d+)$/i.exec(window.location.hash || "");
    if (match) {
      var idx = Number(match[1]) - 1;
      if (idx >= 0 && idx < total && idx !== currentIndex) {
        goTo(idx, { skipHash: true });
      }
    }
  });

  initTheme();
  buildOverview();
  updateScale();
  goTo(parseInitialSlide(), { skipHash: true });

  var deckSlidesEl = document.querySelector(".deck-slides");
  if (deckSlidesEl) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        deckSlidesEl.classList.add("is-ready");
      });
    });
  }
})();
