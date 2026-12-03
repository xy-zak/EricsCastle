// Package web holds the embedded UI: plain HTML, CSS and JavaScript modules,
// served as they are, with no build step.
package web

import "embed"

//go:embed index.html *.css *.js views board analysis vendor fonts img i18n
var FS embed.FS
