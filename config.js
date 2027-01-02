// Put your Google Client ID between the quotes. Then every device that opens this address can sign in with Google.
// The Client ID is public by design. NEVER put the client secret here: you type it once inside the app.
// The service worker stays off outside GitHub Pages so a stuck copy cannot close the preview.
const host = location.hostname;
const published = host.endsWith("github.io");
self.INKSHELF_CONFIG = {
  clientId: "78515812772-b1n4g8l0tie271ejiov5770l9949kle1.apps.googleusercontent.com",
  ...(!published ? { noServiceWorker: true } : {}),
};
