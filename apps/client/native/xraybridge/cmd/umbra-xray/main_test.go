package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMacSidecarCommands(t *testing.T) {
	const config = `{"outbounds":[{"tag":"direct","protocol":"freedom"}]}`
	path := filepath.Join(t.TempDir(), "checked config.json")
	if err := os.WriteFile(path, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"version"}, {"run", "-test", "-c", "stdin:"}, {"run", "-test", "-c", path}} {
		if err := run(args, strings.NewReader(config)); err != nil {
			t.Fatalf("%v: %v", args, err)
		}
	}
	for _, args := range [][]string{nil, {"run"}, {"run", "-test", "-c", "stdin:"}, {"run", "-confdir", "."}} {
		if err := run(args, strings.NewReader("{")); err == nil {
			t.Fatalf("accepted invalid request %v", args)
		}
	}
}
