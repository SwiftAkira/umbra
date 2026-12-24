package adaptive

import (
	"golang.org/x/sys/unix"
	"time"
)

func tcpInfo(fd int) sample {
	v, err := unix.GetsockoptTCPConnectionInfo(fd, unix.IPPROTO_TCP, unix.TCP_CONNECTION_INFO)
	if err != nil || v.State != 4 {
		return sample{}
	}
	return sample{time.Duration(v.Srtt) * time.Millisecond, v.Txpackets, v.Txretransmitpackets}
}
