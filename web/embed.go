// Package web embeds the browser client (HTML, CSS, JavaScript, icons) into
// the server binary.
package web

import "embed"

// FS holds the static web client.
//
//go:embed index.html favicon.svg manifest.webmanifest css js
var FS embed.FS
