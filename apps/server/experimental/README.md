# Experimental file transfers

This optional Mac tool stripes one file across three separate Stealth+
connections and reassigns unacknowledged blocks after a loss. It runs
unprivileged helpers over SSH. The installer does not activate it for
ordinary VPN traffic. No additional public listener or daemon is needed.

Use Python 3.9+, Umbra in /Applications, and a server with a verified SSH
host key in known_hosts. Select the corresponding Stealth+ profile in
Umbra. Replace the documentation IP and username below with your own.
The VPN server must be able to reach its own public IPv4 address on port
22. Leave firewall and SSH security settings intact if this fails.

    python3 bond.py 192.0.2.1 --user ubuntu

After the prompt, copy the matching private VLESS link, press Return and
clear the clipboard. Expect up to three SSH logins. The default trial uses
about 40 MiB plus overhead to compare one and three tunnels, then deliberately
interrupts one of them during a download. Treat throughput as indicative.
The transfer includes SSH overhead and the order is fixed.

Add --send FILE for an upload of up to 512 MiB, or --receive ID for a
download into ~/Downloads/Umbra-ID. The end-to-end SHA-256 must match.
Real uploads stay in ~/Umbra-Bond/ID on the server. Remove them when done.
The benchmark cleans up its own files if a tunnel survives. After an
interruption, check for leftover test IDs and .part files in that folder.

Run the local protocol tests with python3 test_bond.py. They require no
VPN or SSH access.
