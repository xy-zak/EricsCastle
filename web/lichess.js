// The Lichess sign-in, shared by every view that needs it (a view must not import another view): Settings' Lichess
// account row, Play's Lichess setup, the Book tab and Other games. The token never reaches the browser: the server
// keeps it and these calls only hear who is signed in (AccountView: signedIn, username, title, url, expires, scopes,
// invalid).
//
//   startSignin(signal)   ask the server where to send the browser, then go there (POST /api/lichess/login)
//   signOut(signal)       revoke the token (best effort) and forget it (DELETE /api/lichess/account)
//   loadAccount(signal)   the AccountView (GET /api/lichess/account; signed out when it can't be read)
//   onAccount(fn)         the socket's "account" messages; returns the off function
//   signedIn(account)     true when the sign-in is there and Lichess hasn't refused it
import { api } from "./ui.js";
import { socket } from "./socket.js";

export const signedIn = (a) => !!a?.signedIn && !a?.invalid;

export async function startSignin(signal) {
  const r = await api("/api/lichess/login", { method: "POST", body: {}, signal });
  location.assign(r.url);
}

export async function signOut(signal) {
  await api("/api/lichess/account", { method: "DELETE", signal });
}

export async function loadAccount(signal) {
  try {
    return (await api("/api/lichess/account", { signal })) || { signedIn: false };
  } catch {
    return { signedIn: false };
  }
}

export function onAccount(fn) {
  return socket.on("account", fn);
}
