import { SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, shapesOf } from "@t3cloud/contract";

const NETWORK = { wildcards: "Yes, with wildcards", names: "Exact names only", open: "No" };

export function sandboxProviderTable() {
  const rows = SANDBOX_PROVIDER_IDS.map((id) => {
    const { name, website, limits, sizes, network, preview, sleep, tested, credentials } = SANDBOX_PROVIDERS[id];
    return [
      `[${name}](${website})`,
      `\`${id}\``,
      `${limits.cpus} vCPUs, ${limits.memoryGb} GB, ${limits.diskGb} GB of disk`,
      sizes ? `${shapesOf(sizes).length} sizes, ${shapesOf(sizes).length < sizes.length ? "disk of your choice" : "each with its disk"}` : "vCPUs, memory and disk",
      NETWORK[network],
      preview === "private" ? "Private" : "Public",
      sleep === "memory" ? "Processes and files" : "Files",
      tested ? "Tested" : "Experimental",
      credentials.map((field) => `\`${field.env}\``).join(", ") || "None",
    ];
  });
  const notes = SANDBOX_PROVIDER_IDS.flatMap((id) => {
    const { name, notes } = SANDBOX_PROVIDERS[id];
    return notes.length ? [`- **${name}**: ${notes.join(" ")}`] : [];
  });
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  const header = ["Provider", "ID", "Largest sandbox", "You choose", "Can limit the internet", "Sandbox URLs", "Sleep keeps", "Status", "Variables"];
  return `${["# Sandbox provider comparison", "", line(header), line(header.map(() => "---")), ...rows.map(line), "", ...notes].join("\n")}\n`;
}
