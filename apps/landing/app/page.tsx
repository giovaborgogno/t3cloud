import type { Metadata } from "next";
import { Scene } from "./scene";
import { deployUrl, description, indexable, repoUrl, site } from "./site";

export const metadata: Metadata = {
  alternates: { canonical: site },
  robots: indexable ? { index: true, follow: true, "max-image-preview": "large" } : { index: false },
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "t3cloud",
  url: site.href,
  inLanguage: "en",
  description,
  about: {
    "@type": "SoftwareApplication",
    name: "t3cloud",
    applicationCategory: "DeveloperApplication",
    url: site.href,
    description,
    image: new URL("/t3cloud-vm-card.png", site).href,
    softwareRequirements: "T3 Code",
  },
};

function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 100 100" width="32" height="32" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d="M24 86A23 23 0 0 1 20 40A31 31 0 0 1 81 43A22 22 0 0 1 77 86ZM23 44L38 57 23 69 32 77 55 57 32 36ZM55 66H77V76H55Z" />
      </svg>
      t3cloud
    </div>
  );
}

const steps = [
  ["Deploy the server", <>Use the Railway button or <a href={`${repoUrl}/blob/main/docs/self-hosting.md`}>Docker Compose</a>. It needs to stay online while your agents work.</>],
  ["Add a sandbox provider", "Paste an API key from E2B, Daytona or another provider. If you run the server yourself, Docker can run the sandboxes on it."],
  ["Connect T3 Code", "Set up Claude or Codex, connect GitHub and pair T3 Code. Then choose t3cloud below the message box."],
] as const;

const questions = [
  ["Does each agent really get its own machine?", "Each thread gets a separate sandbox, so five threads run in five sandboxes. If you choose Docker, those sandboxes share the host’s disk."],
  ["What does it cost?", "t3cloud is free and open source. Your host and your sandbox provider bill separately, and your usual subscription or API charges still apply."],
  ["Which sandbox providers can I use?", "We’ve tested E2B, Daytona, Freestyle, Upstash Box, Vercel Sandbox, Superserve, Agent37, Instabox and Docker. Support for Luxor, Styne, Maritime, Buddy and Boat is experimental."],
  ["What happens to my files when a sandbox sleeps?", "Your files survive sleep, and some providers also keep running processes. Push work you want to keep to a remote repo in case your provider deletes the sandbox."],
] as const;

export default function Home() {
  const actions = (
    <div className="actions">
      <a href={deployUrl}>Deploy on Railway</a>
      <a href={repoUrl}>View on GitHub</a>
    </div>
  );
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
      <main>
        <Scene brand={<Brand />} actions={actions} deploy={deployUrl} repo={repoUrl}>
          <div className="panel">
            <h2>Host your own t3cloud.</h2>
            <p>t3cloud is free and open source. You pay for hosting, sandbox usage and your usual Claude or Codex plan.</p>
            {actions}
            <ol>
              {steps.map(([name, text]) => <li key={name}><h3>{name}</h3><p>{text}</p></li>)}
            </ol>
            <div className="faq">
              {questions.map(([question, answer]) => (
                <details key={question} name="faq">
                  <summary>{question}</summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
            <footer>
              <p>Cloud environments for T3&nbsp;Code.</p>
              <div className="sleeper" aria-hidden="true" />
              <div className="wordmark" aria-hidden="true">t3cloud</div>
            </footer>
          </div>
        </Scene>
      </main>
    </>
  );
}
