package adaptive

import (
	"golang.org/x/sys/unix"
	"time"
)

func tcpInfo(fd int) sample {
	v, err := unix.GetsockoptTCPInfo(fd, unix.IPPROTO_TCP, unix.TCP_INFO)
	if err != nil || v.State != 1 {
		return sample{}
	}
	return sample{time.Duration(v.Rtt) * time.Microsecond, uint64(v.Segs_out), uint64(v.Total_retrans)}
}
