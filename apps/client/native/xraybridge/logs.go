package xraybridge

import (
	"strings"
	"sync"
	"time"

	applog "github.com/xtls/xray-core/app/log"
	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/log"
)

const maxLogLines = 200

var (
	logMu    sync.Mutex
	logLines = make([]string, 0, maxLogLines)
)

func appendLog(line string) {
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return
	}
	stamp := time.Now().Format("2006/01/02 15:04:05")
	logMu.Lock()
	if len(logLines) >= maxLogLines {
		copy(logLines, logLines[1:])
		logLines = logLines[:maxLogLines-1]
	}
	logLines = append(logLines, stamp+" "+line)
	logMu.Unlock()
}

// RecentLogs returns up to the last 200 core log lines, oldest first, joined by "\n".
func RecentLogs() string {
	logMu.Lock()
	defer logMu.Unlock()
	return strings.Join(logLines, "\n")
}

// ringWriter is an Xray log.Writer that keeps lines in memory instead of
// writing to stdout (which nobody can read inside a mobile app).
type ringWriter struct{}

func (ringWriter) Write(s string) error {
	appendLog(s)
	return nil
}

func (ringWriter) Close() error { return nil }

func init() {
	// The config's error log is "console" by default; redirect it to the ring buffer.
	common.Must(applog.RegisterHandlerCreator(applog.LogType_Console,
		func(applog.LogType, applog.HandlerCreatorOptions) (log.Handler, error) {
			return log.NewLogger(func() log.Writer { return ringWriter{} }), nil
		}))
}
