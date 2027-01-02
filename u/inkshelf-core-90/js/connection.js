// The lasting connection, kept in the app's hidden folder in the person's own Google Drive. Google calls it application data:
// nobody sees it in Drive, it cannot be shared, and only this app can read it. Signing in on another device finds it there.
import { auth } from "./auth.js";
import { drive } from "./drive.js";

const NAME = "connection.json";

export const connection = {
  async keep() { if (auth.stays) await drive.hidden.write(NAME, { id: auth.cfg.id, secret: auth.cfg.secret, refresh: auth.tok.refresh, at: Date.now() }); },
  find: access => drive.hidden.read(NAME, access),
  // After a sign-in: this device either has the lasting key and keeps it for the others, or looks for it.
  async settle() {
    if (auth.stays) return connection.keep();
    const c = await connection.find();
    if (c) await auth.adopt(c);
  },
};
