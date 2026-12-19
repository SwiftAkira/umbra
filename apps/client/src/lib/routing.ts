import { normalizeSite } from "@umbra/xray-config";

/** The two lists of websites people can add themselves */
export type SiteList = "proxySites" | "directSites";

export interface SiteLists {
  proxySites: string[];
  directSites: string[];
}

/** What adding some sites did */
export interface AddResult {
  lists: SiteLists;
  /** Names added to the list */
  added: string[];
  /** …of those, the ones that were in the other list until now */
  moved: string[];
  /** Names that were in this list already */
  already: string[];
  /** Why the rest weren't added, one line each */
  errors: string[];
  /** The rest as they were typed, to put back in the field to fix */
  rejected: string[];
}

/**
 * Umbra's own checks go where the routing sends them: the health check (connection.ts) and the
 * "where websites see you" lookups (exitInfo.ts). Sent direct from China they'd fail or show the
 * real location, so a direct entry may not cover them.
 */
export const OWN_CHECKS = ["www.google.com", "ipwho.is", "api.ip.sb"];
const covers = (site: string, host: string) => host === site || host.endsWith(`.${site}`);

/**
 * Adds what someone typed or pasted (one site, or several separated by spaces, commas or new
 * lines) to one list. A site can only be in one list, so one that was in the other moves.
 */
export function addSites(lists: SiteLists, to: SiteList, input: string): AddResult {
  const other: SiteList = to === "proxySites" ? "directSites" : "proxySites";
  const next: SiteLists = { proxySites: [...lists.proxySites], directSites: [...lists.directSites] };
  const added: string[] = [];
  const moved: string[] = [];
  const already: string[] = [];
  const errors: string[] = [];
  const rejected: string[] = [];
  for (const entry of input.split(/[\s,;]+/).filter(Boolean)) {
    const name = normalizeSite(entry);
    if (!name) {
      errors.push(`"${entry}" isn't a website name. Try something like bilibili.com`);
      rejected.push(entry);
    } else if (to === "directSites" && OWN_CHECKS.some((h) => covers(name, h))) {
      errors.push(`${name} has to stay with the VPN: Umbra checks the connection through it`);
      rejected.push(entry);
    } else if (next[to].includes(name)) {
      if (!added.includes(name) && !already.includes(name)) already.push(name);
    } else {
      if (next[other].includes(name)) {
        next[other] = next[other].filter((x) => x !== name);
        moved.push(name);
      }
      next[to].push(name);
      added.push(name);
    }
  }
  return { lists: next, added, moved, already, errors, rejected };
}

export function removeSite(lists: SiteLists, from: SiteList, name: string): SiteLists {
  return { ...lists, [from]: lists[from].filter((s) => s !== name) } as SiteLists;
}

/** One line for the Settings row: what the user's own site rules are */
export function sitesSummary(lists: SiteLists, routing: "smart" | "global" = "smart"): string {
  const parts: string[] = [];
  if (lists.directSites.length) parts.push(`${lists.directSites.length} always direct`);
  if (lists.proxySites.length) parts.push(`${lists.proxySites.length} always through the VPN`);
  if (parts.length) return parts.join(" · ");
  return routing === "smart" ? "None yet: Smart routing decides for every site" : "None yet";
}

/** One line for the Settings row: which apps skip the VPN */
export function appsSummary(excluded: string[], names: Record<string, string>): string {
  if (!excluded.length) return "None: every app uses the VPN";
  const named = excluded.map((id) => names[id] ?? CHINESE_APPS[id]).filter(Boolean) as string[];
  if (named.length === excluded.length && named.length <= 2) return named.join(" and ");
  if (named.length >= 2) return `${named.slice(0, 2).join(", ")} and ${excluded.length - 2} more`;
  return excluded.length === 1 ? "1 app" : `${excluded.length} apps`;
}

/**
 * Chinese apps that often work better outside a VPN (payments, banks, maps, shopping, video), by
 * Android package name. The app picker suggests the ones that are installed.
 */
export const CHINESE_APPS: Record<string, string> = {
  "com.tencent.mm": "WeChat",
  "com.tencent.mobileqq": "QQ",
  "com.tencent.wework": "WeCom",
  "com.eg.android.AlipayGphone": "Alipay",
  "hk.alipay.wallet": "AlipayHK",
  "com.unionpay": "UnionPay",
  "com.taobao.taobao": "Taobao",
  "com.tmall.wireless": "Tmall",
  "com.jingdong.app.mall": "JD",
  "com.xunmeng.pinduoduo": "Pinduoduo",
  "com.sankuai.meituan": "Meituan",
  "com.dianping.v1": "Dianping",
  "me.ele": "Ele.me",
  "com.sdu.didi.psnger": "DiDi",
  "com.autonavi.minimap": "Amap",
  "com.baidu.BaiduMap": "Baidu Maps",
  "com.baidu.searchbox": "Baidu",
  "ctrip.android.view": "Ctrip",
  "ctrip.english": "Trip.com",
  "com.MobileTicket": "12306",
  "tv.danmaku.bili": "Bilibili",
  "com.ss.android.ugc.aweme": "Douyin",
  "com.xingin.xhs": "Xiaohongshu",
  "com.sina.weibo": "Weibo",
  "com.alibaba.android.rimet": "DingTalk",
  "com.ss.android.lark": "Feishu",
  "com.tencent.wemeet.app": "Tencent Meeting",
  "com.netease.cloudmusic": "NetEase Cloud Music",
  "com.tencent.qqmusic": "QQ Music",
  "com.qiyi.video": "iQIYI",
  "com.tencent.qqlive": "Tencent Video",
  "com.youku.phone": "Youku",
  "cmb.pb": "China Merchants Bank",
  "com.icbc": "ICBC",
  "com.chinamworld.main": "China Construction Bank",
  "com.chinamworld.bocmbci": "Bank of China",
  "com.android.bankabc": "Agricultural Bank of China",
};
