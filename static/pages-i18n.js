/* Samajh static pages (about / privacy) translation.
   CSP-safe same-origin classic script. Reads the language chosen in the app
   (localStorage.samajh_lang) and applies the shared dictionary loaded by the
   i18n-*.js scripts before this file. */
(function () {
  "use strict";

  function supported() {
    return window.SAMAJH_I18N || {};
  }

  function pickLang() {
    var langs = window.SAMAJH_I18N || {};
    var stored = null;
    try { stored = window.localStorage.getItem("samajh_lang"); } catch (err) { /* storage unavailable */ }
    if (stored && langs[stored]) return stored;
    return "en";
  }

  function translate(lang) {
    var all = supported();
    var dict = all[lang] || all.en;
    function t(key) {
      if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
      if (all.en && Object.prototype.hasOwnProperty.call(all.en, key)) return all.en[key];
      return key;
    }
    document.documentElement.lang = lang;
    document.documentElement.dir = "ltr";
    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-title]").forEach(function (el) {
      el.title = t(el.dataset.i18nTitle);
    });
    document.querySelectorAll("[data-i18n-aria-label]").forEach(function (el) {
      el.setAttribute("aria-label", t(el.dataset.i18nAriaLabel));
    });
    var titleKey = (document.body && document.body.dataset.titleKey) || document.documentElement.dataset.titleKey;
    if (titleKey) document.title = t(titleKey);
  }

  function init() { translate(pickLang()); }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
