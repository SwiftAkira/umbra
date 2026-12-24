//go:build !linux && !darwin

package adaptive

func tcpInfo(int) sample { return sample{} }
