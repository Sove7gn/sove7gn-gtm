// deno test supabase/functions/job-signals/parse.test.ts
import * as P from "./parse.ts";
const eq = (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m + " got " + JSON.stringify(a) + ", wanted " + JSON.stringify(b)); };
Deno.test("pay: Indian, US and hourly ranges become a monthly figure", () => {
  eq(P.budget("", "CTC: 12-18 LPA")?.text, "₹1L to ₹1.5L a month");
  eq(P.budget("", "Salary ₹40,000 - ₹60,000 per month")?.text, "₹40K to ₹60K a month");
  eq(P.budget("", "Salary: Rs. 30k to 50k")?.text, "₹30K to ₹50K a month");
  eq(P.budget("", "Compensation: 6 lakhs per annum")?.text, "₹50K a month");
  eq(P.budget("$90,000.00/yr - $120,000.00/yr", "")?.text, "$7.5K to $10K a month");
  eq(P.budget("$25.00/hr - $30.00/hr", "")?.text, "$4K to $4.8K a month");
  eq(P.budget("", "Base salary $90-120k")?.text, "$7.5K to $10K a month");
});
Deno.test("pay: other money in a job post is not the salary", () => {
  for (const t of ["Manage ad spend of $50,000 - $100,000 per month", "scale the brand from ₹10 to ₹50 crore", "salary aside, we raised $5 - $10M", "Handled monthly budgets of ₹5,00,000 - ₹10,00,000 per month", "3-5 years of experience", "grew revenue $1,000 to $9,000"]) eq(P.budget("", t), null, t);
});
Deno.test("titles", () => {
  eq(P.titleOk("D2C Growth Lead", "Foo Foods"), true); eq(P.titleOk("Growth Intern", "Foo Foods"), false); eq(P.titleOk("Brand Manager", "Numoo Hiring Solutions"), false); eq(P.titleOk("International Brand Manager", "Foo"), true); eq(P.titleOk("Backend Engineer", "Foo"), false);
  eq(P.roleOf("Social Media Manager (Beauty &amp; Cosmetics)"), "Social Media Manager"); eq(P.roleOf("D2C Growth Lead | Remote"), "D2C Growth Lead"); eq(P.roleOf("GROWTH MARKETER"), "Growth Marketer"); eq(P.roleOf("Go-to-Market Lead"), "Go-to-Market Lead"); eq(P.roleOf("X"), "growth person");
  eq(P.an("Influencer Manager"), "an Influencer Manager"); eq(P.an("UGC Manager"), "a UGC Manager");
});
Deno.test("connection note fits LinkedIn's 300 characters, names the opening and makes the offer", () => {
  const t = P.note("d2c", "Dr. aisha khan", "Very Long Company Name For Consumer Goods Private Limited", "Senior Influencer Marketing and Brand Manager");
  if (t.length > 300) throw new Error("too long " + t.length); if (!t.startsWith("Hey Aisha, saw Very Long Company Name For Consumer Goods is hiring a Senior")) throw new Error(t);
  if (!/100M\+ organic views on social media in 30 days/.test(t)) throw new Error(t);
  if (/views/.test(P.note("gtm", "Al Bo", "Foo", "Growth Lead"))) throw new Error("B2B startups are offered calls, not views");
});
Deno.test("who works there now", () => {
  eq(P.worksAt("Founder @ Foo Foods | ex Zomato", "FOO FOODS INDIA PVT LTD".replace(" INDIA", "")), true); eq(P.worksAt("Growth at Swiggy | ex Foo Foods", "Foo Foods"), false); eq(P.worksAt("CEO, SayaCare", "Saya Care"), true); eq(P.worksAt("Founder of Lumen", "Lume"), false);
  eq(P.isDecider("Founder & CEO"), true); eq(P.isDecider("Head of Growth"), true); eq(P.isDecider("Talent Acquisition Lead"), false); eq(P.isDecider("Founder's Office"), false);
});
Deno.test("reads a search card and a job page", () => {
  const c = P.cards('<ul><li><div data-entity-urn="urn:li:jobPosting:123"><h3 class="base-search-card__title"> Growth &amp; Brand </h3><h4 class="base-search-card__subtitle"><a href="https://in.linkedin.com/company/foo?x=1"> Foo </a></h4><span class="job-search-card__location"> Pune, India </span><time datetime="2026-12-23"></time></div></li>');
  eq(c, [{ id: "123", title: "Growth & Brand", company: "Foo", company_url: "https://www.linkedin.com/company/foo", location: "Pune, India", posted: "2026-12-23" }]);
  const d = P.detail('<div class="message-the-recruiter"><a href="https://in.linkedin.com/in/min-x?t=1"></a><h3 class="base-main-card__title font"> Min X <!----> </h3></div><div class="show-more-less-html__markup x"><p>Own growth</p><li>Reels</li></div>');
  eq(d.poster, { name: "Min X", url: "https://www.linkedin.com/in/min-x" }); eq(d.text, "Own growth\nReels");
});
