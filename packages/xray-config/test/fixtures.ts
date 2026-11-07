/** Sample links – documentation IP ranges (RFC 5737) and throwaway keys only. */
export const LINKS = {
  reality:
    "vless://2b7e1516-28ae-4d2a-a6ab-f7158809cf4f@198.51.100.7:443?type=tcp&security=reality&flow=xtls-rprx-vision&sni=www.microsoft.com&fp=chrome&pbk=Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM&sid=6ba85179&spx=%2F#%F0%9F%87%AF%F0%9F%87%B5%20Tokyo%20Home",
  xhttpReality:
    "vless://2b7e1516-28ae-4d2a-a6ab-f7158809cf4f@home.example.net:8443?type=xhttp&security=reality&path=%2Fapi&mode=auto&sni=www.microsoft.com&fp=chrome&pbk=Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM&sid=6ba85179#Backup%20XHTTP",
  cdnWs:
    "vless://2b7e1516-28ae-4d2a-a6ab-f7158809cf4f@cdn.example.com:443?type=ws&security=tls&path=%2Fws%3Fed%3D2048&host=cdn.example.com&sni=cdn.example.com&fp=chrome&alpn=h2%2Chttp%2F1.1#CDN",
  hy2: "hysteria2://correct-horse-battery@198.51.100.7:443/?sni=www.bing.com&obfs=salamander&obfs-password=staple&mport=20000-50000#Turbo",
  hy2Pinned:
    "hysteria2://pw@198.51.100.7:443/?sni=www.bing.com&insecure=1&pinSHA256=AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89&obfs=salamander&obfs-password=x#Pinned",
  hy2Short: "hy2://pass@[2001:db8::1]:8443?sni=example.com#v6",
  trojan: "trojan://s3cret@trojan.example.com:443?security=tls&sni=trojan.example.com&type=grpc&serviceName=tun&mode=multi#Trojan",
  ss2022:
    "ss://2022-blake3-aes-128-gcm:ZHVtbXlrZXlkdW1teWtleQ%3D%3D@198.51.100.9:8388#SS%202022",
  ssLegacy: "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@198.51.100.9:8389#Legacy",
  vmess:
    "vmess://" +
    Buffer.from(
      JSON.stringify({
        v: "2",
        ps: "VMess WS",
        add: "vm.example.com",
        port: "443",
        id: "2b7e1516-28ae-4d2a-a6ab-f7158809cf4f",
        aid: "0",
        net: "ws",
        type: "none",
        host: "vm.example.com",
        path: "/vm",
        tls: "tls",
        sni: "vm.example.com",
      }),
    ).toString("base64"),
};
