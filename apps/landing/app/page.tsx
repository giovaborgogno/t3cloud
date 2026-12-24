import type { Metadata } from "next";
import { Walkthrough } from "./walkthrough";
import { AccessForm } from "./controls";
import { description, indexable, site } from "./site";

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
    image: new URL("/t3cloud-card.png", site).href,
    softwareRequirements: "T3 Code",
  },
};

function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 100 100" width="32" height="32" fill="currentColor" aria-hidden="true">
        <path d="M45 0v67H1zm9 15v52h41zM0 76h100L81 96H19z" />
      </svg>
      t3cloud
    </div>
  );
}

export default function Home() {
  const id = process.env.NEXT_PUBLIC_FORM?.trim() || process.env.FORMSPREE_FORM_ID?.trim();
  if (id && !/^[a-z0-9_-]+$/i.test(id)) throw new Error("Expected a Formspree ID, not the full URL.");

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
      <main>
        <section className="hero" id="access">
          <div className="harbor" aria-hidden="true">
            <img src="/harbor.png" width="640" height="260" fetchPriority="high" alt="" />
            <div />
          </div>
          <Brand />
          <h1>Cloud environments <br />for T3 Code</h1>
          <p>Run Codex and Claude&nbsp;Code in parallel, one sandbox per&nbsp;thread. Switch agents with your uncommitted changes intact.</p>
          <AccessForm endpoint={id ? `https://formspree.io/f/${id}` : undefined} />
          <small className="unofficial">Unofficial project, not affiliated with T3&nbsp;Tools</small>
          <a href="#demo" className="tour-link">
            See how it works
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 2v12m-5-5 5 5 5-5" />
            </svg>
          </a>
        </section>
        <section className="tour" id="demo" aria-labelledby="how">
          <header>
            <h2 id="how">How it works</h2>
            <a href="#access">Request access <span aria-hidden="true">↑</span></a>
          </header>
          <Walkthrough />
        </section>
        <section className="questions" id="faq" aria-labelledby="details">
          <h2 id="details">Under the hood</h2>
          <div>
            <details>
              <summary>How does t3cloud connect to T3 Code?</summary>
              <p>Pair t3cloud once per device as a remote host. Your repos appear as T3 Code projects. t3cloud routes each thread’s terminal, file operations and agent calls to its own sandbox.</p>
            </details>
            <details>
              <summary>What changes when I rebuild an environment?</summary>
              <p>New threads use the latest successful build. Existing threads keep their sandbox and working tree, even if you change the setup script or a subsequent build fails.</p>
            </details>
            <details>
              <summary>What carries over when I switch agents?</summary>
              <p>You can hand the next turn to either Codex or Claude Code. The checkout stays on the same sandbox, including staged changes, untracked files and local build artifacts.</p>
            </details>
            <details>
              <summary>Can I restrict outbound traffic?</summary>
              <p>Set a host allowlist per environment. t3cloud also allows the configured agent APIs and repo hosts. You can enable access to package registries separately.</p>
            </details>
            <details>
              <summary>What persists when a thread goes idle?</summary>
              <p>t3cloud suspends the sandbox after the environment’s idle timeout and preserves its disk. Reopen the thread to resume with your working tree and history intact.</p>
            </details>
          </div>
        </section>
      </main>
      <footer>
        <div className="footer-content">
          <div>
            <Brand />
            <p>Cloud environments for T3 Code</p>
            <p className="unofficial">Unofficial. Not affiliated with, endorsed by, or maintained by T3&nbsp;Tools,&nbsp;Inc.</p>
          </div>
          <nav aria-label="Footer">
            <a href="#demo">How it works</a>
            <a href="#faq">FAQ</a>
            <a href="#access">Request access <span aria-hidden="true">↑</span></a>
          </nav>
        </div>
      </footer>
    </>
  );
}
