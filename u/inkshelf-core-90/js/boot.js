/* A copy that closes the page makes the preview say the session ended. If the last open never finished, drop that copy once and load again. */
(function () {
  var key = "ovra-open";
  try {
    if (localStorage.getItem(key) === "dead") {
      localStorage.removeItem(key);
      if ("serviceWorker" in navigator) navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }).then(function () { location.reload(); }, function () { location.reload(); });
      return;
    }
    localStorage.setItem(key, "dead");
    addEventListener("load", function () { setTimeout(function () { try { localStorage.removeItem(key); } catch (e) {} }, 2500); });
  } catch (e) {}
  if (!("serviceWorker" in navigator)) return;
  if (location.hostname.endsWith("github.io")) return;
  navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }).catch(function () {});
})();
