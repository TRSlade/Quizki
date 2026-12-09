/* Web version start-up: make sure the service worker (Quizki's in-browser "server") is
   running and in control of this page before the app makes its first request. */
"use strict";

window.QUIZKI_WEB = true;
window.quizkiReady = (async () => {
  const fail = msg => {
    document.getElementById("view").innerHTML =
      `<div class="panel empty" style="max-width:560px;margin:40px auto"><div class="emoji">⚠️</div><h2>Quizki can't start here</h2><p class="muted">${msg}</p></div>`;
    throw new Error(msg);
  };
  if (!("serviceWorker" in navigator) || !window.indexedDB) {
    fail("This browser doesn't allow websites to save data (private browsing turns this off). Open Quizki in a normal Chrome, Safari, Edge or Firefox window.");
  }
  try {
    await navigator.serviceWorker.register("sw.js");
  } catch (e) {
    fail("Your browser blocked Quizki from saving data. Private browsing, or strict privacy settings, can cause this.");
  }
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // first visit (or a hard refresh): wait for the worker to take over this page
    await new Promise(res => {
      navigator.serviceWorker.addEventListener("controllerchange", res, { once: true });
      setTimeout(res, 3000);
    });
    if (!navigator.serviceWorker.controller) {
      let n = 0;
      try { n = +sessionStorage.getItem("qz-reload") || 0; sessionStorage.setItem("qz-reload", n + 1); } catch (e) {}
      if (n < 2) { location.reload(); await new Promise(() => {}); }
      fail("Couldn't start Quizki's storage. Try reloading the page.");
    }
  }
  try { sessionStorage.removeItem("qz-reload"); } catch (e) {}
  // ask the browser not to clear Quizki's data when space runs low
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
})();
