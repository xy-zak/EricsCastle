package server

import (
	"net"
	"net/http"
	"strings"
)

// guard wraps every route with the protections that don't depend on the
// route itself. The server listens on 127.0.0.1 only, but any web page open
// in a browser on this computer can still send requests to it, so:
//
//   - The Host header must be a loopback name or address. That stops DNS
//     rebinding, where a site points its own domain at 127.0.0.1 and then
//     reads our responses as if they were its own.
//   - State-changing requests must come from our own pages. That stops other
//     sites posting forms or fetches to http://localhost:8484 (CSRF).
//   - Our pages may not be framed at all, which stops clickjacking.
//   - Our pages may only load scripts from us.
func (s *Server) guard(next http.Handler) http.Handler {
	csrf := http.NewCrossOriginProtection()
	csrf.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		statusPage(w, r, http.StatusForbidden, "Refused", "This request came from another website, so it was refused.")
	}))
	inner := csrf.Handler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost(r.Host) {
			statusPage(w, r, http.StatusForbidden, "Refused", "Open Eric's Castle at http://localhost on the computer running it.")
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
	h := hostport
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		h = host
	}
	h = strings.ToLower(strings.TrimSuffix(strings.Trim(h, "[]"), "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true // browsers resolve these to loopback themselves
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}
