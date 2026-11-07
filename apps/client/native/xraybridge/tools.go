//go:build tools

// Keeps golang.org/x/mobile in go.mod so `gomobile bind` works from this module.
package xraybridge

import _ "golang.org/x/mobile/bind"
