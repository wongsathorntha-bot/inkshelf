// Google's answer to a quiet sign-in arrives in a hidden frame of the app: hand it over and load nothing else.
if (self !== top && /[#&]state=quiet/.test(location.hash)) {
  parent.postMessage({ inkshelf: location.hash }, location.origin);
  window.stop();
}
