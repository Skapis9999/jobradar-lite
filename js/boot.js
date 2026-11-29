// A classic (non-module) script: it runs even where the app's modules can't, and explains what went wrong.
(function () {
  function show(html) {
    var el = document.getElementById("boot-error");
    if (!el) return;
    el.innerHTML = html;
    el.hidden = false;
  }
  var errors = [];
  window.addEventListener("error", function (e) {
    errors.push((e.message || "error") + (e.filename ? " (" + e.filename.split("/").pop() + ":" + e.lineno + ")" : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    errors.push(String(e.reason && e.reason.message || e.reason));
  });
  window.addEventListener("load", function () {
    setTimeout(function () {
      if (window.jrlStarted) return;
      if (location.protocol === "file:") {
        show("<b>The buttons don't work when this page is opened as a file from your computer.</b> " +
          "Browsers block its scripts there. Open " +
          "<a href=\"https://skapis9999.github.io/jobradar-lite/\">skapis9999.github.io/jobradar-lite</a> instead.");
      } else {
        show("<b>The app could not start in this browser.</b> Try an up-to-date Chrome, Edge, Firefox or Safari, " +
          "and turn off extensions that block scripts for this site." +
          (errors.length ? "<br><small>Error: " + errors.slice(0, 3).join("; ").replace(/</g, "&lt;") + "</small>" : ""));
      }
    }, 2500);
  });
})();
