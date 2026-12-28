import type { Metadata } from "next";
import { Cloud, Cloudy, COLORS, Section } from "./cloud";
import { Dots } from "./dots";
import { Hero } from "./hero";
import { Live } from "./live";
import { Sandboxes } from "./sandboxes";
import { Setup, Sleepers } from "./setup";
import { deployUrl, description, indexable, repoUrl, site } from "./site";
import { Wall } from "./wall";
import { Yours } from "./yours";

export const metadata: Metadata = {
  alternates: { canonical: site },
  robots: indexable ? { index: true, follow: true, "max-image-preview": "large" } : { index: false },
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "threadcloud",
  url: site.href,
  inLanguage: "en",
  description,
  about: {
    "@type": "SoftwareApplication",
    name: "threadcloud",
    applicationCategory: "DeveloperApplication",
    url: site.href,
    description,
    image: new URL("/threadcloud-card.png", site).href,
    softwareRequirements: "T3 Code",
  },
};

const steps = [
  ["Deploy the server", <>Use the Railway button or <a href={`${repoUrl}/blob/main/docs/self-hosting.md`} target="_blank" rel="noopener">Docker Compose</a>. It needs to stay online while your agents work.</>],
  ["Add a sandbox provider", "Paste an API key from E2B, Daytona or another provider. If you run the server yourself, Docker can run the sandboxes on it."],
  ["Connect T3 Code", "Set up Claude or Codex, connect GitHub and pair T3 Code. Then choose threadcloud below the message box."],
] as const;

const questions = [
  ["Is this made by the T3 Code team?", "No. threadcloud is an independent project that works with T3 Code. It isn’t affiliated with or endorsed by T3 Tools, Inc."],
  ["Does each agent really get its own machine?", "Each thread gets a separate sandbox, so five threads run in five sandboxes. If you choose Docker, those sandboxes share the host’s disk."],
  ["What does it cost?", "threadcloud is free and open source. Your host and your sandbox provider bill separately, and your usual subscription or API charges still apply."],
  ["Which sandbox providers can I use?", "We’ve tested E2B, Daytona, Freestyle, Upstash Box, Vercel Sandbox, Superserve, Agent37, Instabox and Docker. Support for Luxor, Styne, Maritime, Buddy and Boat is experimental."],
  ["What happens to my files when a sandbox sleeps?", "Your files survive sleep, and some providers also keep running processes. Push work you want to keep to a remote repo in case your provider deletes the sandbox."],
] as const;

export default function Home() {
  const actions = (
    <div className="actions">
      <a href={deployUrl} target="_blank" rel="noopener">Deploy on Railway</a>
      <a href={repoUrl} target="_blank" rel="noopener">View on GitHub</a>
    </div>
  );
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
      <Live />
      <nav className="top" aria-label="Main">
        <a href="#top"><Cloud fill="var(--bg)" eyes="var(--ink)" />threadcloud</a>
        <div><a href={repoUrl} target="_blank" rel="noopener">GitHub</a><a href={deployUrl} target="_blank" rel="noopener" className="deploy">Deploy</a></div>
      </nav>
      <main>
        <Hero>{actions}</Hero>
        <Wall />
        <Yours />
        <Sandboxes />
        <Setup />
        <Sleepers />
        <Section bg={COLORS.sky} className="phone">
          <div className="handset" aria-hidden="true">
            <div><Cloud fill={COLORS.white} eyes={COLORS.pink} mood="wide" /></div>
            <p><Cloud fill={COLORS.green} eyes={COLORS.white} mood="happy" /><span><b>Agent finished</b>delete half the code</span></p>
          </div>
          <div>
            <h2>get notified on your phone</h2>
            <p>You can close your laptop. Hear when your agent finishes or needs you, then open the same thread.</p>
          </div>
        </Section>
        <div className="pair">
          <Section bg={COLORS.yellow} ink={COLORS.ink} className="free">
            <h2>Free.</h2>
            <p>You pay for hosting, sandbox usage and your usual Claude or Codex plan.</p>
          </Section>
          <Section bg={COLORS.pink} className="source">
            <h2><Cloudy looks={[[COLORS.yellow, COLORS.ink, "happy"]]}>Open source.</Cloudy></h2>
            <p>Read it, change it and run it on your own server.</p>
          </Section>
        </div>
        <Section bg={COLORS.white} ink={COLORS.ink} className="host" id="install">
          <h2>host your own threadcloud</h2>
          {actions}
          <ol>
            {steps.map(([name, text], i) => (
              <li key={name}>
                <Cloud fill={[COLORS.orange, COLORS.pink, COLORS.sky][i]}><text x={500} y={610} textAnchor="middle" fill="#fff">{i + 1}</text></Cloud>
                <h3>{name}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
          <div className="faq">
            {questions.map(([question, answer]) => (
              <details key={question} name="faq">
                <summary>{question}<svg viewBox="200 180 390 480" aria-hidden="true"><polygon points="328,207 563,422 328,627 236,545 389,422 236,289" fill="currentColor" /></svg></summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </Section>
        <Section bg={COLORS.white} ink={COLORS.ink} className="end">
          <Dots />
          <p>Cloud environments for T3&nbsp;Code<small>Unofficial. Not affiliated with T3 Tools, Inc.</small></p>
        </Section>
      </main>
    </>
  );
}
