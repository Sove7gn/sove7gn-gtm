// Reading LinkedIn's public job pages: search cards, one job's details, the pay it states, and the texts we write from it.
// No network and no database here, so all of it is covered by parse.test.ts.

export const clip = (s: unknown, n: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
export function decode(t: string): string {
  return String(t ?? "").replace(/<br\s*\/?>|<\/(p|li|ul|div)>/gi, "\n").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&rsquo;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return " "; } }).replace(/&amp;/g, "&")
    .replace(/[ \t\r]+/g, " ").replace(/ ?\n[ \n]*/g, "\n").trim();
}
export const profileUrl = (u: string) => { const m = String(u ?? "").match(/linkedin\.com\/in\/([^/?#"]+)/i); return m ? "https://www.linkedin.com/in/" + m[1] : ""; };
export const companyKey = (c: unknown) => String(c ?? "").toLowerCase().replace(/\(.*?\)/g, "").replace(/\b(inc|llc|ltd|limited|pvt|private|llp|co|corp|gmbh|india)\b\.?/g, "").replace(/[^\p{L}\p{N}]/gu, "");

export type Card = { id: string; title: string; company: string; company_url: string; location: string; posted: string };
export function cards(html: string): Card[] {
  const out: Card[] = [], one = (c: string, re: RegExp) => decode(c.match(re)?.[1] ?? "");
  for (const c of String(html ?? "").split(/<li>/).slice(1)) {
    const id = c.match(/jobPosting:(\d+)/)?.[1]; if (!id) continue;
    out.push({ id, title: one(c, /base-search-card__title[^>]*>([\s\S]*?)<\/h3>/), company: one(c, /base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/),
      company_url: (c.match(/https:\/\/[a-z.]*linkedin\.com\/company\/[^"?]+/)?.[0] ?? "").replace(/\/\/[a-z]+\.linkedin/, "//www.linkedin"),
      location: one(c, /job-search-card__location[^>]*>([\s\S]*?)<\/span>/), posted: c.match(/datetime="(\d{4}-\d\d-\d\d)"/)?.[1] ?? "" });
  }
  return out.filter((x) => x.title && x.company);
}
export type Detail = { text: string; pay: string; poster: { name: string; url: string } | null; applicants: string; company_url: string };
export function detail(html: string): Detail {
  const h = String(html ?? ""), rec = h.split("message-the-recruiter")[1]?.slice(0, 4000) ?? "";
  const url = profileUrl(rec.match(/href="([^"]*linkedin\.com\/in\/[^"]+)"/)?.[1] ?? ""), name = decode(rec.match(/base-main-card__title[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "");
  return { text: decode(h.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ""), pay: decode(h.match(/compensation__salary[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ""),
    poster: url && name ? { name, url } : null, applicants: decode(h.match(/num-applicants__caption[^>]*>([\s\S]*?)<\/(?:span|figcaption)>/)?.[1] ?? ""),
    company_url: (h.match(/topcard__org-name-link[\s\S]{0,300}?href="(https:\/\/[^"?]+)/)?.[1] ?? "").replace(/\/\/[a-z]+\.linkedin/, "//www.linkedin") };
}

// ───────── is the title worth opening? ─────────
const WANT = /growth|market|social|brand|influenc|content|creator|ugc|communit|gtm|go.to.market|demand gen|video|reels|d2c|distribution|launch/i;
const SKIP = /\bintern(ship)?\b|trainee|fresher|teacher|tutor|property|real estate|field sales|telecall|store manager|pharma|clinical|software|developer|data scientist|accountant|graphic designer|market research|supermarket|merchandis/i;
const STAFFING = /staffing|recruit|hiring|talent|manpower|placement|\bhr\b|human resource|consultants?\b|job ?s?\b|careers?\b/i;
export const titleOk = (title: string, company: string) => WANT.test(title) && !SKIP.test(title) && !STAFFING.test(company);

// ───────── what they can pay ─────────
export type Budget = { text: string; cur: string; lo: number; hi: number } | null;   // lo/hi are per month
const CUR: Record<string, string> = { "₹": "₹", rs: "₹", "rs.": "₹", inr: "₹", $: "$", usd: "$", "us$": "$", "£": "£", gbp: "£", "€": "€", eur: "€", aed: "AED " };
const NOTPAY = /ad ?spend|spends?\b|ad budgets?|media budgets?|marketing budgets?|monthly budgets?|campaign budgets?|revenue|\bgmv\b|\barr\b|\bmrr\b|raised|funding|valuation|turnover|sales of|orders/i;
const PAY = /salary|compensation|\bctc\b|\bpay\b|stipend|package|remuneration|\bbase\b|\bote\b|offer(ed|ing)?/i;
const short = (n: number, cur: string) => cur === "₹" ? (n >= 1e5 ? +(n / 1e5).toFixed(1) + "L" : Math.round(n / 1e3) + "K") : n >= 1e3 ? +(n / 1e3).toFixed(1) + "K" : String(Math.round(n));
export const show = (cur: string, lo: number, hi: number): Budget => lo > 0 && hi >= lo ? { cur, lo: Math.round(lo), hi: Math.round(hi), text: cur + short(lo, cur) + (hi > lo ? " to " + cur + short(hi, cur) : "") + " a month" } : null;
export function budget(pay: string, jd: string): Budget {
  for (const [src, trusted] of [[pay, true], [jd, false]] as [string, boolean][]) {
    const t = String(src ?? "").replace(/\s+/g, " "); if (!t) continue;
    for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?|lacs?|l)?\s*(?:(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*)?(?:lpa|(?:lakhs?|lacs?)\s*(?:per annum|p\.?\s?a\.?|per year|a year|ctc))/gi)) {
      const a = +m[1], b = +(m[2] ?? m[1]); if (a > 0 && b >= a && b <= 200) return show("₹", a * 1e5 / 12, b * 1e5 / 12);
    }
    const re = /(₹|us\$|\$|£|€|\brs\.?|\binr|\busd|\bgbp|\beur|\baed)\s?(\d[\d,]*(?:\.\d+)?)\s?(k\b)?\s*(?:\/|per |a )?\s*(yr|year|annum|hr|hour|month|mo)?\b\.?\s*(?:-|–|—|to)\s*(?:₹|us\$|\$|£|€|rs\.?|inr|usd|gbp|eur|aed)?\s?(\d[\d,]*(?:\.\d+)?)\s?(k\b|m\b|mn\b|million|cr\b|crores?|b\b|bn\b)?\s*(?:\/|per |an? |p\.?\s?)?\s*(yr|year|annum|hr|hour|month|mo\b|m\b)?/gi;
    for (const m of t.matchAll(re)) {
      if (m[6] && !/^k$/i.test(m[6])) continue;                                   // "$5 to $10M" is never a salary
      const at = m.index ?? 0, before = t.slice(Math.max(0, at - 70), at), after = t.slice(at + m[0].length, at + m[0].length + 40), per = (m[7] ?? m[4] ?? "").toLowerCase();
      if (!trusted && (NOTPAY.test(before) || NOTPAY.test(after) || !PAY.test(before + " " + after))) continue;
      const cur = CUR[m[1].toLowerCase()] ?? "$", num = (s: string, k: unknown) => +s.replace(/,/g, "") * (k ? 1e3 : 1);
      const hi = num(m[5], m[6]), lo = num(m[2], m[3] ?? (m[6] && +m[2].replace(/,/g, "") < 1000 ? "k" : ""));
      const unit = /^h/.test(per) ? "h" : /^(yr|year|annum)/.test(per) ? "y" : /^m/.test(per) ? "m" : cur === "₹" ? (hi < 3e5 ? "m" : "y") : hi < 250 ? "h" : hi < 2e4 ? "m" : "y";
      const f = unit === "h" ? 160 : unit === "y" ? 1 / 12 : 1, b = show(cur, lo * f, hi * f);
      if (b && b.hi >= (cur === "₹" ? 5000 : 300) && b.hi <= (cur === "₹" ? 2e6 : 8e4) && b.hi <= b.lo * 6) return b;
    }
  }
  return null;
}

// ───────── our texts ─────────
/** "Social Media Manager (Beauty & Cosmetics) | Remote" -> "Social Media Manager": short enough to say in a message. */
export function roleOf(title: string): string {
  let t = decode(title).replace(/[([{].*$/, "").split(/\s[|–—•-]\s|[|,/:;•]|\s@\s|\s-|\bat\b/i)[0].replace(/[^\p{L}\p{N}&+' -]/gu, " ").replace(/\b(urgent(ly)?|hiring|required|remote|wanted|immediate joiner)\b/gi, " ").replace(/\s+/g, " ").trim();
  if (t === t.toUpperCase() && t.length > 5) t = t.toLowerCase().replace(/\b\p{L}/gu, (x) => x.toUpperCase());
  return t.length >= 4 && t.length <= 45 ? t : "growth person";
}
export const an = (role: string) => (/^(?:[aeio]|u(?!ser|gc|ni))/i.test(role) ? "an " : "a ") + role;
export const cleanCompany = (c: string) => decode(c).replace(/\s*[([|].*$/, "").replace(/[,\s]+(inc|llc|ltd|limited|pvt\.? ltd|private limited|llp|corp|gmbh)\.?$/i, "").replace(/[,\s]+(pvt|private)\.?$/i, "").trim().slice(0, 60);
export const firstName = (n: string) => { const w = String(n ?? "").replace(/[^\p{L}\s'-]/gu, " ").replace(/\b(dr|mr|mrs|ms|prof|ca|cs)\b/gi, " ").trim().split(/\s+/)[0] ?? ""; return w.length > 1 ? w[0].toUpperCase() + w.slice(1) : ""; };
export function note(lane: string, name: string, company: string, title: string): string {
  // (26 Dec, Reyansh) the hiring post, then "we can do that" and his 100M+ organic views in 30 days. B2B startups buy calls, not views.
  const f = firstName(name), who = f ? "Hey " + f + ", saw " : "Saw ", co = cleanCompany(company), start = who + co + " is hiring " + an(roleOf(title)) + ". ";
  return start + (lane === "gtm" ? "We can do that for you as a team, from content to booked sales calls." : "We can do that for you as a team and generate 100M+ organic views on social media in 30 days.") + " Open to a quick chat?";
}

// ───────── who to write to ─────────
export const isDecider = (h: string) => /founder|\bceo\b|\bcmo\b|\bcoo\b|chief|owner|president|managing director|general manager|\bvp\b|vice president|(head|director|lead)\b.{0,20}(growth|marketing|brand|digital|content|social|gtm|e-?commerce|d2c)|(growth|marketing|brand|digital)\b.{0,12}(head|director|lead)/i.test(h) && !/recruit|talent acqui|human resource|\bhr\b|founder'?s office/i.test(h);
/** True when a person's headline names this company as where they are now ("Founder @ Foo Foods"), not just somewhere in their history. */
export function worksAt(headline: string, company: string): boolean {
  const n = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), h = " " + n(String(headline ?? "").replace(/\b(ex|former|formerly|previously|past)\b[\s:-].*$/i, "")) + " ", c = n(cleanCompany(company));
  if (c.length < 3) return false;
  return h.includes(" " + c + " ") || (c.replace(/ /g, "").length >= 6 && h.replace(/ /g, "").includes(c.replace(/ /g, "")));
}
