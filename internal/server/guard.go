package server

import (
	"net"
	"net/http"
	"strings"

	"ericscastle/internal/msg"
)

var (
	pageRefused  = msg.New("server.page.refused", "Refused")
	errCrossSite = msg.New("server.page.crossSite", "This request came from another website, so it was refused.").With()
	errHost      = msg.New("server.page.host", "Open Eric's Castle at http://localhost on the computer running it, or start it with --allow-host and this address.").With()
)

// guard wraps every route with the protections that don't depend on the
// route itself. The server listens on 127.0.0.1 only, but any web page open
// in a browser on this computer can still send requests to it, so:
//
//   - The Host header must be a loopback name or address, or one of the
//     names given with AllowHosts (--allow-host). That stops DNS rebinding,
//     where a site points its own domain at 127.0.0.1 and then reads our
//     responses as if they were its own: a name we were told to answer to is
//     one the user controls (a Tailscale name, say), not the attacker.
//   - State-changing requests must come from our own pages. That stops other
//     sites posting forms or fetches to http://localhost:8484 (CSRF).
//   - Our pages may not be framed at all, which stops clickjacking.
//   - Our pages may only load scripts from us.
func (s *Server) guard(next http.Handler) http.Handler {
	csrf := http.NewCrossOriginProtection()
	csrf.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.statusPage(w, r, http.StatusForbidden, pageRefused, errCrossSite)
	}))
	inner := csrf.Handler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost(r.Host) && !s.allowed[hostName(r.Host)] {
			s.statusPage(w, r, http.StatusForbidden, pageRefused, errHost)
			return
		}
		h := w.Header()
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		inner.ServeHTTP(w, r)
	})
}

// loopbackHost reports whether a Host header names this computer's loopback
// interface, the only one the server listens on.
func loopbackHost(hostport string) bool {
	h := hostName(hostport)
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true // browsers resolve these to loopback themselves
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// hostName is a Host header (or a name given to AllowHosts) without its port, brackets or trailing dot, in lower
// case: "Zak-Pi.example.ts.net.:8484" → "zak-pi.example.ts.net", "[::1]:8484" → "::1".
func hostName(hostport string) string {
	h := strings.TrimSpace(hostport)
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	return strings.ToLower(strings.TrimSuffix(strings.Trim(h, "[]"), "."))
}
