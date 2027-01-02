/* Drop a stuck offline copy before the app starts. A bad copy can close the page, and the preview then says the session ended. */
(function () {
  if (!("serviceWorker" in navigator)) return;
  if (location.hostname.endsWith("github.io")) return;
  navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }).catch(function () {});
})();
