// The macOS sidecar supports only the commands used by Umbra and its tests.
// Both the proxy and the approved helper pass a checked config on stdin.
// The legacy per-connection runner supplies a private config file instead.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"

	"github.com/swiftakira/umbra/xraybridge/internal/clientcore"
	"github.com/xtls/xray-core/core"
)

func main() {
	if err := run(os.Args[1:], os.Stdin); err != nil {
		fmt.Fprintln(os.Stderr, "Failed to start:", err)
		os.Exit(23)
	}
}

func run(args []string, input io.Reader) error {
	if len(args) == 1 && args[0] == "version" {
		for _, line := range core.VersionStatement() {
			fmt.Println(line)
		}
		return nil
	}
	if len(args) < 1 || args[0] != "run" {
		return errors.New("expected version or run")
	}
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	config := flags.String("c", "", "JSON config path or stdin:")
	test := flags.Bool("test", false, "validate config and exit")
	if err := flags.Parse(args[1:]); err != nil || *config == "" || flags.NArg() != 0 {
		return errors.New("expected run [-test] -c <config>")
	}
	var raw []byte
	var err error
	if *config == "stdin:" {
		raw, err = io.ReadAll(input)
	} else {
		raw, err = os.ReadFile(*config)
	}
	if err != nil {
		return err
	}
	inst, err := clientcore.New(raw)
	if err != nil {
		return err
	}
	defer inst.Close()
	if *test {
		fmt.Println("Configuration OK.")
		return nil
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := inst.Start(); err != nil {
		return err
	}
	debug.FreeOSMemory()
	<-ctx.Done()
	return nil
}
